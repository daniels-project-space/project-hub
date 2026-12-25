import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";

const ROOT_TOKEN = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", ROOT_TOKEN));
afterEach(() => vi.unstubAllEnvs());

// Include _generated so convex-test findModulesRoot can locate the root.
const modules = import.meta.glob("./**/*.*s");
function t() {
  return convexTest(schema, modules);
}

describe("wealth.getWealth aggregation", () => {
  it("empty DB returns zeroed shape, not a crash", async () => {
    const c = t();
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.totalGBP).toBe(0);
    expect(w.byCategory).toEqual({});
    expect(w.oldestPricedAt).toBeNull();
    expect(w.assetCount).toBe(0);
  });

  it("totalGBP = sum of lastValueGBP; byCategory groups + per-cat totals", async () => {
    const c = t();
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "crypto", label: "BTC", lastValueGBP: 1000,
    });
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "crypto", label: "ETH", lastValueGBP: 500,
    });
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "cash", label: "GBP cash", lastValueGBP: 250,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.totalGBP).toBe(1750);
    expect(w.assetCount).toBe(3);
    expect(w.byCategory.crypto.total).toBe(1500);
    expect(w.byCategory.cash.total).toBe(250);
    expect(w.byCategory.crypto.assets.map((a: any) => a.label).sort()).toEqual(["BTC", "ETH"]);
  });

  it("assets with no lastValueGBP count as 0 (null surfaced, not NaN)", async () => {
    const c = t();
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "gold", label: "unpriced" });
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "gold", label: "priced", lastValueGBP: 300,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.totalGBP).toBe(300);
    const unpriced = w.byCategory.gold.assets.find((a: any) => a.label === "unpriced");
    expect(unpriced.lastValueGBP).toBeNull();
    expect(unpriced.lastPricedAt).toBeNull();
    expect(Number.isNaN(w.totalGBP)).toBe(false);
  });

  it("oldestPricedAt = MIN lastPricedAt across priced assets; ignores unpriced", async () => {
    const c = t();
    // upsertAsset only stamps lastPricedAt when lastValueGBP is provided,
    // so use the internal auto-upsert with explicit pricedAt for control.
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "old", currency: "GBP",
      newValueGBP: 100, pricedAt: 1000,
    });
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "new", currency: "GBP",
      newValueGBP: 200, pricedAt: 9000,
    });
    // an unpriced asset must NOT drag oldestPricedAt
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "gold", label: "noprice" });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.oldestPricedAt).toBe(1000);
    expect(w.totalGBP).toBe(300);
  });
});

describe("manual upsertAsset / removeAsset", () => {
  it("insert then patch by id (no duplicate row)", async () => {
    const c = t();
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "property", label: "Flat", lastValueGBP: 200000,
    });
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      id, expectedRevision: 0, category: "property", label: "Flat", lastValueGBP: 210000,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.assetCount).toBe(1);
    expect(w.totalGBP).toBe(210000);
  });

  it("defaults currency to GBP; source is 'manual'", async () => {
    const c = t();
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "cash", label: "wallet", lastValueGBP: 40,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    const a = w.byCategory.cash.assets[0];
    expect(a.currency).toBe("GBP");
    expect(a.source).toBe("manual");
  });

  it("removeAsset deletes; getWealth reflects removal", async () => {
    const c = t();
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "stocks", label: "AAPL", lastValueGBP: 999,
    });
    await c.mutation(api.wealth.removeAsset, { vaultToken: ROOT_TOKEN, id, expectedRevision: 0 });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.assetCount).toBe(0);
    expect(w.totalGBP).toBe(0);
  });

  it("EDGE: huge 1e15 value aggregates without overflow corruption", async () => {
    const c = t();
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "inventory", label: "whale", lastValueGBP: 1e15,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.totalGBP).toBe(1e15);
  });

  it("EDGE: negative value (debt-like) is summed, not clamped", async () => {
    const c = t();
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "cash", label: "pos", lastValueGBP: 100 });
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "cash", label: "neg", lastValueGBP: -30 });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.totalGBP).toBe(70);
  });
});

describe("anti-staleness contract: _upsertAutoAsset", () => {
  it("keeps previous value + lastPricedAt when newValueGBP is ABSENT", async () => {
    const c = t();
    // First fresh price.
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "BTC", currency: "GBP",
      newValueGBP: 50000, pricedAt: 1234,
    });
    let w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    let btc = w.byCategory.crypto.assets.find((a: any) => a.label === "BTC");
    expect(btc.lastValueGBP).toBe(50000);
    expect(btc.lastPricedAt).toBe(1234);

    // Second upsert WITHOUT a value (API failed) — must NOT clobber.
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "BTC", currency: "GBP",
      quantity: 1.5, // metadata updates fine, but value must persist
    });
    w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    btc = w.byCategory.crypto.assets.find((a: any) => a.label === "BTC");
    expect(btc.lastValueGBP).toBe(50000); // PRESERVED
    expect(btc.lastPricedAt).toBe(1234);  // PRESERVED
    expect(btc.quantity).toBe(1.5);       // metadata still updated
  });

  it("brand-new auto asset with NO value inserts as unpriced (null/null)", async () => {
    const c = t();
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "stocks", label: "TSLA", currency: "GBP",
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    const tsla = w.byCategory.stocks.assets.find((a: any) => a.label === "TSLA");
    expect(tsla.lastValueGBP).toBeNull();
    expect(tsla.lastPricedAt).toBeNull();
  });

  it("fresh value DOES overwrite previous (positive case for the guard)", async () => {
    const c = t();
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "ETH", currency: "GBP",
      newValueGBP: 100, pricedAt: 1,
    });
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "ETH", currency: "GBP",
      newValueGBP: 999, pricedAt: 2,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    const eth = w.byCategory.crypto.assets.find((a: any) => a.label === "ETH");
    expect(eth.lastValueGBP).toBe(999);
    expect(eth.lastPricedAt).toBe(2);
  });

  it("auto upsert keys on (category,label,source=auto): no dup, manual sibling untouched", async () => {
    const c = t();
    // manual BTC and auto BTC must coexist as separate rows.
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN,
      category: "crypto", label: "BTC", lastValueGBP: 10,
    });
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "BTC", currency: "GBP", newValueGBP: 20, pricedAt: 5,
    });
    await c.mutation(internal.wealth._upsertAutoAsset, {
      category: "crypto", label: "BTC", currency: "GBP", newValueGBP: 30, pricedAt: 6,
    });
    const w = await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN });
    expect(w.byCategory.crypto.assets).toHaveLength(2); // 1 manual + 1 auto
    expect(w.totalGBP).toBe(40); // 10 manual + 30 auto (auto updated in place)
  });
});

describe("cash account isolation", () => {
  it("does not overwrite a separate Revolut savings account when setting Cash", async () => {
    const c = t();
    await c.mutation(api.wealth.checkinSavings, { vaultToken: ROOT_TOKEN, valueGBP: 1250, expectedTarget: null });
    await c.mutation(api.wealth.setCashValue, { vaultToken: ROOT_TOKEN, valueGBP: 75, expectedTarget: null });
    const rows = (await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN })).byCategory.cash.assets;
    expect(rows.find(a => a.label === "Savings (Revolut)")?.lastValueGBP).toBe(1250);
    expect(rows.find(a => a.label === "Cash")?.lastValueGBP).toBe(75);
  });

  it("refuses an ambiguous Cash target rather than choosing an arbitrary row", async () => {
    const c = t();
    const [first, second] = await c.run(async ctx => Promise.all([20, 30].map(lastValueGBP => ctx.db.insert("assets", { category: "cash", label: "Cash", source: "manual", currency: "GBP", lastValueGBP }))));
    await expect(c.mutation(api.wealth.setCashValue, { vaultToken: ROOT_TOKEN, valueGBP: 99, expectedTarget: null })).rejects.toThrow("Multiple manual cash accounts");
    expect((await c.run(ctx => ctx.db.get(first)))?.lastValueGBP).toBe(20);
    expect((await c.run(ctx => ctx.db.get(second)))?.lastValueGBP).toBe(30);
  });
});

describe("asset revision tracking", () => {
  it("advances the same asset version across manual edit, full edit, and price refresh", async () => {
    const c = t();
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "cash", label: "Cash", lastValueGBP: 20 });
    const revision = async () => (await c.run(ctx => ctx.db.get(id)))?.revision ?? 0;
    expect(await revision()).toBe(0);
    await c.mutation(api.wealth.setCashValue, { vaultToken: ROOT_TOKEN, valueGBP: 21, expectedTarget: { id, revision: 0 } });
    expect(await revision()).toBe(1);
    await c.mutation(api.wealth.setManualAssetValue, { vaultToken: ROOT_TOKEN, id, expectedRevision: 1, label: "Cash", category: "cash", valueGBP: 22 });
    expect(await revision()).toBe(2);
    await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, id, expectedRevision: 2, category: "cash", label: "Cash", lastValueGBP: 23 });
    expect(await revision()).toBe(3);
    await c.mutation(internal.wealth._setAssetValue, { id, valueGBP: 24, pricedAt: 1, expectedRevision: 3 });
    expect(await revision()).toBe(4);
    const row = (await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN })).byCategory.cash.assets.find(a => a._id === id);
    expect(row?.revision).toBe(4);
  });
  it("advances existing savings records when a check-in changes them", async () => {
    const c = t();
    await c.mutation(api.wealth.checkinSavings, { vaultToken: ROOT_TOKEN, valueGBP: 20, expectedTarget: null });
    const target = (await c.query(api.wealth.getSavingsCheckin, { vaultToken: ROOT_TOKEN })).target;
    await c.mutation(api.wealth.checkinSavings, { vaultToken: ROOT_TOKEN, valueGBP: 21, expectedTarget: target });
    const row = (await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN })).byCategory.cash.assets.find(a => a.label === "Savings (Revolut)");
    expect(row?.revision).toBe(1);
  });
});

describe("stale price refresh", () => {
  it("rejects a refresh based on a version superseded by a manual edit", async () => {
    const c = t();
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "cash", label: "Cash", lastValueGBP: 20 });
    await c.mutation(api.wealth.setCashValue, { vaultToken: ROOT_TOKEN, valueGBP: 21, expectedTarget: { id, revision: 0 } });
    await expect(c.mutation(internal.wealth._setAssetValue, { id, valueGBP: 99, pricedAt: 1, expectedRevision: 0 })).rejects.toThrow("changed");
    expect((await c.run(ctx => ctx.db.get(id)))?.lastValueGBP).toBe(21);
  });
});

describe("asset revision parity", () => {
  it("advances auto-asset and AI-income updates", async () => {
    const c = t();
    const auto = await c.mutation(internal.wealth._upsertAutoAsset, { category: "crypto", label: "Synthetic coin", currency: "GBP", newValueGBP: 1 });
    await c.mutation(internal.wealth._upsertAutoAsset, { category: "crypto", label: "Synthetic coin", currency: "GBP", newValueGBP: 2 });
    expect((await c.run(ctx => ctx.db.get(auto)))?.revision).toBe(1);
    const payload = { source: "fixture", streamsTotal: 1, balanceUsd: 1, estUsd: 1, balanceGbp: 1, historyJson: "[]" };
    await c.mutation(internal.wealth._setAiIncome, payload);
    await c.mutation(internal.wealth._setAiIncome, { ...payload, balanceGbp: 2 });
    const rows = await c.run(ctx => ctx.db.query("assets").collect());
    expect(rows.find(row => row.externalRef === "distrokid-music")?.revision).toBe(1);
  });
  it("advances the Binance bridge asset version", async () => {
    const c = t(), token = "fixture-bridge-only";
    await c.run(ctx => ctx.db.insert("secrets", { service: "convex", keyName: "BINANCE_BRIDGE_TOKEN", value: token, scopes: [], aliases: [], sourceFiles: [] }));
    await c.mutation(api.wealth.ingest, { token, spotGbp: 10, positions: [] });
    await c.mutation(api.wealth.ingest, { token, spotGbp: 11, positions: [] });
    const rows = await c.run(ctx => ctx.db.query("assets").collect());
    expect(rows.find(row => row.label === "Binance")?.revision).toBe(1);
  });
  it("fails closed for corrupt or exhausted revisions", async () => {
    const c = t();
    const id = await c.run(ctx => ctx.db.insert("assets", { category: "cash", label: "Cash", source: "manual", currency: "GBP", lastValueGBP: 10, revision: Number.MAX_SAFE_INTEGER }));
    await expect(c.mutation(api.wealth.setCashValue, { vaultToken: ROOT_TOKEN, valueGBP: 11, expectedTarget: { id, revision: Number.MAX_SAFE_INTEGER } })).rejects.toThrow("Invalid asset revision");
    expect((await c.run(ctx => ctx.db.get(id)))?.lastValueGBP).toBe(10);
  });
});

it("advances the savings revision when month-end banking changes it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-01-31T23:50:00Z"));
  try {
    const c = t();
    await c.mutation(api.wealth.checkinSavings, { vaultToken: ROOT_TOKEN, valueGBP: 20, expectedTarget: null });
    expect(await c.mutation(internal.wealth.bankMonthlyCashflow, {})).toMatchObject({ banked: true });
    const row = (await c.query(api.wealth.getWealth, { vaultToken: ROOT_TOKEN })).byCategory.cash.assets.find(a => a.label === "Savings (Revolut)");
    expect(row?.revision).toBe(1);
  } finally { vi.useRealTimers(); }
});

describe("refresh asset cleanup", () => {
  it("does not remove an asset changed after it was selected for cleanup", async () => {
    const c = t();
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken: ROOT_TOKEN, category: "crypto", label: "Coinbase", lastValueGBP: 20 });
    await c.mutation(api.wealth.setManualAssetValue, { vaultToken: ROOT_TOKEN, id, expectedRevision: 0, label: "Coinbase", category: "crypto", valueGBP: 21 });
    await expect(c.mutation(internal.wealth._removeAssetForRefresh, { id, expectedRevision: 0 })).rejects.toThrow("changed");
    expect((await c.run(ctx => ctx.db.get(id)))?.lastValueGBP).toBe(21);
    await c.mutation(internal.wealth._removeAssetForRefresh, { id, expectedRevision: 1 });
    expect(await c.run(ctx => ctx.db.get(id))).toBeNull();
  });
});
