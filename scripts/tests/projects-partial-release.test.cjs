/* eslint-disable @typescript-eslint/no-require-imports -- Node integration fixture is CommonJS. */
// Experimental release-protocol proof: strictly disposable and loopback-only.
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
const lexer = require("es-module-lexer");

const root = path.resolve(__dirname, "../..");
const backend = process.env.CONVEX_LOCAL_BACKEND || "/opt/youtube-automation/bin/convex-local-backend";
const moduleDir = process.env.CONVEX_QUALIFICATION_MODULES || path.join(root, "node_modules");
const convexVersion = require(path.join(moduleDir, "convex/package.json")).version;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("partial release preserves unrelated modules and schema and can roll back", { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-partial-proof-"));
  const name = `hub-proof-${crypto.randomBytes(8).toString("hex")}`;
  const secret = crypto.randomBytes(32).toString("hex");
  const token = crypto.randomBytes(32).toString("hex");
  let server;
  const run = (cmd, args, env = process.env) => {
    const p = spawnSync(cmd, args, { cwd: dir, env, encoding: "utf8", timeout: 90000 });
    if (p.status !== 0) throw new Error(`Setup failed: ${(p.stderr || p.stdout).slice(-1200)}`);
    return p.stdout.trim();
  };
  try {
    fs.mkdirSync(path.join(dir, "convex"));
    for (const f of ["schema.ts", "vaultAuth.ts", "notes.ts"]) fs.copyFileSync(path.join(root, "convex", f), path.join(dir, "convex", f));
    fs.cpSync(path.join(root, "convex/_generated"), path.join(dir, "convex/_generated"), { recursive: true });
    fs.copyFileSync(path.join(root, "package.json"), path.join(dir, "package.json"));
    fs.symlinkSync(moduleDir, path.join(dir, "node_modules"));
    const oldSource = fs.readFileSync(path.join(__dirname, "fixtures/projects-before-owner-auth.ts.txt"), "utf8");
    fs.writeFileSync(path.join(dir, "convex/projects.ts"), oldSource);
    const port = await freePort();
    let site = await freePort();
    while (site === port) site = await freePort();
    const url = `http://127.0.0.1:${port}`;
    server = spawn(backend, ["--interface", "127.0.0.1", "--port", String(port), "--site-proxy-port", String(site), "--instance-name", name, "--instance-secret", secret, "--disable-beacon", path.join(dir, "db.sqlite")], { cwd: dir, stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw new Error("Backend exited");
      try { await fetch(`${url}/version`); break; } catch {
        if (i === 99) throw new Error("Backend did not start");
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    const adminKey = run(backend, ["keygen", "admin-key", "--instance-name", name, "--instance-secret", secret]);
    const env = { ...process.env, CONVEX_SELF_HOSTED_URL: url, CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey, CI: "1" };
    delete env.CONVEX_DEPLOYMENT;
    const cli = path.join(moduleDir, "convex/bin/main.js");
    const request = (file) => {
      run(cli, ["deploy", "--dry-run", "--typecheck", "disable", "--codegen", "disable", "--write-push-request", path.join(dir, file)], env);
      return JSON.parse(fs.readFileSync(path.join(dir, `${file}.json`), "utf8"));
    };
    const baselineRequest = request("baseline");
    run(cli, ["dev", "--once", "--typecheck", "disable", "--codegen", "disable"], env);
    run(cli, ["env", "set", "VAULT_ROOT_TOKEN", token], env);
    const client = new ConvexHttpClient(url);
    const project = { slug: "synthetic", name: "Original", status: "wip" };
    await client.mutation(anyApi.projects.upsert, project);
    await client.mutation(anyApi.notes.add, { text: "Preserved note" });

    const post = async (endpoint, body) => {
      const res = await fetch(url + endpoint, { method: "POST", headers: { Authorization: `Convex ${adminKey}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`${endpoint} failed: ${res.status} ${(await res.text()).slice(0, 500)}`);
      return res.json();
    };
    const hashes = async () => (await post("/api/get_config_hashes", { version: convexVersion, adminKey })).moduleHashes;
    let before = await hashes();
    fs.copyFileSync(path.join(root, "convex/projects.ts"), path.join(dir, "convex/projects.ts"));
    const candidate = request("candidate");
    assert.deepEqual(candidate.appDefinition.schema, baselineRequest.appDefinition.schema);
    assert.deepEqual(candidate.appDefinition.definition, baselineRequest.appDefinition.definition);
    assert.deepEqual(candidate.nodeDependencies, baselineRequest.nodeDependencies);
    await lexer.init;
    const prepare = (template, current, baselinePaths) => {
      const modules = new Map(template.appDefinition.changedModules.map((m) => [m.path, m]));
      const present = new Map(current.map((m) => [m.path, m]));
      const needed = new Set();
      const visit = (file) => {
        if (needed.has(file)) return;
        const sourceModule = modules.get(file);
        if (!sourceModule) { assert.ok(present.has(file), `Missing module ${file}`); return; }
        needed.add(file);
        for (const entry of lexer.parse(sourceModule.source)[0]) {
          if (!entry.n || !entry.n.startsWith(".")) continue;
          const dep = path.posix.normalize(path.posix.join(path.posix.dirname(file), entry.n));
          visit(dep);
        }
      };
      visit("projects.js");
      assert.ok(needed.has("projects.js"));
      for (const file of needed) {
        if (file === "projects.js" || !present.has(file)) continue;
        const sourceModule = modules.get(file);
        const hash = crypto.createHash("sha256").update(sourceModule.source).update(sourceModule.sourceMap || "").digest("hex");
        assert.equal(hash, present.get(file).hash, `Dependency would replace existing ${file}`);
        needed.delete(file);
      }
      const keep = current.filter((m) => m.path !== "projects.js" && (!baselinePaths || baselinePaths.has(m.path)) && !["schema.js", "convex.config.js"].includes(m.path));
      const out = structuredClone(template);
      out.dryRun = false;
      out.appDefinition.changedModules = [...needed].map((p) => modules.get(p));
      out.appDefinition.unchangedModuleHashes = keep.map((m) => ({ path: m.path, environment: m.environment, sha256: m.hash }));
      return out;
    };
    const push = async (req) => {
      const start = await post("/api/deploy2/start_push", req);
      const status = await post("/api/deploy2/wait_for_schema", { adminKey, schemaChange: start.schemaChange, timeoutMs: 10000, dryRun: false });
      assert.equal(status.type, "complete");
      return post("/api/deploy2/finish_push", { adminKey, startPush: start, dryRun: false, message: "disposable proof" });
    };
    if (process.env.HUB_ROLLBACK_ARTIFACT) {
      const artifact = JSON.parse(fs.readFileSync(process.env.HUB_ROLLBACK_ARTIFACT, "utf8"));
      const original = structuredClone(baselineRequest);
      original.appDefinition.changedModules = artifact.source.modules.filter(module => !["schema.js", "convex.config.js"].includes(module.path));
      original.appDefinition.schema = artifact.source.modules.find(module => module.path === "schema.js");
      original.appDefinition.definition = artifact.source.modules.find(module => module.path === "convex.config.js");
      const originalProject = artifact.hashes.moduleHashes.find(module => module.path === "projects.js");
      assert.ok(originalProject && original.appDefinition.schema && original.appDefinition.definition);
      await push(prepare(original, before));
      before = await hashes();
      assert.equal(before.find(module => module.path === "projects.js")?.hash, originalProject.hash);
      for (const name of ["schema.js", "convex.config.js"]) assert.equal(before.find(module => module.path === name)?.hash, artifact.hashes.moduleHashes.find(module => module.path === name)?.hash);
      baselineRequest.appDefinition.changedModules = original.appDefinition.changedModules;
      baselineRequest.appDefinition.schema = original.appDefinition.schema;
      baselineRequest.appDefinition.definition = original.appDefinition.definition;
      candidate.appDefinition.schema = original.appDefinition.schema;
      candidate.appDefinition.definition = original.appDefinition.definition;
      t.diagnostic("Recovered live project bundle installed on disposable backend");
    }
    await push(prepare(candidate, before));
    const after = await hashes();
    const asMap = (xs) => new Map(xs.map((x) => [x.path, x.hash]));
    const afterMap = asMap(after);
    for (const m of before) if (m.path !== "projects.js") assert.equal(afterMap.get(m.path), m.hash, m.path);
    assert.notEqual(afterMap.get("projects.js"), asMap(before).get("projects.js"));
    await assert.rejects(client.mutation(anyApi.projects.upsert, { ...project, name: "Denied" }), /Vault authentication required/);
    await client.mutation(anyApi.projects.upsert, { ...project, name: "Authorized", vaultToken: token });
    assert.equal((await client.query(anyApi.notes.list, {}))[0].text, "Preserved note");
    assert.equal((await client.query(anyApi.projects.getBySlug, { slug: project.slug })).name, "Authorized");
    const hashOnlyRollback = structuredClone(baselineRequest);
    hashOnlyRollback.dryRun = false;
    hashOnlyRollback.appDefinition.changedModules = [];
    hashOnlyRollback.appDefinition.unchangedModuleHashes = before.filter((m) => !["schema.js", "convex.config.js"].includes(m.path)).map((m) => ({ path: m.path, environment: m.environment, sha256: m.hash }));
    let hashOnlyWorked = true;
    try { await push(hashOnlyRollback); } catch { hashOnlyWorked = false; }
    t.diagnostic(`Rollback with prior hashes alone: ${hashOnlyWorked ? "accepted" : "rejected"}`);
    if (!hashOnlyWorked) await push(prepare(baselineRequest, after, new Set(before.map((m) => m.path))));
    const rolledBack = asMap(await hashes());
    assert.deepEqual([...rolledBack].sort(), [...asMap(before)].sort());
    // The rollback restores the legacy upsert contract, which does not accept vaultToken.
    await client.mutation(anyApi.projects.upsert, { ...project, name: "Rollback verified" });
    assert.equal((await client.query(anyApi.notes.list, {}))[0].text, "Preserved note");
    assert.equal((await client.query(anyApi.projects.getBySlug, { slug: project.slug })).name, "Rollback verified");
    const raceBase = await hashes();
    const first = prepare(candidate, raceBase);
    const started = await post("/api/deploy2/start_push", first);
    const status = await post("/api/deploy2/wait_for_schema", { adminKey, schemaChange: started.schemaChange, timeoutMs: 10000, dryRun: false });
    assert.equal(status.type, "complete");
    assert.deepEqual([...asMap(await hashes())].sort(), [...asMap(raceBase)].sort());
    t.diagnostic("Pre-promotion hash check passed before the competing deployment");
    const competing = structuredClone(first);
    competing.appDefinition.changedModules.find(module => module.path === "projects.js").source += "\n// disposable concurrent revision\n";
    await push(competing);
    const currentAfterCompeting = asMap(await hashes());
    let staleFinishError = null;
    try { await post("/api/deploy2/finish_push", { adminKey, startPush: started, dryRun: false, message: "disposable concurrency proof" }); }
    catch (error) { staleFinishError = error; }
    const currentAfterStaleAttempt = asMap(await hashes());
    const staleReleaseProblems = [];
    if (!staleFinishError) staleReleaseProblems.push("stale prepared release was accepted");
    if (JSON.stringify([...currentAfterStaleAttempt].sort()) !== JSON.stringify([...currentAfterCompeting].sort())) {
      staleReleaseProblems.push("current release changed after stale finalization attempt");
    }
    t.diagnostic(`Stale prepared release after competing deployment: ${staleFinishError ? "rejected" : "accepted"}`);
    assert.deepEqual(staleReleaseProblems, [], "stale finalization must be rejected without changing the competing current release");
  } finally {
    if (server && server.exitCode === null) { server.kill("SIGTERM"); await new Promise((resolve) => server.once("exit", resolve)); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
