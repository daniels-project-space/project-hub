import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { PORTS, checkWeb, forwardedPorts, sshArguments } from "../private-app-tunnel.mjs";

test("SSH is pinned to loopback, strict trust, fixed distinct ports and an option-safe alias", () => {
  const args = sshArguments("operator@vps-alias");
  for (const setting of ["BatchMode=yes", "StrictHostKeyChecking=yes", "ExitOnForwardFailure=yes", "ForwardAgent=no", "PermitLocalCommand=no", "/dev/null"]) assert.ok(args.includes(setting));
  for (const port of PORTS) assert.ok(args.includes(`127.0.0.1:${port}:127.0.0.1:${port}`));
  for (const alias of ["-oProxyCommand=evil", "a b", "", "a;cmd"]) assert.throws(() => sshArguments(alias));
  const log = PORTS.map(port => `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`).join("\n");
  assert.deepEqual([...forwardedPorts(log)], PORTS);
  assert.equal(forwardedPorts("Local forwarding listening on 0.0.0.0 port 39362").size, 0);
});

test("anonymous loopback checks require both the login and token denial, with redirects forbidden", async () => {
  let tokenStatus = 401;
  const server = createServer((request, response) => {
    if (request.url === "/operator-login") { response.writeHead(200).end("login"); return; }
    if (request.url === "/api/auth/convex-token") { response.writeHead(tokenStatus).end(); return; }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = server.address().port;
    assert.equal(await checkWeb(port), true);
    tokenStatus = 302; assert.equal(await checkWeb(port), false);
    tokenStatus = 200; assert.equal(await checkWeb(port), false);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
