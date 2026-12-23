import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";

const automationPassword = process.env.HUB_AUTOMATION_PASSWORD, workshopPassword = process.env.HUB_WORKSHOP_PASSWORD;
delete process.env.HUB_AUTOMATION_PASSWORD; delete process.env.HUB_WORKSHOP_PASSWORD;
if (!automationPassword || !workshopPassword) throw new Error("Both private app passwords must be supplied through the authorized vault.");
const temp = await mkdtemp(path.join(tmpdir(), "hub-private-proof-"));
let daemon;
const run = (cmd, args) => { const result = spawnSync(cmd, args, { stdio: "ignore" }); if (result.status !== 0) throw new Error(`${cmd} failed`); };
try {
  const hostKey = path.join(temp, "host"), userKey = path.join(temp, "user");
  run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", hostKey]);
  run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", userKey]);
  const keys = path.join(temp, "authorized_keys"); await writeFile(keys, await readFile(`${userKey}.pub`), { mode: 0o600 });
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const config = path.join(temp, "sshd_config");
  await writeFile(config, `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${hostKey}\nPidFile ${temp}/sshd.pid\nAuthorizedKeysFile ${keys}\nPermitRootLogin yes\nStrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\nAllowTcpForwarding local\nPermitOpen 127.0.0.1:39362 127.0.0.1:39320 127.0.0.1:39462 127.0.0.1:39420\nGatewayPorts no\nAllowAgentForwarding no\nX11Forwarding no\n`);
  daemon = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", config], { stdio: "ignore" });
  const hostPublic = (await readFile(`${hostKey}.pub`, "utf8")).trim().split(" ").slice(0, 2).join(" ");
  const knownHosts = path.join(temp, "known_hosts"); await writeFile(knownHosts, `[127.0.0.1]:${port} ${hostPublic}\n`);
  await new Promise(resolve => setTimeout(resolve, 300));
  if (daemon.exitCode !== null) throw new Error("Temporary SSH server failed to start");
  const env = { PATH: process.env.PATH, HOME: temp, HUB_AUTOMATION_PASSWORD: automationPassword, HUB_WORKSHOP_PASSWORD: workshopPassword, PROOF_HOST_PID: String(process.pid), PROOF_SSH_PORT: String(port), PROOF_USER: userInfo().username, PROOF_USER_KEY: userKey, PROOF_KNOWN_HOSTS: knownHosts };
  const child = spawn("unshare", ["--net", process.execPath, path.join(process.cwd(), "scripts/verify-private-app-namespace-inside.mjs")], { env, stdio: ["ignore", "inherit", "inherit"] });
  const status = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => resolve(code)); });
  if (status !== 0) process.exitCode = 1;
} finally {
  if (daemon && daemon.exitCode === null) { const done = new Promise(resolve => daemon.once("exit", resolve)); daemon.kill("SIGTERM"); await done; }
  await rm(temp, { recursive: true, force: true });
}
