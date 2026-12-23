/* eslint-disable @typescript-eslint/no-require-imports -- Node integration fixture is CommonJS. */
// Runs only against a fresh local backend and temporary copy of the required modules.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const { ConvexHttpClient } = require("convex/browser");
const { anyApi } = require("convex/server");

const rootDir = path.resolve(__dirname, "../..");
const backend = process.env.CONVEX_LOCAL_BACKEND || "/opt/youtube-automation/bin/convex-local-backend";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("project writes require authorization on a disposable Convex backend", { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-project-auth-"));
  const name = `hub-test-${crypto.randomBytes(8).toString("hex")}`;
  const secret = crypto.randomBytes(32).toString("hex");
  const rootToken = crypto.randomBytes(32).toString("hex");
  const sessionSecret = crypto.randomBytes(32).toString("hex");
  let server;
  const run = (command, args, env) => {
    const result = spawnSync(command, args, { cwd: dir, env, encoding: "utf8", timeout: 90000 });
    if (result.status !== 0) throw new Error(`Disposable setup failed: ${(result.stderr || result.stdout).slice(-1500)}`);
    return result.stdout.trim();
  };
  try {
    fs.mkdirSync(path.join(dir, "convex"));
    for (const file of ["projects.ts", "vaultAuth.ts", "schema.ts"]) {
      fs.copyFileSync(path.join(rootDir, "convex", file), path.join(dir, "convex", file));
    }
    fs.cpSync(path.join(rootDir, "convex/_generated"), path.join(dir, "convex/_generated"), { recursive: true });
    fs.copyFileSync(path.join(rootDir, "package.json"), path.join(dir, "package.json"));
    fs.symlinkSync(path.join(rootDir, "node_modules"), path.join(dir, "node_modules"));
    const port = await freePort();
    let site = await freePort();
    while (site === port) site = await freePort();
    const url = `http://127.0.0.1:${port}`;
    server = spawn(backend, ["--interface", "127.0.0.1", "--port", String(port), "--site-proxy-port", String(site), "--instance-name", name, "--instance-secret", secret, "--disable-beacon", path.join(dir, "db.sqlite")], { cwd: dir, stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw new Error("Disposable backend exited before becoming ready");
      try { await fetch(`${url}/version`); break; } catch {
        if (i === 99) throw new Error("Disposable backend did not start");
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    const adminKey = run(backend, ["keygen", "admin-key", "--instance-name", name, "--instance-secret", secret], process.env);
    const env = { ...process.env, CONVEX_SELF_HOSTED_URL: url, CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey, CI: "1" };
    delete env.CONVEX_DEPLOYMENT;
    const cli = path.join(rootDir, "node_modules/.bin/convex");
    run(cli, ["dev", "--once", "--typecheck", "disable", "--codegen", "disable"], env);
    run(cli, ["env", "set", "VAULT_ROOT_TOKEN", rootToken], env);
    run(cli, ["env", "set", "PROJECT_HUB_VAULT_SESSION_SECRET", sessionSecret], env);

    const client = new ConvexHttpClient(url);
    const record = { slug: "disposable", name: "Original", status: "wip" };
    await assert.rejects(client.mutation(anyApi.projects.upsert, record), /Vault authentication required/);
    const id = await client.mutation(anyApi.projects.upsert, { ...record, vaultToken: rootToken });
    await assert.rejects(client.mutation(anyApi.projects.upsert, { ...record, name: "Attack" }), /Vault authentication required/);
    assert.equal((await client.query(anyApi.projects.getBySlug, { slug: record.slug })).name, "Original");
    const payload = Buffer.from(JSON.stringify({ expiresAt: Date.now() + 60000 })).toString("base64url");
    const signature = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
    assert.equal(await client.mutation(anyApi.projects.upsert, { ...record, name: "Updated", vaultSession: `${payload}.${signature}` }), id);
    const saved = await client.query(anyApi.projects.getBySlug, { slug: record.slug });
    assert.equal(saved.name, "Updated");
    assert.equal("vaultToken" in saved || "vaultSession" in saved, false);
  } finally {
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((resolve) => server.once("exit", resolve));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
