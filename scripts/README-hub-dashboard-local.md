# Local Hub dashboard browser regression

This optional test starts disposable local Convex, Next and Chrome processes with synthetic sessions and records. It exercises the real settings provider, settings panel, dashboard grid, notes widget and Hub transport in two browser tabs. The test substitutes a two-widget registry and omits unrelated dashboard providers; it is not a full-application or production test.

Run inside a network namespace with only loopback enabled. Provide an absolute `HUB_TEST_FONT_FIXTURE` path for Next's offline Google-font fixture. `HUB_LOCAL_CONVEX_BACKEND` and `HUB_TEST_CHROME` may be set to local executable paths; the defaults are `/opt/youtube-automation/bin/convex-local-backend` and `/usr/bin/google-chrome`.

```sh
unshare -n bash -c 'ip link set lo up; env -i PATH="$PATH" HOME="$HOME" HUB_TEST_FONT_FIXTURE=/absolute/path/to/font-fixture.cjs npm run test:hub-dashboard-local'
```

The test checks anonymous access, an HTTP-only synthetic session, live two-tab updates, uncertain setting and widget writes, compact and expanded note drafts, session changes, and reconciliation retry behavior. Its optional `HUB_PROBE_BREAK_RECONCILE=1` fault injection deliberately removes a guard in the temporary copy and should make the test fail. It does not prove provider billing, hosted streaming limits, durable logout revocation, every dashboard widget, or a full production deployment.

Run the same way with `npm run test:hub-calendar-expenses-local` to exercise the real calendar and expenses widgets in two tabs, including locked/loading states, create/edit/delete, uncertain responses and fixture records that commit before their responses are replaced. It also checks 40 simultaneous update/update and update/delete races on the disposable backend, and verifies that both widgets retain a stale draft when a separate authenticated client commits a newer value. This second fixture omits unrelated dashboard providers and is not a full-application test.

The same fixture seeds a synthetic daily-idea record directly into the disposable backend, then checks both idea widgets are locked when anonymous, display the record in two signed-in tabs, and clear it on sign-out. It does not invoke the daily generator or any external provider.

With scheduled jobs disabled, it races two hunt resumptions and an add against a resumption, five times each, against the ten-active-hunt limit. It does not run hunts or call external providers.

It also races manual and scheduled internal hunt claims ten times, rejects a stale completion token, and verifies that a completed run is not immediately due again. These tests use disposable records and never start a provider request.

It races five recoveries of a synthetic blocked claim, verifying that only one recovery succeeds and the hunt is left paused. Running or uncertain claims are covered by isolated backend tests and are not cleared by this recovery path.

It also races five identical synthetic manual request identities, confirms one claim and one in-progress replay, then verifies a completed result can be recovered without a provider call and cannot be reused for another hunt or without authorization.

It also seeds fictional music-income figures into that backend and checks anonymous denial, display in both authenticated tabs, and removal on sign-out. It does not poll music-house or any external provider.

For search and the command center, the fixture uses actual components and protected query routes with a synthetic project and to-do. It exercises the real to-do provider and widget in two tabs, including sign-out, sign-in and another sign-out; the logout checks have a three-second bound, shorter than the provider's 30-second polling interval. Settings, weather and the settings panel are replaced with fixtures. The focused component test separately checks search when a synthetic to-do provider retains data.
