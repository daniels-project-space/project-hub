import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
import { refreshCryptoInternal, refreshPricesInternal } from "./wealthActions";
import { getFunctionName } from "convex/server";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("wealth refresh authorization", () => {
  it("does not return raw asset update errors and continues with other assets", async () => {
    const secret = "synthetic-mutation-error-secret";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const assets = [
        { _id: "first", category: "property", label: "First", source: "manual", currency: "GBP", lastValueGBP: 42 },
        { _id: "second", category: "property", label: "Second", source: "manual", currency: "GBP", lastValueGBP: 43 },
      ];
      const runMutation = vi.fn(async (_ref, args) => {
        if (args.id === "first") throw new Error(secret);
      });
      const ctx = { runQuery: vi.fn().mockResolvedValueOnce(assets).mockResolvedValueOnce(null), runMutation };
      const action = refreshPricesInternal as unknown as { _handler: (context: typeof ctx, args: object) => Promise<{ updated: number; errors: string[] }> };
      const result = await action._handler(ctx, {});
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(result.errors).toContain("property/First: refresh failed; verify current value");
      expect(result.updated).toBe(1);
      expect(runMutation).toHaveBeenCalledTimes(2);
    } finally { warn.mockRestore(); }
  });
  it("does not log stock provider credentials on failed or thrown requests", async () => {
    const secret = "synthetic-stock-secret-never-log";
    let throws = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://finnhub.io/")) {
        if (throws) throw new Error(`synthetic failure for ${url}`);
        return new Response("failed", { status: 503 });
      }
      return Response.json({});
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const c = convexTest(schema, modules);
      await c.run(async (ctx) => {
        await ctx.db.insert("secrets", { service: "finnhub", keyName: "FINNHUB_API_KEY", value: secret, scopes: [], aliases: [], sourceFiles: [] });
        await ctx.db.insert("assets", { category: "stocks", label: "Fixture", externalRef: "FIX", quantity: 1, source: "manual", currency: "GBP", lastValueGBP: 42 });
      });
      await c.action(internal.wealthActions.refreshPricesInternal, {});
      throws = true;
      await c.action(internal.wealthActions.refreshPricesInternal, {});
      expect(warn).toHaveBeenCalled();
      expect(warn.mock.calls.flat().map(String).join(" ")).not.toContain(secret);
    } finally { warn.mockRestore(); }
  });
  it("rejects anonymous public refresh before contacting a provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await expect(c.action(api.wealthActions.refreshCrypto, {})).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects the aggregate refresh entry point before contacting a provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await expect(c.action(api.wealthActions.refreshAll, {})).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects every other public action before provider or secret access", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    for (const fn of [api.wealthActions.refreshPrices, api.wealthActions.pollRentalRevenue, api.wealthActions.pollMusicIncome, api.wealthActions.persistFx]) {
      await expect(c.action(fn, {})).rejects.toThrow("Vault authentication required");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("allows owner and explicit write capability, but denies read-only, revoked and wildcard clients", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const reader = "r".repeat(40), writer = "w".repeat(40), revoked = "v".repeat(40), wildcard = "z".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services, canWrite, active] of [
        ["reader", reader, ["project-hub-data"], false, true], ["writer", writer, ["project-hub-data"], true, true],
        ["revoked", revoked, ["project-hub-data"], true, false], ["wildcard", wildcard, ["*"], true, true],
      ] as const) await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite, active, createdAt: 1, updatedAt: 1 });
    });
    for (const vaultToken of [reader, revoked, wildcard, "invalid"]) {
      await expect(c.action(api.wealthActions.refreshCrypto, { vaultToken })).rejects.toThrow("Vault authentication required");
    }
    const vaultSession = createVaultSession();
    await expect(c.action(api.wealthActions.refreshCrypto, { vaultToken: writer, vaultSession })).rejects.toThrow("exactly one");
    expect((await c.action(api.wealthActions.refreshCrypto, { vaultSession })).updated).toBe(0);
    expect((await c.action(api.wealthActions.refreshCrypto, { vaultToken: writer })).updated).toBe(0);
  });

  it("keeps scheduled internal entry paths independent of owner credentials", async () => {
    const fetch = vi.fn(async () => new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const c = convexTest(schema, modules);
      expect((await c.action(internal.wealthActions.refreshCryptoInternal, {})).updated).toBe(0);
      expect((await c.action(internal.wealthActions.refreshAllInternal, {})).crypto.updated).toBe(0);
      await c.action(internal.wealthActions.pollRentalRevenueCron, {});
      await c.action(internal.wealthActions.pollMusicIncomeCron, {});
      expect(await c.action(internal.wealthActions.persistFxInternal, {})).toBeNull();
      await c.run(async (ctx) => ctx.db.insert("assets", { category: "property", label: "Fixture", source: "manual", currency: "GBP", lastValueGBP: 42 }));
      expect((await c.action(internal.wealthActions.snapshot, {})).totalGBP).toBe(42);
      expect((await c.action(internal.wealthActions.refreshLive, {})).totalGBP).toBe(42);
      expect(await c.run(async (ctx) => ctx.db.query("netWorthSnapshots").collect())).toHaveLength(1);
      expect(warn.mock.calls.flat().join(" ")).not.toContain("Vault authentication required");
    } finally { warn.mockRestore(); }
  });

  it("keeps internal stale-asset cleanup working during a synthetic refresh", async () => {
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v3/brokerage/portfolios")) return Response.json({ portfolios: [{ uuid: "fixture" }] });
      if (url.endsWith("/api/v3/brokerage/portfolios/fixture")) return Response.json({ breakdown: { spot_positions: [
        { asset: "BTC", total_balance_crypto: 1, is_cash: false }, { asset: "USDC", total_balance_crypto: 2, is_cash: true },
      ] } });
      if (url.startsWith("https://api.coingecko.com/api/v3/simple/price")) return Response.json({ bitcoin: { gbp: 10 }, "usd-coin": { gbp: 1 } });
      throw new Error("Unexpected external request in fixture");
    });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    const ids = await c.run(async (ctx) => {
      for (const [keyName, value] of [["COINBASE_API_KEY", "fixture"], ["COINBASE_API_SECRET", Buffer.alloc(32, 7).toString("base64")]]) {
        await ctx.db.insert("secrets", { service: "coinbase", keyName, value, scopes: [], aliases: [], sourceFiles: [] });
      }
      return {
        stale: await ctx.db.insert("assets", { category: "crypto", label: "USDC (Coinbase)", source: "auto", currency: "USDC", lastValueGBP: 1 }),
        lump: await ctx.db.insert("assets", { category: "crypto", label: "Coinbase", source: "manual", currency: "GBP", lastValueGBP: 10 }),
      };
    });
    expect((await c.action(internal.wealthActions.refreshCryptoInternal, {})).updated).toBe(2);
    expect(await c.run(async (ctx) => ctx.db.get(ids.stale))).toBeNull();
    expect(await c.run(async (ctx) => ctx.db.get(ids.lump))).toBeNull();
    const rows = await c.run(async (ctx) => ctx.db.query("assets").collect());
    expect(rows.map((row) => row.label).sort()).toEqual(["BTC (Coinbase)", "USDC (Coinbase)"]);
  });
});

describe("price refresh revision parity", () => {
  it("preserves newer manual edits for every asset category and refreshes current revisions", async () => {
    vi.stubEnv("VAULT_ROOT_TOKEN", "r".repeat(40));
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    let first = true;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://data-asg.goldprice.org/")) {
        if (first) { first = false; entered(); await gate; }
        return Response.json({ items: [{ xauPrice: 100 }] });
      }
      if (url.startsWith("https://api.frankfurter.app/")) return Response.json({ rates: { GBP: 0.8 } });
      if (url.startsWith("https://query1.finance.yahoo.com/")) return Response.json({ chart: { result: [{ meta: { regularMarketPrice: 10 } }] } });
      throw new Error("Unexpected request in synthetic fixture");
    }));
    const c = convexTest(schema, modules), vaultToken = "r".repeat(40);
    const ids = await c.run(async ctx => {
      const fixtures = [
        { category: "stocks" as const, label: "Stocks", quantity: 2, externalRef: "FIX" },
        { category: "gold" as const, label: "Gold", quantity: 3 },
        { category: "cash" as const, label: "Cash", balanceNative: 4 },
        { category: "property" as const, label: "Property", balanceNative: 5 },
        { category: "inventory" as const, label: "Inventory", balanceNative: 6 },
      ];
      return await Promise.all(fixtures.map(row => ctx.db.insert("assets", { ...row, source: "manual", currency: "GBP", lastValueGBP: 1 })));
    });
    const refresh = c.action(internal.wealthActions.refreshPricesInternal, {});
    await started;
    for (const [index, label] of ["Stocks", "Gold", "Cash", "Property", "Inventory"].entries()) {
      await c.mutation(api.wealth.setManualAssetValue, { vaultToken, id: ids[index], expectedRevision: 0, label, valueGBP: 100 + index });
    }
    release();
    const stale = await refresh;
    expect(stale.updated).toBe(0);
    expect(stale.errors.filter(error => error.includes("refresh failed"))).toHaveLength(5);
    for (const [index, id] of ids.entries()) expect((await c.run(ctx => ctx.db.get(id)))?.lastValueGBP).toBe(100 + index);
    const current = await c.action(internal.wealthActions.refreshPricesInternal, {});
    expect(current.updated).toBe(5);
    for (const id of ids) expect((await c.run(ctx => ctx.db.get(id)))?.revision).toBe(2);
  });
});


describe("refresh cleanup revision parity", () => {
  it("preserves both auto and manual assets edited after cleanup selected them", async () => {
    vi.stubEnv("VAULT_ROOT_TOKEN", "r".repeat(40));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v3/brokerage/portfolios")) return Response.json({ portfolios: [{ uuid: "fixture" }] });
      if (url.endsWith("/api/v3/brokerage/portfolios/fixture")) return Response.json({ breakdown: { spot_positions: [
        { asset: "BTC", total_balance_crypto: 1, is_cash: false }, { asset: "USDC", total_balance_crypto: 2, is_cash: true },
      ] } });
      if (url.startsWith("https://api.coingecko.com/api/v3/simple/price")) return Response.json({ bitcoin: { gbp: 10 }, "usd-coin": { gbp: 1 } });
      throw new Error("Unexpected request in synthetic fixture");
    }));
    const c = convexTest(schema, modules);
    const ids = await c.run(async ctx => {
      for (const [keyName, value] of [["COINBASE_API_KEY", "fixture"], ["COINBASE_API_SECRET", Buffer.alloc(32, 7).toString("base64")]]) {
        await ctx.db.insert("secrets", { service: "coinbase", keyName, value, scopes: [], aliases: [], sourceFiles: [] });
      }
      return {
        auto: await ctx.db.insert("assets", { category: "crypto", label: "USDC (Coinbase)", source: "auto", currency: "USDC", lastValueGBP: 1 }),
        manual: await ctx.db.insert("assets", { category: "crypto", label: "Coinbase", source: "manual", currency: "GBP", lastValueGBP: 10 }),
      };
    });
    const cleanupIds: string[] = [];
    const ctx = {
      runQuery: async (ref: Parameters<typeof getFunctionName>[0], args: object) => c.query(ref as never, args as never),
      runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: { id?: string }) => {
        if (getFunctionName(ref) === "wealth:_removeAssetForRefresh") {
          cleanupIds.push(args.id!);
          if (args.id === ids.auto) await c.mutation(internal.wealth._upsertAutoAsset, { category: "crypto", label: "USDC (Coinbase)", currency: "USDC", newValueGBP: 7 });
          if (args.id === ids.manual) await c.mutation(api.wealth.setManualAssetValue, { vaultToken: "r".repeat(40), id: ids.manual, expectedRevision: 0, label: "Coinbase", category: "crypto", valueGBP: 20 });
        }
        return c.mutation(ref as never, args as never);
      },
    };
    const action = refreshCryptoInternal as unknown as { _handler: (context: typeof ctx, args: object) => Promise<{ updated: number; errors: string[] }> };
    const result = await action._handler(ctx, {});
    expect(cleanupIds).toEqual([ids.auto, ids.manual]);
    expect((await c.run(inner => inner.db.get(ids.auto)))?.lastValueGBP).toBe(7);
    expect((await c.run(inner => inner.db.get(ids.manual)))?.lastValueGBP).toBe(20);
    expect(result.errors.filter(error => error.includes("could not retire"))).toHaveLength(2);
    expect(result.errors.some(error => error.startsWith("retired manual"))).toBe(false);
  });
});
