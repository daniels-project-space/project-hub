#!/usr/bin/env node
/**
 * Binance VPS → Convex bridge.
 *
 * Convex cloud is geo-blocked from Binance (HTTP 451), so this script runs on
 * the VPS — `vault-run --project binance-bridge -- node scripts/binance-bridge.mjs`
 * — where the IP is allow-listed. vault-run injects BINANCE_API_KEY and
 * BINANCE_API_SECRET. The script prices the account and POSTs the same
 * `binance:ingest` payload the Project Hub Binance tile already reads.
 *
 * Aria was removed. Spot, cross margin, isolated margin, and USD prices used
 * to come from the local aria service (ARIA_BASE, default http://127.0.0.1:4001,
 * e.g. `${ARIA}/api/finance/portfolio`). Aria is retired, so every run died
 * with "fetch failed" before Binance or Convex. Those reads are now direct
 * Binance REST calls. Futures (USD-M and COIN-M) were already signed reads
 * from this VPS and still use the same HMAC-SHA256 query signature.
 *
 * READ-ONLY. `binanceRequest` throws on any non-GET and on any path matching
 * /order|trade|withdraw|transfer|convert|loan/i. It never places an order or
 * moves funds.
 *
 *   GET /api/v3/account                    spot balances (signed)
 *   GET /sapi/v1/margin/account            cross margin (signed)
 *   GET /sapi/v1/margin/isolated/account   isolated margin (signed)
 *   GET /api/v3/ticker/price               public prices, including the GBP cross
 *   GET /fapi/v2/account                   USD-M futures (signed)
 *   GET /dapi/v1/account                   COIN-M futures (signed)
 *
 * USD value is quantity × the Binance USDT price. USDT/USDC/BUSD/DAI count as
 * $1, the same stable treatment as before. GBP comes from a Binance cross
 * (BTCUSDT/BTCGBP, then ETH, then BNB). The old 0.7436 figure is only a last
 * resort when the ticker has no GBP pair. CoinGecko ids are gone: the ingest
 * payload has no id field, and prices are Binance's.
 *
 * Isolated and cross net equity is base net asset × its USD price + quote net
 * asset × its USD price. On a USD-quoted pair the base price is the index, so
 * a short is quote net + base net × index — the old
 * `quoteNet − liability × indexPrice` identity, with Binance netAsset (borrowed
 * plus interest) as the liability. Account payloads have no average entry, and
 * trade history is not called, so margin unrealized PnL is 0. Futures unrealized
 * PnL is still Binance `unrealizedProfit`. Net equity is what rolls into the
 * tile. An idle futures wallet with no open position is not added (same as before).
 *
 * Scheduled by systemd `binance-bridge.timer` (every ~12h — do not shorten).
 * Logs statuses, counts, and totals only. Never a key, secret, signature, or token.
 */

import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CONVEX_URL =
  process.env.CONVEX_URL || "https://fantastic-roadrunner-485.convex.cloud";

// GBP per 1 USD. Used only when the public ticker has no GBP pair.
const USD_TO_GBP_FALLBACK = 0.7436;

// $1 pegs. Everything else is marked from /api/v3/ticker/price.
const STABLE = new Set(["USDT", "USDC", "BUSD", "DAI"]);

const FORBIDDEN_PATH = /order|trade|withdraw|transfer|convert|loan/i;

function binancePathname(pathAndQuery) {
  const raw = String(pathAndQuery || "").split("?")[0];
  let pathname = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      pathname = new URL(raw).pathname;
    } catch {
      pathname = raw;
    }
  }
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // Keep the raw pathname when it isn't valid percent-encoding.
  }
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  return pathname;
}

/**
 * Throws before any network call when the method isn't GET or the path is a
 * trading / transfer endpoint. `method` is normalized; only GET proceeds.
 */
export function assertBinanceReadOnly(method, pathAndQuery) {
  const verb = String(method || "GET").trim().toUpperCase();
  const pathname = binancePathname(pathAndQuery);
  if (verb !== "GET") {
    throw new Error(
      `Binance ${verb} ${pathname} refused: read-only bridge allows GET only`,
    );
  }
  if (FORBIDDEN_PATH.test(pathname)) {
    throw new Error(
      `Binance GET ${pathname} refused: path matches order|trade|withdraw|transfer|convert|loan`,
    );
  }
  return pathname;
}

/**
 * Signed (HMAC-SHA256 over the query string) or public GET. The guard runs
 * before the secret is used and before fetch. HTTP failures come back as
 * `{ status, json }` — callers decide whether that aborts the push.
 */
export async function binanceRequest(host, pathAndQuery, opts = {}) {
  const pathname = assertBinanceReadOnly(opts.method || "GET", pathAndQuery);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("global fetch is required for Binance requests");
  }

  const extra = opts.query ? String(opts.query) : "";
  let qs = extra;
  const creds = opts.creds;
  if (creds) {
    const ts = Date.now();
    const baseQuery = `${extra ? extra + "&" : ""}timestamp=${ts}&recvWindow=10000`;
    const sig = crypto
      .createHmac("sha256", creds.secret)
      .update(baseQuery)
      .digest("hex");
    qs = `${baseQuery}&signature=${sig}`;
  }

  const url = `https://${host}${pathname}${qs ? "?" + qs : ""}`;
  const headers = creds ? { "X-MBX-APIKEY": creds.key } : undefined;
  const timeoutMs = opts.timeoutMs ?? 15000;

  let res;
  try {
    res = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const name = e && e.name;
    const error =
      name === "TimeoutError" || name === "AbortError" ? "timeout" : "fetch failed";
    return { status: 0, json: null, error };
  }

  const text = typeof res.text === "function" ? await res.text() : "";
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, json };
}

function num(v) {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function money(n) {
  return +n.toFixed(2);
}

function px4(n) {
  return +n.toFixed(4);
}

function qty6(n) {
  return +Math.abs(n).toFixed(6);
}

function live(n) {
  return Math.abs(n) > 1e-12;
}

function tickerMap(rows) {
  const prices = new Map();
  if (!Array.isArray(rows)) return prices;
  for (const row of rows) {
    const px = num(row?.price);
    if (row?.symbol && px > 0) prices.set(row.symbol, px);
  }
  return prices;
}

function usdPrice(asset, prices) {
  if (!asset) return 0;
  if (STABLE.has(asset)) return 1;
  for (const quote of ["USDT", "USDC", "FDUSD", "BUSD", "TUSD"]) {
    const px = prices.get(`${asset}${quote}`);
    if (px > 0) return px;
  }
  const btc = prices.get("BTCUSDT");
  const viaBtc = prices.get(`${asset}BTC`);
  if (viaBtc > 0 && btc > 0) return viaBtc * btc;
  const eth = prices.get("ETHUSDT");
  const viaEth = prices.get(`${asset}ETH`);
  if (viaEth > 0 && eth > 0) return viaEth * eth;
  const bnb = prices.get("BNBUSDT");
  const viaBnb = prices.get(`${asset}BNB`);
  if (viaBnb > 0 && bnb > 0) return viaBnb * bnb;
  return 0;
}

function fxFromPrices(prices) {
  for (const pair of ["USDTGBP", "USDCGBP"]) {
    const px = prices.get(pair);
    if (px > 0) return { usdToGbp: px, fxSource: pair };
  }
  for (const base of ["BTC", "ETH", "BNB"]) {
    const usd = prices.get(`${base}USDT`);
    const gbp = prices.get(`${base}GBP`);
    if (usd > 0 && gbp > 0) {
      return { usdToGbp: gbp / usd, fxSource: `${base}USDT/${base}GBP` };
    }
  }
  return { usdToGbp: USD_TO_GBP_FALLBACK, fxSource: "fallback" };
}

function formatStatus(res) {
  const parts = [`status=${res?.status ?? 0}`];
  const body =
    res?.json && typeof res.json === "object" && !Array.isArray(res.json)
      ? res.json
      : null;
  if (
    body &&
    body.code !== undefined &&
    (typeof body.code === "number" || typeof body.code === "string")
  ) {
    parts.push(`code=${body.code}`);
  }
  if (body && typeof body.msg === "string" && body.msg) {
    parts.push(`msg=${body.msg.slice(0, 180)}`);
  }
  if (res?.error) parts.push(`error=${res.error}`);
  return parts.join(" ");
}

function isMissingMargin(res) {
  return res?.json?.code === -3003;
}

function buildSpot(account, prices, usdToGbp) {
  const balances = account?.balances || [];
  const spot = [];
  let spotUsd = 0;
  let unpriced = 0;
  for (const b of balances) {
    const sym = b?.asset;
    if (!sym || typeof sym !== "string") continue;
    const qty = num(b.free) + num(b.locked);
    if (!(qty > 0)) continue;
    let usd;
    if (STABLE.has(sym)) {
      usd = qty;
    } else {
      const px = usdPrice(sym, prices);
      if (!(px > 0)) unpriced += 1;
      usd = qty * px;
    }
    spotUsd += usd;
    spot.push({ currency: sym, qty, gbp: money(usd * usdToGbp) });
  }
  return { spot, spotGbp: money(spotUsd * usdToGbp), unpriced };
}

function netOf(asset) {
  if (!asset) return 0;
  if (asset.netAsset !== undefined && asset.netAsset !== null && asset.netAsset !== "") {
    return num(asset.netAsset);
  }
  return num(asset.free) + num(asset.locked) - num(asset.borrowed) - num(asset.interest);
}

function appendIsolated(account, prices, usdToGbp, positions) {
  let added = 0;
  for (const row of account?.assets || []) {
    if (!row?.symbol) continue;
    const base = row.baseAsset || {};
    const quote = row.quoteAsset || {};
    const baseBorrowed = num(base.borrowed);
    const baseInterest = num(base.interest);
    const quoteBorrowed = num(quote.borrowed);
    const quoteInterest = num(quote.interest);
    const baseNet = netOf(base);
    const quoteNet = netOf(quote);
    if (
      !live(baseBorrowed) &&
      !live(baseInterest) &&
      !live(quoteBorrowed) &&
      !live(quoteInterest) &&
      !live(baseNet) &&
      !live(quoteNet)
    ) {
      continue;
    }

    const quoteUsd = usdPrice(quote.asset, prices);
    const index = num(row.indexPrice);
    const baseUsd =
      index > 0 && quoteUsd > 0 ? index * quoteUsd : usdPrice(base.asset, prices);
    if ((live(baseNet) || live(baseBorrowed) || live(baseInterest)) && !(baseUsd > 0)) {
      throw new Error(
        `Binance isolated ${row.symbol || "?"} base ${base.asset || "?"} has no USD price`,
      );
    }
    if ((live(quoteNet) || live(quoteBorrowed) || live(quoteInterest)) && !(quoteUsd > 0)) {
      throw new Error(
        `Binance isolated ${row.symbol || "?"} quote ${quote.asset || "?"} has no USD price`,
      );
    }

    const netUsd = baseNet * baseUsd + quoteNet * quoteUsd;
    const netGbp = money(netUsd * usdToGbp);
    const baseLiabUsd = (baseBorrowed + baseInterest) * baseUsd;
    const quoteLiabUsd = (quoteBorrowed + quoteInterest) * quoteUsd;
    const side =
      baseLiabUsd > 0 && baseLiabUsd >= quoteLiabUsd ? "short" : "long";
    const size =
      side === "short"
        ? baseBorrowed > 0
          ? baseBorrowed
          : Math.abs(baseNet)
        : Math.abs(baseNet) > 0
          ? Math.abs(baseNet)
          : Math.abs(quoteNet);

    const pos = {
      exchange: "binance",
      market: "isolated",
      symbol: row.symbol,
      base: base.asset,
      quote: quote.asset,
      side,
      baseBorrowed,
      quoteNet,
      size: qty6(size),
      mark: px4(index > 0 ? index : baseUsd),
      liqPrice: px4(num(row.liquidatePrice)),
      uPnlUsd: 0,
      uPnlGbp: 0,
      netEquityGbp: netGbp,
    };
    const marginLevel = num(row.marginLevel);
    if (marginLevel > 0) pos.marginLevel = px4(marginLevel);
    positions.push(pos);
    added += netGbp;
  }
  return added;
}

function appendCross(account, prices, usdToGbp, positions) {
  let added = 0;
  const accountLevel = num(account?.marginLevel);
  for (const a of account?.userAssets || []) {
    if (!a?.asset) continue;
    const borrowed = num(a.borrowed);
    const interest = num(a.interest);
    const net = netOf(a);
    const free = num(a.free) + num(a.locked);
    if (!live(borrowed) && !live(interest) && !live(net) && !live(free)) continue;

    const px = usdPrice(a.asset, prices);
    if ((live(net) || live(borrowed) || live(interest)) && !(px > 0)) {
      throw new Error(`Binance cross ${a.asset || "?"} has no USD price`);
    }
    const netUsd = net * px;
    const netGbp = money(netUsd * usdToGbp);
    const pos = {
      exchange: "binance",
      market: "cross",
      symbol: a.asset,
      base: a.asset,
      side: net < 0 ? "short" : "long",
      baseBorrowed: borrowed,
      size: qty6(Math.abs(net) > 0 ? Math.abs(net) : borrowed),
      mark: px4(px),
      uPnlUsd: 0,
      uPnlGbp: 0,
      netEquityGbp: netGbp,
    };
    if (accountLevel > 0) pos.marginLevel = px4(accountLevel);
    positions.push(pos);
    added += netGbp;
  }
  return added;
}

// Map a live Binance futures account (USD-M /fapi or COIN-M /dapi) into
// position rows. Returns the GBP equity added. Open positions only — an idle
// wallet is not equity on the tile.
function mapFutures(acct, marketLabel, usdToGbp, positions) {
  if (!acct || !acct.json || !Array.isArray(acct.json.positions)) return 0;
  const open = acct.json.positions.filter(
    (p) => num(p.positionAmt) !== 0,
  );
  let addedGbp = 0;
  for (const p of open) {
    const amt = num(p.positionAmt);
    const uPnlUsd = num(p.unrealizedProfit);
    const isoWallet = num(p.isolatedWallet);
    const isIsolated = p.isolated === true || p.isolated === "true";
    const netUsd = isIsolated ? isoWallet + uPnlUsd : uPnlUsd;
    const netGbp = money(netUsd * usdToGbp);
    addedGbp += netGbp;
    const row = {
      exchange: "binance",
      market: marketLabel, // "usdm" | "coinm"
      symbol: p.symbol,
      side: amt < 0 ? "short" : "long",
      size: qty6(amt),
      entry: px4(num(p.entryPrice)),
      mark: px4(num(p.markPrice || p.entryPrice)),
      liqPrice: px4(num(p.liquidationPrice)),
      uPnlUsd: money(uPnlUsd),
      uPnlGbp: money(uPnlUsd * usdToGbp),
      netEquityGbp: netGbp,
    };
    positions.push(row);
  }
  return addedGbp;
}

function requirePayload(res, label, predicate) {
  if (res.status === 451) {
    throw new Error(`Binance ${label} GEO-BLOCKED (451). Refusing to push.`);
  }
  if (res.status !== 200 || !predicate(res.json)) {
    throw new Error(`Binance ${label} failed ${formatStatus(res)}`);
  }
  return res.json;
}

function marginAccount(res, label, key) {
  if (res.status === 200) {
    if (!res.json || typeof res.json !== "object" || Array.isArray(res.json)) {
      throw new Error(`Binance ${label} failed ${formatStatus(res)}`);
    }
    if (!Array.isArray(res.json[key])) {
      throw new Error(`Binance ${label} payload missing ${key}`);
    }
    return res.json;
  }
  if (isMissingMargin(res)) return null;
  if (res.status === 451) {
    throw new Error(`Binance ${label} GEO-BLOCKED (451). Refusing to push.`);
  }
  throw new Error(`Binance ${label} failed ${formatStatus(res)}`);
}

/**
 * Fetch the read-only snapshot and shape it into the `binance:ingest` args
 * (without the bridge token or updatedAt — main() adds those).
 */
export async function loadBinancePortfolio(creds, opts = {}) {
  const key = typeof creds?.key === "string" ? creds.key.trim() : "";
  const secret = typeof creds?.secret === "string" ? creds.secret.trim() : "";
  if (!key || !secret) {
    throw new Error("Binance creds unavailable (BINANCE_API_KEY/SECRET)");
  }
  const signed = { ...opts, creds: { key, secret } };
  const pub = { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs };

  const [tickers, spotRes, crossRes, isolatedRes, usdm, coinm] = await Promise.all([
    binanceRequest("api.binance.com", "/api/v3/ticker/price", pub),
    binanceRequest("api.binance.com", "/api/v3/account", signed),
    binanceRequest("api.binance.com", "/sapi/v1/margin/account", signed),
    binanceRequest("api.binance.com", "/sapi/v1/margin/isolated/account", signed),
    binanceRequest("fapi.binance.com", "/fapi/v2/account", signed),
    binanceRequest("dapi.binance.com", "/dapi/v1/account", signed),
  ]);

  const tickerJson = requirePayload(
    tickers,
    "ticker",
    (j) => Array.isArray(j),
  );
  const prices = tickerMap(tickerJson);
  if (!(prices.get("BTCUSDT") > 0)) {
    throw new Error("Binance ticker missing BTCUSDT; refusing to price the portfolio");
  }
  const spotJson = requirePayload(
    spotRes,
    "spot",
    (j) => j && Array.isArray(j.balances),
  );
  const cross = marginAccount(crossRes, "cross margin", "userAssets");
  const isolated = marginAccount(isolatedRes, "isolated margin", "assets");

  const { usdToGbp, fxSource } = fxFromPrices(prices);
  const { spot, spotGbp, unpriced } = buildSpot(spotJson, prices, usdToGbp);

  const positions = [];
  let totalMarginNetEquityGbp = 0;
  if (isolated) {
    totalMarginNetEquityGbp += appendIsolated(isolated, prices, usdToGbp, positions);
  }
  if (cross) {
    totalMarginNetEquityGbp += appendCross(cross, prices, usdToGbp, positions);
  }

  let futuresFlag;
  if (usdm.status === 451 || coinm.status === 451) {
    futuresFlag = `Binance futures GEO-BLOCKED (451) from this VPS (fapi=${usdm.status} dapi=${coinm.status}). Futures equity NOT available.`;
  } else if (usdm.status !== 200 && coinm.status !== 200) {
    futuresFlag = `Binance futures fetch failed (fapi=${usdm.status} dapi=${coinm.status}). No futures rows added.`;
  } else {
    const before = positions.length;
    totalMarginNetEquityGbp += mapFutures(usdm, "usdm", usdToGbp, positions);
    totalMarginNetEquityGbp += mapFutures(coinm, "coinm", usdToGbp, positions);
    const added = positions.length - before;
    const usdmWallet = usdm.json?.totalWalletBalance ?? "0";
    futuresFlag =
      added > 0
        ? `Binance futures LIVE: ${added} open position(s) (fapi=${usdm.status} dapi=${coinm.status}).`
        : `Binance futures LIVE: NO open positions (fapi=${usdm.status} totalWallet=${usdmWallet}, dapi=${coinm.status}).`;
  }

  return {
    spotGbp,
    spot,
    positions,
    totalMarginNetEquityGbp: +totalMarginNetEquityGbp.toFixed(2),
    usdPerGbp: usdToGbp > 0 ? 1 / usdToGbp : null,
    fxSource,
    usdToGbp,
    unpriced,
    futuresFlag,
  };
}

function loadBinanceCreds() {
  if (process.env.BINANCE_API_KEY && process.env.BINANCE_API_SECRET) {
    return {
      key: process.env.BINANCE_API_KEY,
      secret: process.env.BINANCE_API_SECRET,
    };
  }
  return null;
}

function loadToken() {
  if (process.env.BINANCE_BRIDGE_TOKEN) return process.env.BINANCE_BRIDGE_TOKEN;
  for (const p of [
    "/home/ubuntu/project-hub-app/scripts/.binance-bridge-token",
    "/tmp/binance_bridge_token.txt",
  ]) {
    try {
      const t = readFileSync(p, "utf8").trim();
      if (t) return t;
    } catch {
      // try the next path
    }
  }
  throw new Error(
    "No bridge token: set BINANCE_BRIDGE_TOKEN or write scripts/.binance-bridge-token",
  );
}

async function main() {
  const creds = loadBinanceCreds();
  if (!creds) {
    throw new Error("Binance creds unavailable (BINANCE_API_KEY/SECRET)");
  }
  const token = loadToken();
  const portfolio = await loadBinancePortfolio(creds);

  const usdPerGbp = portfolio.usdPerGbp;
  const args = {
    token,
    spotGbp: portfolio.spotGbp,
    spot: portfolio.spot,
    positions: portfolio.positions,
    totalMarginNetEquityGbp: portfolio.totalMarginNetEquityGbp,
    // Convex rejects null for this optional number, so omit it when FX is missing.
    ...(typeof usdPerGbp === "number" && usdPerGbp > 0 ? { usdPerGbp } : {}),
    updatedAt: Date.now(),
  };
  const body = {
    path: "binance:ingest",
    args,
    format: "json",
  };

  const res = await fetch(`${CONVEX_URL}/api/mutation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const out = await res.json();
  if (!res.ok || out.status === "error") {
    console.error("[binance-bridge] INGEST FAILED:", JSON.stringify(out));
    process.exit(1);
  }
  console.log(
    "[binance-bridge] OK",
    new Date().toISOString(),
    "spotGbp=" + portfolio.spotGbp,
    "marginNetEquityGbp=" + portfolio.totalMarginNetEquityGbp.toFixed(2),
    "positions=" + portfolio.positions.length,
    "spotAssets=" + portfolio.spot.length,
    "unpriced=" + portfolio.unpriced,
    "fx=" + portfolio.fxSource,
    "| convex:",
    JSON.stringify(out.value ?? out),
  );
  console.log("[binance-bridge] futures:", portfolio.futuresFlag);
  for (const p of portfolio.positions) {
    console.log(
      `  ${p.symbol} ${p.side} ${p.market} entry=${p.entry ?? "-"} mark=${p.mark} liq=${p.liqPrice ?? "-"} mLvl=${p.marginLevel ?? "-"} net=£${p.netEquityGbp ?? "unknown"} uPnL=£${p.uPnlGbp ?? "unknown"}`,
    );
  }
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (invokedDirectly()) {
  main().catch((e) => {
    console.error("[binance-bridge] ERROR:", e.message);
    process.exit(1);
  });
}
