import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("private settings authorization", () => {
  it("rejects anonymous reads, inserts and updates without changing data", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("settings", { key: "fixture", value: "original" }));
    await expect(c.query(api.settings.all, {})).rejects.toThrow();
    await expect(c.mutation(api.settings.set, { key: "fixture", value: "changed" })).rejects.toThrow();
    await expect(c.mutation(api.settings.set, { key: "injected", value: true })).rejects.toThrow();
    expect(await c.run(async (ctx) => ctx.db.query("settings").collect())).toMatchObject([{ key: "fixture", value: "original" }]);
  });

  it("permits owner and correctly scoped workers and rejects revoked or mixed credentials", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession();
    await c.mutation(api.settings.set, { key: "fixture", value: "owner", vaultSession });
    const reader = "r".repeat(40), writer = "w".repeat(40), revoked = "v".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, canWrite, active] of [["reader", reader, false, true], ["writer", writer, true, true], ["revoked", revoked, true, false]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: ["project-hub-data"], canWrite, active, createdAt: 1, updatedAt: 1 });
      }
    });
    expect(await c.query(api.settings.all, { vaultToken: reader })).toEqual({ fixture: "owner" });
    for (const vaultToken of [reader, revoked, "invalid"]) {
      await expect(c.mutation(api.settings.set, { key: "fixture", value: "denied", vaultToken })).rejects.toThrow();
    }
    await expect(c.query(api.settings.all, { vaultToken: revoked })).rejects.toThrow();
    await expect(c.query(api.settings.all, { vaultToken: writer, vaultSession })).rejects.toThrow("exactly one");
    await c.mutation(api.settings.set, { key: "fixture", value: "worker", vaultToken: writer });
    expect(await c.query(api.settings.all, { vaultSession })).toEqual({ fixture: "worker" });
    const rows = await c.run(async (ctx) => ctx.db.query("settings").collect());
    expect(rows[0]).not.toHaveProperty("vaultToken");
    expect(rows[0]).not.toHaveProperty("vaultSession");
  });
});
