/**
 * Offline tests for the Binance bridge. Fetch is mocked — no network, no keys.
 * Run: node --test scripts/binance-bridge.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { binanceRequest, loadBinancePortfolio } from "./binance-bridge.mjs";

const FORBIDDEN = /order|trade|withdraw|transfer|convert|loan/i;

const KEY = "test-key";
const SECRET = "test-secret";
const CREDS = { key: KEY, secret: SECRET };

function jsonResponse(status, body) {
  return {
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test("guard rejects non-GET Binance calls before fetch", async () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "post"]) {
    let called = 0;
    await assert.rejects(
      () =>
        binanceRequest("api.binance.com", "/api/v3/account", {
          method,
          creds: CREDS,
          fetchImpl() {
            called += 1;
            throw new Error("fetch called");
          },
        }),
      (err) => {
        assert.match(err.message, /GET only/);
        assert.doesNotMatch(err.message, /fetch called/);
        assert.doesNotMatch(err.message, new RegExp(SECRET));
        return true;
      },
    );
    assert.equal(called, 0);
  }
});

test("guard rejects order, trade, withdraw, transfer, convert, and loan paths", async () => {
  const paths = [
    "/api/v3/order",
    "/api/v3/allOrders",
    "/api/v3/order?symbol=BTCUSDT",
    "/api/v3/%6Frder",
    "/sapi/v1/margin/myTrades",
    "/sapi/v1/capital/withdraw/apply",
    "/sapi/v1/%77ithdraw/apply",
    "/sapi/v1/asset/transfer",
    "/sapi/v1/convert/getQuote",
    "/sapi/v1/loan/borrow",
    "/sapi/v1/margin/LOAN",
  ];
  for (const path of paths) {
    let called = 0;
    await assert.rejects(
      () =>
        binanceRequest("api.binance.com", path, {
          method: "GET",
          creds: CREDS,
          fetchImpl() {
            called += 1;
            throw new Error("fetch called");
          },
        }),
      (err) => {
        assert.match(err.message, /refused/);
        assert.match(err.message, /order\|trade\|withdraw\|transfer\|convert\|loan/);
        assert.doesNotMatch(err.message, /fetch called/);
        return true;
      },
    );
    assert.equal(called, 0, path);
  }
});

test("payload assembly from mocked Binance account and ticker responses", async () => {
  const calls = [];
  const fixtures = {
    "api.binance.com /api/v3/ticker/price": [
      { symbol: "BTCUSDT", price: "50000" },
      { symbol: "BTCGBP", price: "40000" },
      { symbol: "ETHUSDT", price: "2500" },
      { symbol: "BNBUSDT", price: "600" },
      { symbol: "DOGEBTC", price: "0.00001" },
    ],
    "api.binance.com /api/v3/account": {
      balances: [
        { asset: "BTC", free: "0.02", locked: "0" },
        { asset: "USDT", free: "100", locked: "5" },
        { asset: "ETH", free: "0", locked: "0" },
        { asset: "DOGE", free: "100", locked: "0" },
        { asset: "UNKNOWN", free: "3", locked: "0" },
      ],
    },
    "api.binance.com /sapi/v1/margin/account": {
      marginLevel: "12.5",
      totalNetAssetOfBtc: "0.012",
      userAssets: [
        {
          asset: "USDT",
          borrowed: "0",
          free: "0",
          interest: "0",
          locked: "0",
          netAsset: "0",
        },
        {
          asset: "BNB",
          borrowed: "0",
          free: "1",
          interest: "0",
          locked: "0",
          netAsset: "1",
        },
      ],
    },
    "api.binance.com /sapi/v1/margin/isolated/account": {
      assets: [
        {
          symbol: "ETHUSDT",
          marginLevel: "1.8",
          indexPrice: "2500",
          liquidatePrice: "3000",
          baseAsset: {
            asset: "ETH",
            borrowed: "2",
            free: "0",
            interest: "0.01",
            locked: "0",
            netAsset: "-2.01",
          },
          quoteAsset: {
            asset: "USDT",
            borrowed: "0",
            free: "6000",
            interest: "0",
            locked: "0",
            netAsset: "6000",
          },
        },
        {
          symbol: "SOLUSDT",
          marginLevel: "0",
          indexPrice: "150",
          liquidatePrice: "0",
          baseAsset: {
            asset: "SOL",
            borrowed: "0",
            free: "0",
            interest: "0",
            locked: "0",
            netAsset: "0",
          },
          quoteAsset: {
            asset: "USDT",
            borrowed: "0",
            free: "0",
            interest: "0",
            locked: "0",
            netAsset: "0",
          },
        },
        {
          symbol: "BTCUSDT",
          marginLevel: "2.5",
          indexPrice: "50000",
          liquidatePrice: "40000",
          baseAsset: {
            asset: "BTC",
            borrowed: "0",
            free: "0.1",
            interest: "0",
            locked: "0",
            netAsset: "0.1",
          },
          quoteAsset: {
            asset: "USDT",
            borrowed: "4000",
            free: "0",
            interest: "0",
            locked: "0",
            netAsset: "-4000",
          },
        },
      ],
    },
    "fapi.binance.com /fapi/v2/account": {
      totalWalletBalance: "10",
      positions: [
        {
          symbol: "ETHUSDT",
          positionAmt: "-1.5",
          unrealizedProfit: "25.5",
          isolatedWallet: "100",
          isolated: true,
          entryPrice: "2400",
          markPrice: "2500",
          liquidationPrice: "3000",
        },
        {
          symbol: "BTCUSDT",
          positionAmt: "0",
          unrealizedProfit: "0",
          isolatedWallet: "0",
          isolated: false,
          entryPrice: "0",
          markPrice: "0",
          liquidationPrice: "0",
        },
      ],
    },
    "dapi.binance.com /dapi/v1/account": {
      positions: [],
    },
  };

  const portfolio = await loadBinancePortfolio(CREDS, {
    async fetchImpl(url, init) {
      const u = new URL(url);
      const id = `${u.hostname} ${u.pathname}`;
      calls.push({ id, url: u, init });
      if (FORBIDDEN.test(u.pathname)) {
        throw new Error("forbidden path reached fetch: " + u.pathname);
      }
      if (!Object.prototype.hasOwnProperty.call(fixtures, id)) {
        throw new Error("unexpected " + id);
      }
      assert.equal(init.method, "GET");
      assert.equal(url.includes(SECRET), false);
      if (u.pathname === "/api/v3/ticker/price") {
        assert.equal(u.searchParams.has("signature"), false);
        assert.equal(init.headers, undefined);
      } else {
        assert.equal(u.searchParams.has("signature"), true);
        assert.equal(u.searchParams.get("recvWindow"), "10000");
        assert.equal(u.searchParams.has("timestamp"), true);
        assert.equal(init.headers["X-MBX-APIKEY"], KEY);
      }
      return jsonResponse(200, fixtures[id]);
    },
  });

  assert.deepEqual(
    calls.map((c) => c.id).sort(),
    Object.keys(fixtures).sort(),
  );
  assert.equal(portfolio.fxSource, "BTCUSDT/BTCGBP");
  assert.equal(portfolio.usdToGbp, 0.8);
  assert.equal(portfolio.usdPerGbp, 1.25);
  assert.equal(portfolio.unpriced, 1);
  assert.equal(portfolio.spotGbp, 924);
  assert.deepEqual(portfolio.spot, [
    { currency: "BTC", qty: 0.02, gbp: 800 },
    { currency: "USDT", qty: 105, gbp: 84 },
    { currency: "DOGE", qty: 100, gbp: 40 },
    { currency: "UNKNOWN", qty: 3, gbp: 0 },
  ]);
  // Idle futures wallet (totalWalletBalance 10) is not equity. Isolated interest
  // is in netAsset, so the ETH short is 6000 − 2.01×2500 = 975 USD, not 1000.
  assert.equal(portfolio.totalMarginNetEquityGbp, 2160.4);
  assert.match(portfolio.futuresFlag, /1 open position/);
  assert.deepEqual(portfolio.positions, [
    {
      exchange: "binance",
      market: "isolated",
      symbol: "ETHUSDT",
      base: "ETH",
      quote: "USDT",
      side: "short",
      baseBorrowed: 2,
      quoteNet: 6000,
      size: 2,
      mark: 2500,
      liqPrice: 3000,
      uPnlUsd: 0,
      uPnlGbp: 0,
      netEquityGbp: 780,
      marginLevel: 1.8,
    },
    {
      exchange: "binance",
      market: "isolated",
      symbol: "BTCUSDT",
      base: "BTC",
      quote: "USDT",
      side: "long",
      baseBorrowed: 0,
      quoteNet: -4000,
      size: 0.1,
      mark: 50000,
      liqPrice: 40000,
      uPnlUsd: 0,
      uPnlGbp: 0,
      netEquityGbp: 800,
      marginLevel: 2.5,
    },
    {
      exchange: "binance",
      market: "cross",
      symbol: "BNB",
      base: "BNB",
      side: "long",
      baseBorrowed: 0,
      size: 1,
      mark: 600,
      uPnlUsd: 0,
      uPnlGbp: 0,
      netEquityGbp: 480,
      marginLevel: 12.5,
    },
    {
      exchange: "binance",
      market: "usdm",
      symbol: "ETHUSDT",
      side: "short",
      size: 1.5,
      entry: 2400,
      mark: 2500,
      liqPrice: 3000,
      uPnlUsd: 25.5,
      uPnlGbp: 20.4,
      netEquityGbp: 100.4,
    },
  ]);
});

test("missing margin accounts are empty and FX falls back without GBP pairs", async () => {
  const portfolio = await loadBinancePortfolio(CREDS, {
    async fetchImpl(url) {
      const u = new URL(url);
      const id = `${u.hostname} ${u.pathname}`;
      if (id === "api.binance.com /api/v3/ticker/price") {
        return jsonResponse(200, [{ symbol: "BTCUSDT", price: "50000" }]);
      }
      if (id === "api.binance.com /api/v3/account") {
        return jsonResponse(200, {
          balances: [{ asset: "USDT", free: "100", locked: "0" }],
        });
      }
      if (
        id === "api.binance.com /sapi/v1/margin/account" ||
        id === "api.binance.com /sapi/v1/margin/isolated/account"
      ) {
        return jsonResponse(400, {
          code: -3003,
          msg: "Margin account does not exist.",
        });
      }
      if (id === "fapi.binance.com /fapi/v2/account") {
        return jsonResponse(200, { totalWalletBalance: "0", positions: [] });
      }
      if (id === "dapi.binance.com /dapi/v1/account") {
        return jsonResponse(200, { positions: [] });
      }
      throw new Error("unexpected " + id);
    },
  });

  assert.equal(portfolio.fxSource, "fallback");
  assert.equal(portfolio.usdToGbp, 0.7436);
  assert.equal(portfolio.usdPerGbp, 1 / 0.7436);
  assert.equal(portfolio.spotGbp, 74.36);
  assert.deepEqual(portfolio.spot, [{ currency: "USDT", qty: 100, gbp: 74.36 }]);
  assert.deepEqual(portfolio.positions, []);
  assert.equal(portfolio.totalMarginNetEquityGbp, 0);
  assert.match(portfolio.futuresFlag, /NO open positions/);
});

test("spot geo-block refuses to build a portfolio", async () => {
  await assert.rejects(
    () =>
      loadBinancePortfolio(CREDS, {
        async fetchImpl() {
          return jsonResponse(451, { code: 0, msg: "restricted" });
        },
      }),
    /GEO-BLOCKED \(451\)/,
  );
});
