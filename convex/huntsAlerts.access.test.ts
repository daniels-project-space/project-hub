import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("hunt and alert authorization", () => {
  it("enforces the active-hunt limit when resuming as well as when adding", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const ids = await Promise.all(Array.from({ length: 10 }, (_, i) => c.mutation(api.hunts.add, { query: `Fixture ${i}`, vaultSession })));
    await c.mutation(api.hunts.update, { id: ids[0], active: false, vaultSession });
    await c.mutation(api.hunts.add, { query: "Replacement", vaultSession });
    await expect(c.mutation(api.hunts.add, { query: "Extra", vaultSession })).rejects.toThrow("Max 10");
    await expect(c.mutation(api.hunts.update, { id: ids[0], active: true, vaultSession })).rejects.toThrow("Max 10");
    const rows = await c.query(api.hunts.list, { vaultSession });
    expect(rows.filter(row => row.active)).toHaveLength(10);
    expect(rows.find(row => row._id === ids[0])?.active).toBe(false);
    await c.mutation(api.hunts.update, { id: ids[1], active: true, vaultSession }); // Idempotent at the limit.
    await c.mutation(api.hunts.update, { id: ids[1], active: false, vaultSession });
    await c.mutation(api.hunts.update, { id: ids[0], active: true, vaultSession });
    expect((await c.query(api.hunts.list, { vaultSession })).filter(row => row.active)).toHaveLength(10);
  });
  it("rejects anonymous data access and paid-capable hunt entry points", async () => {
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    const { hunt, alert } = await c.run(async (ctx) => ({
      hunt: await ctx.db.insert("hunts", { query: "Fixture", active: true, createdAt: 1 }),
      alert: await ctx.db.insert("alerts", { symbol: "TEST", kind: "above", threshold: 1, active: true, createdAt: 1 }),
    }));
    for (const fn of [api.hunts.list, api.alerts.list, api.ideas.latest]) await expect(c.query(fn, {})).rejects.toThrow("Vault authentication required");
    for (const [fn, args] of [[api.hunts.add, { query: "Injected" }], [api.hunts.update, { id: hunt, active: false }], [api.hunts.remove, { id: hunt }],
      [api.alerts.add, { symbol: "TEST", kind: "above", threshold: 1 }], [api.alerts.update, { id: alert, active: false }], [api.alerts.remove, { id: alert }]] as const) {
      await expect(c.mutation(fn as never, args as never)).rejects.toThrow("Vault authentication required");
    }
    await expect(c.action(api.hunts.runNow, { id: hunt, requestId: crypto.randomUUID(), expectedRevision: 0 })).rejects.toThrow("Vault authentication required");
    expect(await c.run(async (ctx) => ctx.db.get(hunt))).toMatchObject({ active: true, query: "Fixture" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires distinct data and hunt capabilities before scheduling or running a hunt", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), data = "d".repeat(40), huntOnly = "h".repeat(40), both = "b".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services] of [["data", data, ["project-hub-data"]], ["hunt", huntOnly, ["project-hub-hunt-actions"]], ["both", both, ["project-hub-data", "project-hub-hunt-actions"]]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite: true, active: true, createdAt: 1, updatedAt: 1 });
      }
    });
    for (const vaultToken of [data, huntOnly]) await expect(c.mutation(api.hunts.add, { query: "Fixture", vaultToken })).rejects.toThrow();
    const id = await c.mutation(api.hunts.add, { query: "Fixture", vaultToken: both });
    for (const vaultToken of [data, huntOnly]) await expect(c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultToken })).rejects.toThrow();
    expect(await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultToken: both })).toEqual({ skipped: true, reason: "missing_credentials" });
    expect(await c.action(internal.huntActions.runHunt, { huntId: id })).toEqual({ skipped: true });
    expect((await c.query(api.hunts.list, { vaultToken: data }))[0]).toMatchObject({ runs: 0, runClaim: { state: "blocked" } });
    await c.mutation(api.hunts.update, { id, active: false, vaultToken: both });
    expect(await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 1, vaultToken: both })).toEqual({ skipped: true });
    expect(await c.action(internal.huntActions.runHunt, { huntId: id })).toEqual({ skipped: true });
    await expect(c.mutation(api.hunts.remove, { id, vaultToken: data })).rejects.toThrow("unresolved run");
    const vaultSession = createVaultSession();
    const alert = await c.mutation(api.alerts.add, { symbol: "TEST", kind: "above", threshold: 1, vaultSession });
    await c.mutation(api.alerts.update, { id: alert, threshold: 2, vaultSession });
    expect((await c.query(api.alerts.list, { vaultSession }))[0].threshold).toBe(2);
    await c.mutation(api.alerts.remove, { id: alert, vaultSession });
  });

  it("does not log provider keys on failed search responses or thrown fetch errors", async () => {
    const secret = "synthetic-provider-secret-never-log";
    let throws = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://serpapi.com/")) {
        if (throws) throw new Error(`synthetic failure for ${url}`);
        return new Response("failed", { status: 503 });
      }
      return Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Fixture"}' } }] });
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const c = convexTest(schema, modules);
      const id = await c.run(async (ctx) => {
        for (const [service, keyName] of [["serpapi", "SERPAPI_KEY"], ["openrouter", "OPENROUTER_API_KEY"]]) {
          await ctx.db.insert("secrets", { service, keyName, value: secret, scopes: [], aliases: [], sourceFiles: [] });
        }
        return await ctx.db.insert("hunts", { query: "Fixture", active: true, createdAt: 1 });
      });
      await expect(c.action(internal.huntActions.runHunt, { huntId: id })).rejects.toThrow("could not be confirmed");
      const second = await c.run(async (ctx) => ctx.db.insert("hunts", { query: "Second fixture", active: true, createdAt: 2 }));
      throws = true;
      await expect(c.action(internal.huntActions.runHunt, { huntId: second })).rejects.toThrow("could not be confirmed");
      expect(warn).toHaveBeenCalled();
      expect(warn.mock.calls.flat().map(String).join(" ")).not.toContain(secret);
    } finally { warn.mockRestore(); }
  });
});
