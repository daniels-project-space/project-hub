# Project Hub access hardening — unfinished

This branch is not releaseable. The live Convex deployment has public notes,
events, expenses, wealth, settings, widgets and travel functions without owner
checks. The backend experiment adds vault authorization to all five notes entry
paths, all nine widget entry paths, all five event paths, all six expense
paths including aliases and the migration, and both settings paths, with isolated unit and
disposable-backend tests. It does not yet protect the other data paths.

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

`convex/wealthActions.access.test.ts` contains two intentionally failing
regressions for anonymous `refreshCrypto` and `refreshAll`: both currently
return rather than reject, and the aggregate path attempts mocked external
fetches. Run only in a network-isolated environment; its fetch is also stubbed.
No live provider or account is involved. Fix all public and scheduled entry
paths together before treating these tests or this branch as release-ready.
