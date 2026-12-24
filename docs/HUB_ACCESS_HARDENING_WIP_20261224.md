# Project Hub access hardening — unfinished

This branch is not releaseable. The live Convex deployment has public notes,
events, expenses, wealth, settings, widgets and travel functions without owner
checks. The backend experiment adds vault authorization to all five notes entry
paths, all nine widget entry paths, all five event paths, all six expense
paths including aliases and the migration, and both settings paths, with isolated unit and
disposable-backend tests. It does not yet protect the other data paths.

Project reads/writes, alert and idea reads, and hunt CRUD are also guarded in
this WIP. Creating or changing a hunt and running it now require a separate
explicit `project-hub-hunt-actions` write capability as well as data access;
the scheduled runner remains internal. Actual owner spend approval, existing
worker migrations and scheduled-job revocation behavior remain to be reviewed.

The existing notes, calendar and expenses widgets, dashboard, settings and site search subscribe directly to Convex without
credentials. They are intentionally not switched to a polling-only facade or
given the HttpOnly vault session: doing either without a reviewed replacement
would change live-update behavior or expose a general vault credential. The
current TypeScript check therefore fails at direct-query callers, and direct
mutations would also fail at runtime until migrated. The legacy CRUD
tests use the owner session and pass; separate tests exercise anonymous denial. An authenticated
real-time contract and its expiry, logout, reconnect, scoped worker, cost and
cross-tab behavior still need to be designed, implemented and tested end to end.

The live backend's project-update authorization candidate is also blocked by a
reproduced stale-finalization deployment race. Do not deploy this branch,
replace the live backend, pause the service, or remove the recovered source
snapshot on the basis of these partial tests.

The experimental guard requires an explicit `project-hub-data` service
capability (and write permission for mutations); a generic `project-hub` or
wildcard-only vault client is denied. Root administration and owner sessions
remain separate. Existing client grants have not been independently reviewed
and legitimate workers have not been migrated. Review whether finer domain
scopes are needed and provision only authorized clients before release.
The existing to-do guard now uses this same capability in the WIP; the current
owner-only server route continues to use its owner session. Generic vault clients
that previously used the old to-do scope need explicit migration.
The Jarvis context snapshot separately requires an explicit `jarvis-context`
scope in the WIP; wildcard-only vault clients no longer inherit that read.
Review and migrate actual callers before release.

The wealth prototype protects all eight public financial-data reads, twelve
manual/import mutation paths, and all six public refresh/poll/FX actions
and routes scheduled operations through internal actions without forwarding an
owner credential. Network-isolated tests cover anonymous denial, explicit
worker and owner access, and scheduled paths using stubbed external requests;
the disposable backend also checks the public action, read and mutation boundaries.
Internal refresh cleanup uses a shared internal-only mutation; synthetic provider
responses verify stale-asset cleanup. The separately token-authenticated bridge
ingest remains on its existing contract. No live provider or account is involved.

The fourteen travel provider actions and the separate Hub travel-deals rendering
action now check the owner session or an
explicit `project-hub-travel-actions` write capability before reading provider
keys or doing work. A generic vault scope, wildcard-only scope, and Hub-data
scope alone do not authorize provider actions. The nested stay-offer lookup
forwards its caller's credential internally; fixture tests verify the session
does not reach the provider request. The 33 trip/extra functions and cached-stay
query also check Hub-data access; credential fields are stripped before storing
records. The planner, place enrichment and booking parser check both action and
data capabilities before paid-capable work. Scheduled enrichment uses internal
handlers without persisting an owner session. Existing workers and browser
clients have not been migrated; scheduled-job revocation behavior needs review.
The rendering-service identity is unverified; no render service or worker was
invoked or modified by this work.

The planner no longer automatically repeats a request within the same invocation
after an ambiguous response; the synthetic lost-response regression now passes.
This reduces automatic recovery and is only an interim WIP safeguard. Receipt
reconciliation and manual retry behavior remain unresolved; do not release or
assume the first request was not accepted. The
test uses mocked fetch and must run network-isolated. No actual provider call occurred.

The live hunt and wealth request helpers log full URLs and caught errors on
failure. Hunt search places its SerpAPI key in the URL; stock quote requests
place a configured Finnhub key in the URL. Consequently either key could enter
logs on failure. Configuration and actual log exposure have not been verified;
no provider logs or real key values were inspected. The WIP replaces those logs
with a status-only message or a generic failure message. Synthetic, network-
isolated tests reproduce both HTTP failure and thrown-fetch leakage on the old
code and verify redaction after the change. Coordinate any credential rotation
with all consumers; this change has not been deployed.

The existing-trip planner prototype now records a snapshot of the trip, days
and items before the call, saves the generated plan, and compares the snapshot
and replaces the itinerary within one mutation. Conflicts preserve both the
owner edit and generated draft. A synthetic regression, authorization-expiry
case and ten concurrent races on a disposable Convex backend pass. Replaying an
applied draft does not overwrite later edits. No real provider was called.

New-trip generation now saves the plan before applying it, then creates the trip
and its itinerary in one transaction. Duplicate applies resolve to one trip,
and authorization expiry retains the plan for an authenticated recovery path.
A disposable Convex backend passed ten duplicate-apply races.

The WIP now requires a client operation ID, atomically claims it with a
fingerprint of the request and planner configuration, and rejects reuse for a
different request. Repeating the same pending operation does not send another
provider request; an applied operation returns its original trip. The browser
prototype retains the ID in session storage until success, and a guarded indexed
lookup exposes operation state for future recovery. Isolated tests cover lost
responses, concurrent calls, altered inputs and replay. A disposable backend
with no external networking also verified a single pending operation for two
simultaneous attempts. No real provider was reached.

This remains incomplete and must not be deployed: session storage does not
survive all browser or device changes and the recovery interface is not built;
a new operation ID can still represent a duplicate request. A pending attempt
may be unsent, rejected, accepted or billed, and a response lost before the result
is stored remains uncertain; there is no UI for reviewing or applying a
conflict; and draft retention, privacy, document
size limits, and bounded lifecycle cleanup need design. The existing browser
callers have not been migrated to the chosen authentication transport. A saved
draft does not prove a provider receipt or eliminate repeat billing.

Applying a saved plan now schedules normal enrichment in the same mutation as
the itinerary write, including recovery. Replay and conflicts do not schedule
another task. The shared boundary requires both Hub-data write and travel-action
capabilities before scheduling. Synthetic tests cover new/existing paths,
replay, denied scopes and credentials omitted from scheduled arguments. The
disposable backend tests check actual scheduled records and scope enforcement.
The scheduler still does not recheck a worker's authorization after enqueue;
revocation and cancellation semantics require review before release.

Place-enrichment WIP now compares the current trip destination and item identity
(title, kind, address, trip) inside the write mutation, and only fills image/link
fields that remain empty. Synthetic regressions reproduced overwritten owner
links and stale place lookups on both public and internal entry paths; the new
checks preserve those edits. A separate disposable backend confirmed the shared
mutation against synthetic records. No real provider was called.

This path remains unreleased: if a photo was stored in Convex before the write
is rejected or another image wins the race, the newly stored photo may be left
unused. Safe idempotent ownership and cleanup of staged files, including a
crash between storing and recording ownership, is not implemented. Do not
blindly delete a file after an uncertain mutation result: a successful earlier
write or another reference could still use it. File-URL access and retention
also need review under the Hub's private-data model.

Separate SDK/photo qualification WIP: this checkout pins Convex 1.48.0 and
convex-test 0.0.67 because the original locked SDK 1.37.0 does not expose
`storage.store` in mutations. Photos up to 8 MiB use transactional storage in
the guarded place-enrichment mutation, so a concurrent owner image does not
leave a new file behind. Original bytes and MIME type are retained. The 8 MiB
threshold leaves argument-encoding headroom under Convex's documented 16 MiB
function-argument and mutation-file limits; it is not an image-quality setting.
Larger photos retain the previous action-storage behavior and can still be left
unused after a race or crash. Do not treat this partial solution as release-ready
or assume a bound on provider photo size. The SDK upgrade, frontend auth migration,
provider compatibility, promotion safety, file access and lifetime, and the
large-file cleanup path need qualification before deployment.

A network-isolated synthetic fixture with the newer SDK and disposable local
Convex backend stored and read back 8 MiB with a matching SHA-256, and rolled
back both a file and row on a synthetic failed mutation. App-level synthetic
tests checked exact bytes at 8 MiB and 8 MiB + 1 and preserved concurrent owner
edits; no real provider or production data was involved. These tests do not
prove the live provider's runtime or compatibility with all deployments.
