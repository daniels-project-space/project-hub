# Private local application access

> **Status update, 23 December 2026:** The Hub VPS frontend currently serves the two access-information pages described below. That does not establish an active tunnel, authenticated app access, browser WebSocket connectivity, or cross-app isolation. References below to the pages being undeployed describe the earlier audit and are superseded by this observation.

This is an integration plan, not a deployed Hub feature. The existing Hub
catalog links YouTube Studio AI to its hosted app; that link is not the VPS
Automation app or the separate VPS Workshop app. Do not relabel it as either.

## Current identities

| App | Web service | VPS loopback web | VPS loopback database |
| --- | --- | --- | --- |
| YouTube Automation | `youtube-automation-web.service` | `127.0.0.1:39362` | `127.0.0.1:39320` |
| YouTube Studio Workshop | `youtube-studio-workshop-web.service` | `127.0.0.1:39462` | `127.0.0.1:39420` |

Run `python3 scripts/check-private-local-apps.py` on the VPS with permission
to inspect the two service processes. It checks that each named service owns
its expected loopback listener, its login page returns 200, and its anonymous
token endpoint returns 401. It does not authenticate, inspect data, establish
app/backend ownership, or prove that a browser can use either application.
It does not start or change services.

## Candidate private connection

On an authorized operator's own computer, an existing authenticated SSH
connection could forward the four ports with loopback-only local binds. Use a
verified SSH host alias and do not enable gateway ports or public tunnels:

```sh
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:39362:127.0.0.1:39362 \
  -L 127.0.0.1:39320:127.0.0.1:39320 \
  -L 127.0.0.1:39462:127.0.0.1:39462 \
  -L 127.0.0.1:39420:127.0.0.1:39420 \
  VERIFIED_SSH_ALIAS
```

This is a proposed access mechanism, not an end-to-end verified connection.
An existing local listener on any selected port must cause the tunnel to fail;
do not silently select a different database port because browser bundles may
contain the original address. Local loopback ports are reachable by other
processes on the operator's computer. Keep the existing app authentication,
database authorization and host protections in place.

## Gates before Hub links

1. Confirm SSH host identity and that all four local ports are free; establish
   only an operator-authorized loopback tunnel.
2. Verify both actual deployed builds, session-cookie names and cookie flags.
   Browser cookies are shared across ports on a hostname, so separate ports
   alone do not establish session isolation. Do not assume source and deployed
   builds match.
3. With the owner's authorization, use separate real owner sessions to verify
   each login, exact identity, local database WebSocket, authorized read and
   rejection of anonymous and cross-app credentials. Verify browser origin,
   CORS, CSP and WebSocket behavior through the tunnel. Do not use generation,
   schedules, publishing or mutations as a connectivity check.
4. Confirm a tunnel outage cannot silently fall back to another app, hosted
   backend or previously occupied port. Document the approved reconnect and
   logout behavior.
5. Before treating the links as qualified, review all of the above. The
   source currently offers explicitly acknowledged local links, not verified
   access: a hosted Hub's `127.0.0.1` refers to the viewer's computer and
   cannot establish or authenticate a tunnel. Preserve the hosted app entry.

No live Hub entry, SSH configuration, listener, service, or credentials are
changed by this document or the readiness checker.

## Local Hub source

The Hub source includes two work-in-progress carousel entries leading to
separate access pages. A local launch link is shown only after an explicit
per-page confirmation; it is not evidence that the tunnel is running. Never
enter credentials on an unexpected page. These source changes do not update
the live Hub or create a tunnel. The hosted YouTube Studio AI entry remains
separate.

On the operator's device, after verifying its SSH host key and configuring
noninteractive SSH authentication, run:

```sh
node scripts/private-app-tunnel.mjs USER@VERIFIED_HOSTNAME
```

The helper uses only loopback binds, strict host-key checking and fixed ports,
and requires all SSH forwards and anonymous web checks before showing URLs.
It ignores SSH configuration files, so use a resolvable hostname, port 22 and
an existing default key or agent rather than a config-only alias.
Keep it running while using the links. Port conflicts fail; there is no port
fallback. Its checks do not prove authenticated access, browser WebSockets,
cross-app credential isolation, or that another process cannot take a port
after the tunnel exits. Complete the access gates above before treating either
application as ready. Local processes and browser extensions remain within the
operator device's trust boundary.

## Isolated VPS-Side Verification

On 18 November 2026, the two installed applications were checked from a
separate network namespace through a temporary loopback-only SSH server. Both
authorized browser sessions reached the app and completed an authenticated
Convex WebSocket query. Swapped application session cookies and swapped
backend tokens were rejected. Browser mutation/action messages and HTTP writes
other than sign-in were blocked; none were attempted. No records were changed.

To repeat this authorized read-only test on the VPS:

```sh
ai-vault youtube-automation LOCAL_WEB_PASSWORD=HUB_AUTOMATION_PASSWORD youtube-studio-ai/LOCAL_WEB_PASSWORD=HUB_WORKSHOP_PASSWORD -- node scripts/verify-private-app-namespace.mjs
```

The test requires permission to create a network namespace and a temporary
loopback SSH server, the two vault keys, and the existing local Chromium and
Playwright installation. It authenticates to the actual installed services
and reads application data without printing credentials or records. The
temporary SSH server and keys are removed when the test exits. This verifies
the VPS-side topology at the time of the test, not an operator's remote
machine, host-key setup, local port ownership, browser extensions, or future
service configuration.

## Partial backend release constraint — 23 December 2026

The experimental `projects-partial-release.test.cjs` was run only on a disposable loopback Convex backend. A stale prepared release was accepted after a competing release, replacing the competing version despite an earlier hash check. Do not use the experimental partial-release procedure against production: a pre-promotion check alone cannot close this race. A provider-supported conditional promotion or a verified single-writer deployment authority is required, together with a passing concurrency regression and production-state review.
