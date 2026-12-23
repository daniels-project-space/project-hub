import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { sshArguments, forwardedPorts } from "./private-app-tunnel.mjs";

const automationPassword = process.env.HUB_AUTOMATION_PASSWORD;
const workshopPassword = process.env.HUB_WORKSHOP_PASSWORD;
delete process.env.HUB_AUTOMATION_PASSWORD; delete process.env.HUB_WORKSHOP_PASSWORD;
const require = createRequire(import.meta.url);
const { chromium } = require("/home/ubuntu/youtube-studio-ai-workshop/node_modules/playwright");
const { ConvexHttpClient } = require("convex/browser");
const { anyApi } = require("convex/server");
const { PROOF_HOST_PID, PROOF_SSH_PORT, PROOF_USER, PROOF_USER_KEY, PROOF_KNOWN_HOSTS } = process.env;
if (![PROOF_HOST_PID, PROOF_SSH_PORT].every(value => /^\d+$/.test(value ?? ""))) throw new Error("Invalid isolated SSH configuration");
if (spawnSync("ip", ["link", "set", "lo", "up"], { stdio: "ignore" }).status !== 0) throw new Error("Could not enable isolated loopback");
const args = sshArguments("127.0.0.1");
const proxy = `nsenter --net=/proc/${PROOF_HOST_PID}/ns/net nc 127.0.0.1 ${PROOF_SSH_PORT}`;
const ssh = spawn("ssh", ["-i", PROOF_USER_KEY, "-l", PROOF_USER, "-p", PROOF_SSH_PORT, "-o", `UserKnownHostsFile=${PROOF_KNOWN_HOSTS}`, "-o", `ProxyCommand=${proxy}`, ...args], { stdio: ["ignore", "ignore", "pipe"] });
let log = "", browser, stage = "SSH tunnel";
ssh.stderr.on("data", data => { log = (log + data).slice(-32000); });
try {
  for (let i = 0; i < 150; i++) {
    if (ssh.exitCode !== null) throw new Error("Isolated SSH tunnel exited");
    if ([39362, 39320, 39462, 39420].every(port => forwardedPorts(log).has(port)) && log.includes("Entering interactive session")) break;
    if (i === 149) throw new Error("Isolated SSH tunnel did not start");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  stage = "browser startup";
  browser = await chromium.launch({ executablePath: "/opt/google/chrome/chrome", headless: true, args: ["--no-sandbox", "--disable-background-networking"] });
  const context = await browser.newContext();
  const allowedPorts = new Set([39362, 39320, 39462, 39420]);
  const evidence = new Map([[39320, { connected: false, authenticated: false, updated: false }], [39420, { connected: false, authenticated: false, updated: false }]]);
  let blockedWrites = 0;
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url()), port = Number(url.port);
    const read = (request.method() === "GET" || request.method() === "HEAD") && (!url.pathname.startsWith("/api/") || url.pathname === "/api/auth/convex-token");
    const allowed = url.hostname === "127.0.0.1" && allowedPorts.has(port) && (read || (request.method() === "POST" && url.pathname === "/api/auth/local-login" && [39362, 39462].includes(port)));
    if (!allowed) { if (!["GET", "HEAD"].includes(request.method())) blockedWrites++; return route.abort(); }
    return route.continue();
  });
  await context.routeWebSocket(/.*/, ws => {
    const url = new URL(ws.url()), state = evidence.get(Number(url.port));
    if (url.hostname !== "127.0.0.1" || !state) { void ws.close(); return; }
    const server = ws.connectToServer(); state.connected = true;
    ws.onMessage(message => {
      try {
        const data = JSON.parse(message.toString());
        if (["Connect", "Authenticate", "ModifyQuerySet"].includes(data.type)) { if (data.type === "Authenticate" && data.tokenType === "User") state.authenticated = true; server.send(message); }
        else blockedWrites++;
      } catch { blockedWrites++; }
    });
    server.onMessage(message => {
      try { const data = JSON.parse(message.toString()); if (data.type === "Transition" && data.endVersion?.identity >= 1 && data.modifications?.some(item => item.type === "QueryUpdated")) state.updated = true; } catch {}
      ws.send(message);
    });
  });
  const pages = [];
  stage = "authenticated app login";
  for (const [port, password] of [[39362, automationPassword], [39462, workshopPassword]]) {
    const page = await context.newPage(); pages.push(page);
    await page.goto(`http://127.0.0.1:${port}/operator-login`);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(url => url.pathname !== "/operator-login", { timeout: 30000 });
    await page.locator("body").waitFor();
  }
  stage = "authenticated WebSocket query";
  for (let i = 0; i < 150; i++) {
    if ([...evidence.values()].every(item => item.connected && item.authenticated && item.updated)) break;
    if (i === 149) throw new Error(`Browser WebSocket evidence incomplete: ${JSON.stringify(Object.fromEntries(evidence))}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  stage = "session and token isolation";
  const tokenResults = [];
  for (const page of pages) tokenResults.push(await page.evaluate(async () => { const response = await fetch("/api/auth/convex-token"); return { status: response.status, data: await response.json() }; }));
  assert.equal(tokenResults[0].status, 200); assert.equal(tokenResults[1].status, 200);
  const cookies = await context.cookies();
  const autoCookie = cookies.find(item => item.name === "studio_session");
  const workshopCookie = cookies.find(item => item.name === "studio_workshop_session");
  assert.ok(autoCookie && workshopCookie);
  for (const [port, name, value] of [[39362, "studio_session", workshopCookie.value], [39462, "studio_workshop_session", autoCookie.value]]) {
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/convex-token`, { headers: { cookie: `${name}=${value}` }, redirect: "manual" });
    assert.equal(response.status, 401);
  }
  const [autoToken, workshopToken] = tokenResults.map(item => item.data.token);
  const payload = JSON.parse(Buffer.from(autoToken.split(".")[1], "base64url").toString());
  const ownerId = payload.owner_id;
  assert.equal(typeof ownerId, "string");
  for (const [port, own, foreign] of [[39320, autoToken, workshopToken], [39420, workshopToken, autoToken]]) {
    const ownClient = new ConvexHttpClient(`http://127.0.0.1:${port}`); ownClient.setAuth(own);
    await ownClient.query(anyApi.channels.listChannelDirectory, { ownerId });
    const foreignClient = new ConvexHttpClient(`http://127.0.0.1:${port}`); foreignClient.setAuth(foreign);
    await assert.rejects(foreignClient.query(anyApi.channels.listChannelDirectory, { ownerId }), error => error instanceof Error && /auth|token|identity|unauthorized/i.test(error.message));
  }
  console.log(JSON.stringify({ tunnel: "isolated namespace and loopback SSH", authenticatedUis: 2, websocketQueries: 2, crossAppCookiesRejected: 2, crossAppTokensRejected: 2, blockedBrowserWrites: blockedWrites }));
} catch (error) {
  console.error(`Private access verification failed at ${stage}${error instanceof assert.AssertionError ? " (assertion failed)" : ""}.`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (ssh.exitCode === null) { const done = new Promise(resolve => ssh.once("exit", resolve)); ssh.kill("SIGTERM"); await done; }
}
