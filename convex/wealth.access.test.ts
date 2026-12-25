import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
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

describe("private wealth write authorization", () => {
  it("rejects all anonymous financial-data writes", async () => {
    const c = convexTest(schema, modules);
    const { asset, margin } = await c.run(async (ctx) => ({
      asset: await ctx.db.insert("assets", { category: "property", label: "Fixture", source: "manual", currency: "GBP", lastValueGBP: 42 }),
      margin: await ctx.db.insert("marginPositions", { exchange: "fixture", market: "cross", symbol: "TEST", side: "long", size: 1, entryPrice: 1, markPrice: 1, uPnlUsd: 0, uPnlGbp: 0, netEquityGbp: 1, source: "manual", updatedAt: 1 }),
    }));
    const attempts = [
      [api.wealth.addMarginPosition, { market: "cross", symbol: "TEST", side: "long" }],
      [api.wealth.updateMarginPosition, { id: margin, size: 2 }], [api.wealth.removeMarginPosition, { id: margin }],
      [api.wealth.backfillBinanceHistory, { entries: [] }],
      [api.wealth.upsertAsset, { category: "property", label: "Injected" }], [api.wealth.removeAsset, { id: asset }],
      [api.wealth.setManualAssetValue, { label: "Fixture", valueGBP: 1 }], [api.wealth.seedBinanceSpot, {}],
      [api.wealth.setCashValue, { valueGBP: 1 }], [api.wealth.importSnapshot, { ts: 1, totalGBP: 1 }],
      [api.wealth.importSnapshots, { rows: [] }], [api.wealth.checkinSavings, { valueGBP: 1 }],
    ] as const;
    for (const [fn, args] of attempts) await expect(c.mutation(fn as never, args as never)).rejects.toThrow("Vault authentication required");
    const rows = await c.run(async (ctx) => ctx.db.query("assets").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].lastValueGBP).toBe(42);
  });

  it("permits owner and explicit writers without storing credentials; read-only clients cannot write", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession(), reader = "r".repeat(40), writer = "w".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, canWrite] of [["reader", reader, false], ["writer", writer, true]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: ["project-hub-data"], canWrite, active: true, createdAt: 1, updatedAt: 1 });
      }
    });
    const asset = await c.mutation(api.wealth.upsertAsset, { category: "property", label: "Fixture", lastValueGBP: 42, vaultSession });
    await expect(c.mutation(api.wealth.removeAsset, { id: asset, vaultToken: reader })).rejects.toThrow();
    await c.mutation(api.wealth.setManualAssetValue, { id: asset, expectedRevision: 0, label: "Fixture", valueGBP: 43, vaultToken: writer });
    const row = await c.run(async (ctx) => ctx.db.get(asset));
    expect(row?.lastValueGBP).toBe(43);
    expect(row).not.toHaveProperty("vaultToken");
    expect(row).not.toHaveProperty("vaultSession");
    const margin = await c.mutation(api.wealth.addMarginPosition, { market: "cross", symbol: "TEST", side: "long", vaultSession });
    await c.mutation(api.wealth.updateMarginPosition, { id: margin, size: 2, vaultToken: writer });
    await c.mutation(api.wealth.removeMarginPosition, { id: margin, vaultSession });
    await c.mutation(api.wealth.backfillBinanceHistory, { entries: [], vaultSession });
    await c.mutation(api.wealth.seedBinanceSpot, { vaultSession });
    await c.mutation(api.wealth.setCashValue, { valueGBP: 1, expectedTarget: null, vaultSession });
    await c.mutation(api.wealth.importSnapshot, { ts: 1, totalGBP: 1, vaultSession });
    await c.mutation(api.wealth.importSnapshots, { rows: [], vaultSession });
    await c.mutation(api.wealth.checkinSavings, { valueGBP: 1, expectedTarget: null, vaultSession });
    await c.mutation(internal.wealth._removeAssetForRefresh, { id: asset, expectedRevision: 1 });
    expect(await c.run(async (ctx) => ctx.db.get(asset))).toBeNull();
    const other = await c.mutation(api.wealth.upsertAsset, { category: "property", label: "Other", vaultSession });
    await c.mutation(api.wealth.removeAsset, { id: other, expectedRevision: 0, vaultSession });
    await expect(c.mutation(api.wealth.ingest, { token: "invalid", spotGbp: 1, positions: [] })).rejects.toThrow("unauthorized");
  });
});
