import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import test from "node:test";
import { checkWeb, forwardedPorts, sshArguments } from "../private-app-tunnel.mjs";

test("real private SSH forwarding and browser login pages with synthetic services", { timeout: 45000 }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "hub-ssh-test-"));
  const servers = [];
  let daemon, tunnel;
  const run = (command, args) => {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 10000 });
    if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);
    return result.stdout;
  };
  const stop = async child => {
    if (child && child.exitCode === null) { const done = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGTERM"); await done; }
  };
  try {
    const hostKey = path.join(temp, "host"), userKey = path.join(temp, "user");
    run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", hostKey]);
    run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", userKey]);
    const keys = path.join(temp, "authorized_keys");
    await writeFile(keys, await readFile(`${userKey}.pub`), { mode: 0o600 });
    const available = createServer();
    await new Promise(resolve => available.listen(0, "127.0.0.1", resolve));
    const sshPort = available.address().port;
    await new Promise(resolve => available.close(resolve));
    const config = path.join(temp, "sshd_config");
    await writeFile(config, `Port ${sshPort}\nListenAddress 127.0.0.1\nHostKey ${hostKey}\nPidFile ${temp}/sshd.pid\nAuthorizedKeysFile ${keys}\nPermitRootLogin yes\nStrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\nAllowTcpForwarding yes\nAllowAgentForwarding no\nX11Forwarding no\n`);
    daemon = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", config], { stdio: "ignore" });
    const hostPublic = (await readFile(`${hostKey}.pub`, "utf8")).trim().split(" ").slice(0, 2).join(" ");
    const knownHosts = path.join(temp, "known_hosts");
    await writeFile(knownHosts, `[127.0.0.1]:${sshPort} ${hostPublic}\n`);
    const ports = [];
    for (let i = 0; i < 4; i++) {
      const server = i % 2 === 0 ? createHttpServer((request, response) => {
        if (request.url === "/operator-login") response.writeHead(200, { "Content-Type": "text/html" }).end(`<h1>Synthetic ${i === 0 ? "automation" : "workshop"} login</h1>`);
        else if (request.url === "/api/auth/convex-token") response.writeHead(401).end();
        else response.writeHead(404).end();
      }) : createServer(socket => socket.end());
      await new Promise(resolve => server.listen(0, "127.0.0.2", resolve));
      servers.push(server); ports.push(server.address().port);
    }
    const args = sshArguments("127.0.0.1", ports, "127.0.0.2");
    tunnel = spawn("ssh", ["-F", "/dev/null", "-p", String(sshPort), "-i", userKey, "-l", userInfo().username, "-o", `UserKnownHostsFile=${knownHosts}`, ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let log = "";
    tunnel.stderr.on("data", data => { log += data; });
    for (let i = 0; i < 100; i++) {
      if (daemon.exitCode !== null || tunnel.exitCode !== null) throw new Error("Disposable SSH server or tunnel exited");
      if (ports.every(port => forwardedPorts(log).has(port)) && log.includes("Entering interactive session")) break;
      if (i === 99) throw new Error(`Disposable SSH forwarding did not become ready: ${log.split("\n").filter(line => /forward|Entering interactive/.test(line)).join("\n")}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(await checkWeb(ports[0]), true); assert.equal(await checkWeb(ports[2]), true);
    const conflicting = spawn("ssh", ["-F", "/dev/null", "-p", String(sshPort), "-i", userKey, "-l", userInfo().username, "-o", `UserKnownHostsFile=${knownHosts}`, ...args], { stdio: "ignore" });
    const conflictExit = await new Promise(resolve => conflicting.once("exit", resolve));
    assert.notEqual(conflictExit, 0);
    for (const [port, label] of [[ports[0], "automation"], [ports[2], "workshop"]]) {
      const html = await new Promise((resolve, reject) => {
        const chrome = spawn("/opt/google/chrome/chrome", ["--headless", "--no-sandbox", "--disable-gpu", "--disable-background-networking", `--user-data-dir=${temp}/chrome-${label}`, "--dump-dom", `http://127.0.0.1:${port}/operator-login`], { stdio: ["ignore", "pipe", "ignore"] });
        let output = ""; chrome.stdout.on("data", chunk => { output += chunk; });
        chrome.once("error", reject); chrome.once("exit", code => code === 0 ? resolve(output) : reject(new Error("Synthetic browser failed")));
      });
      assert.match(html, new RegExp(`Synthetic ${label} login`));
    }
  } finally {
    await stop(tunnel); await stop(daemon);
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
