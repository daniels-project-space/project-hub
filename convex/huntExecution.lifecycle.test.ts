import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("does not run providers twice when manual and scheduled entry paths overlap", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let searches = 0, evaluations = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    if (String(input).startsWith("https://serpapi.com/")) { searches++; entered(); await gate; return Response.json({ organic_results: [] }); }
    evaluations++; return Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] });
  }));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  const manual = c.action(api.hunts.runNow, { id, vaultSession });
  await started;
  const scheduled = c.action(internal.huntActions.enqueueDueHunts, {});
  await new Promise(resolve => setTimeout(resolve, 30));
  release();
  await Promise.all([manual, scheduled]);
  expect(searches).toBe(1); expect(evaluations).toBe(1);
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.runs).toBe(1);
});

it("keeps an uncertain provider failure fenced from manual and scheduled retries and deletion", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async () => new Response("synthetic failure", { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const id = await c.run(async ctx => {
      for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
        await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
      return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
    });
    await expect(c.action(api.hunts.runNow, { id, vaultSession })).rejects.toThrow("could not be confirmed");
    expect(await c.action(api.hunts.runNow, { id, vaultSession })).toEqual({ skipped: true });
    expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toMatchObject({ dueCount: 0, ran: 0 });
    await expect(c.mutation(api.hunts.remove, { id, vaultSession })).rejects.toThrow("unresolved run");
    await expect(c.mutation(api.hunts.update, { id, criteria: "Changed", vaultSession })).rejects.toThrow("unresolved run");
    await c.mutation(api.hunts.update, { id, active: false, vaultSession });
    await expect(c.mutation(api.hunts.update, { id, active: true, vaultSession })).rejects.toThrow("unresolved run");
    const row = await c.run(async ctx => ctx.db.get(id));
    expect(row?.runClaim?.state).toBe("uncertain");
    expect(row?.runs ?? 0).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally { warn.mockRestore(); }
});

it("rechecks the due time at the shared scheduled claim", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1, lastCheckedAt: Date.now() }));
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  expect(await c.action(internal.huntActions.runHunt, { huntId: id, scheduled: true })).toEqual({ skipped: true });
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await c.query(api.hunts.list, { vaultSession }))[0].runs ?? 0).toBe(0);
});

it("blocks a hunt with missing provider credentials without consuming a run or retrying", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 }));
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  expect(await c.action(api.hunts.runNow, { id, vaultSession })).toEqual({ skipped: true, reason: "missing_credentials" });
  expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toMatchObject({ dueCount: 0, ran: 0 });
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.runClaim?.state).toBe("blocked"); expect(row?.runs ?? 0).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps a failed scheduled hunt fenced while allowing other due hunts to finish", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("https://serpapi.com/") && url.includes("Failure")) return new Response("synthetic failure", { status: 503 });
    if (url.startsWith("https://serpapi.com/")) return Response.json({ organic_results: [] });
    return Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] });
  }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const c = convexTest(schema, modules);
    const ids = await c.run(async ctx => {
      for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
        await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
      return {
        failed: await ctx.db.insert("hunts", { query: "Failure fixture", active: true, createdAt: 1 }),
        good: await ctx.db.insert("hunts", { query: "Success fixture", active: true, createdAt: 2 }),
      };
    });
    expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toEqual({ dueCount: 2, ran: 1, failed: 1 });
    expect((await c.run(async ctx => ctx.db.get(ids.failed)))?.runClaim?.state).toBe("uncertain");
    expect((await c.run(async ctx => ctx.db.get(ids.good)))?.runs).toBe(1);
  } finally { warn.mockRestore(); }
});
