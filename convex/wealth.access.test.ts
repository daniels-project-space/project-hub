import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
const reads = [api.wealth.getFxRate, api.wealth.getWealth, api.wealth.getLivePrices,
  api.wealth.getMarginPositions, api.wealth.getRentalRevenue, api.wealth.getAiIncome,
  api.wealth.getHistory, api.wealth.getSavingsCheckin];
afterEach(() => vi.unstubAllEnvs());

describe("private wealth read authorization", () => {
  it("rejects all anonymous financial-data reads", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    for (const fn of reads) await expect(c.query(fn, {})).rejects.toThrow("Vault authentication required");
  });

  it("allows owner and explicitly scoped readers but rejects revoked and wildcard clients", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const reader = "r".repeat(40), revoked = "v".repeat(40), wildcard = "z".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services, active] of [["reader", reader, ["project-hub-data"], true], ["revoked", revoked, ["project-hub-data"], false], ["wildcard", wildcard, ["*"], true]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite: false, active, createdAt: 1, updatedAt: 1 });
      }
      await ctx.db.insert("assets", { category: "property", label: "Fixture", source: "manual", currency: "GBP", lastValueGBP: 42 });
    });
    for (const vaultToken of [revoked, wildcard, "invalid"]) {
      await expect(c.query(api.wealth.getWealth, { vaultToken })).rejects.toThrow("Vault authentication required");
    }
    const vaultSession = createVaultSession();
    await expect(c.query(api.wealth.getWealth, { vaultToken: reader, vaultSession })).rejects.toThrow("exactly one");
    expect((await c.query(api.wealth.getWealth, { vaultSession })).totalGBP).toBe(42);
    for (const fn of reads) await expect(c.query(fn, { vaultToken: reader })).resolves.toBeDefined();
  });
});
