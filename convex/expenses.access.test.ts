import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("private expense authorization", () => {
  it("rejects anonymous reads, both creation paths, updates, deletes and migration", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const id = await c.run(async (ctx) => ctx.db.insert("expenses", { name: "Synthetic expense", amountGBP: 1, createdAt: 1 }));
    await expect(c.query(api.expenses.list, {})).rejects.toThrow();
    await expect(c.mutation(api.expenses.add, { name: "Injected", amountGBP: 2 })).rejects.toThrow();
    await expect(c.mutation(api.expenses.create, { name: "Injected", amountGBP: 2 })).rejects.toThrow();
    await expect(c.mutation(api.expenses.update, { id, expectedRevision: 0, amountGBP: 3 })).rejects.toThrow();
    await expect(c.mutation(api.expenses.remove, { id, expectedRevision: 0 })).rejects.toThrow();
    await expect(c.mutation(api.expenses.seedFromV1, { items: [{ name: "Injected", amount: 4 }] })).rejects.toThrow();
    expect(await c.run(async (ctx) => ctx.db.query("expenses").collect())).toMatchObject([{ name: "Synthetic expense", amountGBP: 1 }]);
  });

  it("permits owner and authorized worker actions while enforcing scopes", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession();
    const id = await c.mutation(api.expenses.add, { name: "Owner", amountGBP: 1, vaultSession });
    await c.mutation(api.expenses.update, { id, expectedRevision: 0, amountGBP: 2, vaultSession });
    const rows = await c.query(api.expenses.list, { vaultSession });
    expect(rows[0].amountGBP).toBe(2);
    expect(rows[0]).not.toHaveProperty("vaultSession");
    const reader = "r".repeat(40), writer = "w".repeat(40), revoked = "v".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, canWrite, active] of [["reader", reader, false, true], ["writer", writer, true, true], ["revoked", revoked, true, false]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: ["project-hub-data"], canWrite, active, createdAt: 1, updatedAt: 1 });
      }
    });
    expect((await c.query(api.expenses.list, { vaultToken: reader })).length).toBe(1);
    for (const vaultToken of [reader, revoked, "invalid"]) {
      await expect(c.mutation(api.expenses.remove, { id, expectedRevision: 1, vaultToken })).rejects.toThrow();
    }
    await expect(c.query(api.expenses.list, { vaultToken: revoked })).rejects.toThrow();
    await expect(c.query(api.expenses.list, { vaultToken: writer, vaultSession })).rejects.toThrow("exactly one");
    const added = await c.mutation(api.expenses.create, { name: "Scoped writer", amountGBP: 3, vaultToken: writer });
    expect((await c.mutation(api.expenses.seedFromV1, { items: [{ name: "Fixture", amount: 4 }], vaultToken: writer })).inserted).toBe(1);
    await c.mutation(api.expenses.remove, { id: added, expectedRevision: 0, vaultToken: writer });
    await c.mutation(api.expenses.remove, { id, expectedRevision: 1, vaultSession });
  });
});
