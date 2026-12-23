#!/usr/bin/env node
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export const PORTS = [39362, 39320, 39462, 39420];

export function sshArguments(alias, ports = PORTS, destination = "127.0.0.1") {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/.test(alias)) throw new Error("Use a hostname or user@hostname without options.");
  if (!/^127(?:\.\d{1,3}){3}$/.test(destination) || ports.length !== 4 || new Set(ports).size !== 4 || ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error("Invalid loopback forwarding configuration.");
  return ["-F", "/dev/null", "-v", "-N", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ForwardAgent=no", "-o", "PermitLocalCommand=no", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", ...ports.flatMap(port => ["-L", `127.0.0.1:${port}:${destination}:${port}`]), alias];
}

export function forwardedPorts(log) {
  return new Set([...log.matchAll(/Local forwarding listening on 127\.0\.0\.1 port (\d+)/g)].map(match => Number(match[1])));
}

export async function checkWeb(port, request = fetch) {
  const origin = `http://127.0.0.1:${port}`;
  const options = { redirect: "manual", signal: AbortSignal.timeout(4000) };
  const login = await request(`${origin}/operator-login`, options);
  const anonymous = await request(`${origin}/api/auth/convex-token`, { ...options, signal: AbortSignal.timeout(4000) });
  return login.status === 200 && anonymous.status === 401;
}

async function main() {
  if (process.argv.length !== 3) throw new Error("Usage: node scripts/private-app-tunnel.mjs USER@VERIFIED_HOSTNAME");
  const args = sshArguments(process.argv[2]);
  const child = spawn("ssh", args, { stdio: ["ignore", "ignore", "pipe"] });
  let log = "", ended = false, ready = false;
  child.stderr.on("data", chunk => { log = (log + chunk.toString()).slice(-32000); });
  const endedPromise = new Promise(resolve => {
    child.once("error", () => { ended = true; resolve(); });
    child.once("exit", () => { ended = true; resolve(); });
  });
  const stop = () => { if (!ended) child.kill("SIGTERM"); };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  try {
    for (let i = 0; i < 150 && !ended; i++) {
      const ports = forwardedPorts(log);
      if (PORTS.every(port => ports.has(port)) && log.includes("Entering interactive session")) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!ready || ended || !(await checkWeb(39362)) || !(await checkWeb(39462)) || ended) throw new Error("Tunnel not qualified: SSH forwarding or anonymous web checks failed. Check host trust and port availability.");
    console.log("Tunnel active on loopback only. Keep this process running.");
    console.log("Automation: http://127.0.0.1:39362/");
    console.log("Studio AI Workshop: http://127.0.0.1:39462/");
    console.log("Sign in separately; authenticated browser and database isolation still require verification. Stop with Ctrl-C.");
    await endedPromise;
    console.error("Tunnel stopped. Do not use the local app links until it is re-established and checked.");
    process.exitCode = 1;
  } finally {
    stop();
    if (!ended) await endedPromise;
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
