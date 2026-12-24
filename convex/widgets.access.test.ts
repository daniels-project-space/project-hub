import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("private widget authorization", () => {
  it("rejects all anonymous entry paths without changing the layout", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const id = await c.run(async (ctx) => ctx.db.insert("widgets", {
      type: "notes", position: 0, enabled: true, config: {},
    }));
    await expect(c.query(api.widgets.list, {})).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.widgets.upsert, { type: "other", position: 1, enabled: true, config: {} })).rejects.toThrow();
    await expect(c.mutation(api.widgets.upsert, { id, type: "other", position: 1, enabled: false, config: {} })).rejects.toThrow();
    await expect(c.mutation(api.widgets.remove, { id })).rejects.toThrow();
    await expect(c.mutation(api.widgets.reorder, { ids: [id] })).rejects.toThrow();
    await expect(c.mutation(api.widgets.setEnabled, { id, enabled: false })).rejects.toThrow();
    await expect(c.mutation(api.widgets.setSize, { id, w: 4, h: 2 })).rejects.toThrow();
    await expect(c.mutation(api.widgets.seed, {})).rejects.toThrow();
    await expect(c.mutation(api.widgets.reconcile, { types: ["other"] })).rejects.toThrow();
    await expect(c.mutation(api.widgets.seedMissing, {})).rejects.toThrow();
    const rows = await c.run(async (ctx) => ctx.db.query("widgets").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "notes", position: 0, enabled: true, config: {} });
  });

  it("allows owner operations without storing credentials", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession();
    const auth = { vaultSession };
    const id = await c.mutation(api.widgets.upsert, { ...auth, type: "notes", position: 0, enabled: true, config: {} });
    await c.mutation(api.widgets.upsert, { ...auth, id, type: "notes", position: 1, enabled: true, config: {} });
    await c.mutation(api.widgets.reorder, { ...auth, ids: [id] });
    await c.mutation(api.widgets.setEnabled, { ...auth, id, enabled: false });
    await c.mutation(api.widgets.setSize, { ...auth, id, w: 3, h: 2 });
    const rows = await c.query(api.widgets.list, auth);
    expect(rows[0]).toMatchObject({ position: 0, enabled: false, w: 3, h: 2 });
    expect(rows[0]).not.toHaveProperty("vaultSession");
    await c.mutation(api.widgets.remove, { ...auth, id });
    expect((await c.mutation(api.widgets.seed, auth)).seeded).toBeGreaterThan(0);
    await c.mutation(api.widgets.reconcile, { ...auth, types: ["other"] });
    await c.mutation(api.widgets.seedMissing, auth);
    expect((await c.query(api.widgets.list, auth)).some((row) => row.type === "other")).toBe(true);
  });

  it("restricts scoped credentials to their read/write capability and rejects mixed credentials", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const reader = "r".repeat(40), writer = "w".repeat(40), revoked = "v".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, canWrite, active] of [["reader", reader, false, true], ["writer", writer, true, true], ["revoked", revoked, true, false]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: ["project-hub-data"], canWrite, active, createdAt: 1, updatedAt: 1 });
      }
    });
    expect(await c.query(api.widgets.list, { vaultToken: reader })).toEqual([]);
    for (const vaultToken of [reader, revoked, "invalid"]) {
      await expect(c.mutation(api.widgets.seed, { vaultToken })).rejects.toThrow();
    }
    await expect(c.query(api.widgets.list, { vaultToken: revoked })).rejects.toThrow();
    await expect(c.query(api.widgets.list, { vaultToken: writer, vaultSession: createVaultSession() })).rejects.toThrow("exactly one");
    expect((await c.mutation(api.widgets.seed, { vaultToken: writer })).seeded).toBeGreaterThan(0);
  });
});
