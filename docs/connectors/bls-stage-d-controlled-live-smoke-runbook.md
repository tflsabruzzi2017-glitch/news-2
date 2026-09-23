# BLS Stage D Controlled Live Smoke Runbook

## 1. D0 decision

This document is the Stage D0 preflight for a later, separately authorized BLS Stage D1 controlled live smoke. No live request was made during D0.

**D0 is blocked.** The frozen Stage C production composition cannot execute the requested D1 procedure exactly:

1. `composeBls()` defaults to a rejecting `unavailableTransport()` and does not read or implement `BLS_LIVE_ENABLED`.
2. `poll-once --scope rss:cpi` parses every feed item and immediately retrieves a release page for every enumerated item. It has no operator gate that can stop after one discovered stable archive URL, so an absolute four-request smoke budget cannot be enforced.
3. The approved production configuration fixes `maximumAttempts` at four. The BLS client pauses and retries after HTTP 429 while attempts remain, which conflicts with the required smoke rule to stop after the first 429 without waiting out the pause.
4. No committed live transport/audit hook can retain the required safe redirect-chain, selected-header, body-length, body-digest, and limiter-acquisition evidence.

Using `curl`, a standalone fetch, direct client invocation, a fixture substitution, or an alternate ingestion pipeline would not prove the frozen `bls_production_pipeline_v1` path and is prohibited. D1 must not be authorized until a separately reviewed, narrowly scoped compatibility correction resolves these operational gaps and reruns the complete offline BLS, SEC, and Federal Reserve regression gates.

The required correction must not change BLS identity, publication, correction, allowlist, persistence, checkpoint, or source semantics. At minimum, it must:

- select a real `HttpTransport` only on exact, fail-closed `BLS_LIVE_ENABLED=true` in the existing production composition root;
- preserve the same `bls_production_pipeline_v1` CLI and ingestion path, with import and non-opted-in composition causing no network activity;
- enforce one process, one lease owner, a staged global count of actual HTTP attempts, and a hard stop before unapproved feed fan-out;
- resolve the smoke-only first-429 stop requirement without silently changing the frozen four-attempt production retry policy; and
- capture only the bounded, sanitized transport and limiter evidence specified below.

## 2. Frozen baseline and scope

| Item                       | Frozen value                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------ |
| BLS Stage A                | `f90877f173130e5909d439482b2e0efe71c098eb`                                           |
| BLS Stage B                | `81f36a27f0bc59dd180e793d329ea2211c2749c8`                                           |
| BLS Stage C / D0 base      | `f6e694729d8ff978d655c051d99217d2b90c3fb3`                                           |
| Production pipeline        | `bls_production_pipeline_v1`                                                         |
| Required first scope       | `rss:cpi`                                                                            |
| Required first URL         | `https://www.bls.gov/feed/cpi.rss`                                                   |
| Intended exact live opt-in | `BLS_LIVE_ENABLED=true` (not implemented at the frozen commit)                       |
| Shared BLS limiter         | 1 request/second, burst 1                                                            |
| Request timeout            | 20 seconds                                                                           |
| Normal attempt budget      | four total attempts per retrieval                                                    |
| Database migrations        | `0001_sec_edgar_ingestion` → `0002_federal_reserve_ingestion` → `0003_bls_ingestion` |

Stage D must not alter the BLS identity hierarchy, publication-time hierarchy, correction/reissue lineage, release allowlist, seven-day publication-based bootstrap, canonical contracts, migrations, SEC/Federal Reserve behavior, or shared statistical architecture. A live contradiction to a frozen semantic assumption stops the run and opens an incompatibility record; it is never patched during the smoke.

## 3. Exact D0 execution environment

The environment was recorded offline at `2026-09-23T13:07:02Z`.

| Item                    | Recorded value                                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host                    | `HUAWEI-MateBook-X-Pro.local`                                                                                                                                                    |
| Process owner           | `juyouqing`                                                                                                                                                                      |
| Operating system        | macOS 14.1.1, build 23B2082                                                                                                                                                      |
| Repository              | `/Users/juyouqing/Documents/ChatGPT/News 2`                                                                                                                                      |
| Repository commit       | `f6e694729d8ff978d655c051d99217d2b90c3fb3`                                                                                                                                       |
| Commit time             | `2026-09-21T23:53:02+08:00`                                                                                                                                                      |
| Runtime Node executable | `/Users/juyouqing/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`                                                                                        |
| Runtime Node version    | `v24.19.0`                                                                                                                                                                       |
| Shell `node` resolution | unavailable on the ordinary shell `PATH`; D1 must use the recorded absolute executable                                                                                           |
| Proxy variables         | uppercase and lowercase HTTP/HTTPS/ALL/NO proxy variables unset                                                                                                                  |
| Live flags              | BLS, SEC, Federal Reserve, BEA, and Census live flags unset                                                                                                                      |
| Prior 403 attribution   | the committed record calls Fixture Capture Attempt #1 the “current environment,” but it does not attest a host or route fingerprint; exact host continuity is therefore unproven |

Fixture Capture Attempt #1 did not retain a hostname, network-route, or public-egress fingerprint. The repository evidence therefore establishes that the project encountered the BLS Akamai denial from the then-current environment, but it cannot prove that the exact D0 host or network path produced it. D1 must record host/path continuity as **unknown** and must not infer a changed route merely because time has passed.

## 4. Prior Akamai/access-control evidence

Fixture Capture Attempt #1 ran on 2026-09-17 between `14:53:23Z` and `14:53:46Z`. It made eight sequential official BLS requests: `robots.txt` followed by the seven approved program feeds. Every response was HTTP 403, identified `AkamaiGHost`, used `text/html`, and supplied no redirect, ETag, Last-Modified, or Retry-After evidence. The Access Denied body was classified but not retained.

The attempt continued after its first 403; that procedural deviation must not recur. D1 stops after its first required request if it returns 403 or another clear access-control response.

Any future response must be compared with the prior evidence on:

- status and response-body classification;
- server and safe access-control headers;
- redirects;
- Content-Type;
- validators; and
- the still-unknown network-path relationship.

A successful future request would prove access for that observation only. It would not prove that Akamai can never block the deployment environment.

## 5. D1 execution invariants

D1 may begin only after the blockers in Section 1 have a separately approved, deterministic compatibility correction and a separate live authorization.

The run must use:

- exactly one process;
- exactly one scheduler/lease owner;
- no parallel scopes or concurrent workers;
- no proxy or VPN/proxy manipulation;
- no alternate hostname or alternate URL spelling;
- no User-Agent experimentation;
- no routing or IP workaround;
- no retry intended to bypass access control;
- the configured normal application-identifying BLS User-Agent with a monitored contact; and
- only the existing `bls_production_pipeline_v1` composition and persistence path.

The full User-Agent may exist only in the temporary mode-0600 configuration. Evidence must record it as `US Market News <redacted monitored contact>`.

Before exact live opt-in, the operator must:

1. verify the tracked commit and clean tracked tree;
2. confirm `BLS_LIVE_ENABLED`, `SEC_EDGAR_LIVE_ENABLED`, `FEDERAL_RESERVE_LIVE_ENABLED`, `BEA_LIVE_ENABLED`, and `CENSUS_LIVE_ENABLED` are unset;
3. confirm all proxy variables listed in Section 3 are unset;
4. create and migrate the isolated database described in Section 9;
5. run `validate-config` with all live flags still unset;
6. record baseline database counts and integrity results; and
7. confirm the process-level request counter is zero and its hard limit is four actual HTTP attempts, including redirects and retries.

Only the subsequently authorized operator process may receive exact `BLS_LIVE_ENABLED=true`. All other live flags remain unset. At the frozen Stage C commit this flag is ignored and live transport remains unavailable, so these steps are not presently executable.

## 6. Intended D1 request budget and sequence

The proposed absolute maximum is **four actual BLS HTTP requests total**. Every transport attempt counts, including a retry or redirect hop. The budget is global to the smoke, not per scope or per resource. A compatibility correction must enforce the cap before the first request; database counters inspected afterward are not sufficient enforcement.

| Stage | Maximum request | Preconditions                                                       | Purpose and expected evidence                                                                                                                                                                                                                                 |
| ----- | --------------: | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     |               1 | Preflight complete; count = 0                                       | GET `https://www.bls.gov/feed/cpi.rss` through the production client. Capture the required transport evidence. Stop on any blocking condition.                                                                                                                |
| 2     |               1 | Stage 1 returned acceptable Atom and budget remains                 | Retrieve exactly one official stable archive URL discovered from that live Atom response. Validate HTML Content-Type, redirects, release header, stable identity, publication evidence, and frozen Stage A parsing. Do not choose a hardcoded historical URL. |
| 3     |               1 | Stage 1 supplied a usable ETag and/or Last-Modified; budget remains | Make at most one conditional request to the exact CPI feed through its persisted scope validators. Accept 304 or 200. Omit this stage if no validators exist.                                                                                                 |
| 4     |               1 | Primary Atom and stable archive succeeded; budget remains           | GET `https://www.bls.gov/schedule/news_release/bls.ics` only. Validate the distinct mandatory `text/calendar` scheduling transport surface.                                                                                                                   |

The CPI feed is representative because it is an exact enabled V1 Atom scope, its authentic production-shaped fixture already anchors parser/reconciliation tests, it represents a core scheduled 08:30 release family, and its items point to stable release archives used by normal ingestion. This choice does not expand or reprioritize the allowlist.

If Stage 3 is omitted for lack of validators, the intended maximum used is three requests after the ICS check. If a redirect or approved transient retry consumes remaining capacity, no later stage runs. The cap must never be raised during the smoke.

### Surfaces intentionally excluded from initial D1

- A rotating `*.nr0.htm` current page is not necessary for initial FIRST-DEPLOYMENT evidence. Stable archive ingestion is the primary path, and offline production-shaped fixtures already prove current/archive semantic convergence. A rotating page adds a request but supplies no durable identity.
- The monthly release-calendar HTML and program-specific Productivity schedule HTML are supplementary reconciliation/scheduling surfaces. The ICS feed is the smallest distinct scheduling transport required for initial readiness. They require separate authorization if later production evidence makes them necessary.
- No PDF body, statistical data API, series observation, unrelated program feed, `robots.txt`, or alternate host is requested.

The frozen poller cannot implement this staged sequence because it retrieves every archive enumerated by the Atom feed. This is a hard D0 blocker, not operator discretion.

## 7. Evidence required for each actual request

The approved transport instrumentation must record:

- monotonically increasing smoke request number;
- limiter acquisition request and grant timestamps in UTC;
- requested URL and validated final official URL, stripped of unnecessary query/fragment data;
- bounded redirect chain of validated official BLS URLs;
- HTTP status;
- Content-Type;
- ETag;
- Last-Modified;
- Retry-After;
- Cache-Control, Expires, Age, and Date when present;
- safe server/access-control headers such as Server and Via when present;
- response byte length;
- SHA-256 of response bytes, if any;
- retrieval timestamp in UTC; and
- client outcome/classification.

Do not retain Authorization, Cookie, Set-Cookie, credentials, full monitored contact, unnecessary headers, unsafe external URLs, raw access-denial HTML, raw Atom/HTML/ICS bodies, or query/fragment payloads. A denied or malformed response is retained only as length, digest, bounded classification, and approved headers.

## 8. Per-step stop rules

### HTTP 403 or access-control denial

On the first required request, open the approved BLS source circuit and stop immediately. Make no retry and no second request of any kind. Classify the result exactly:

`BLS CONTROLLED LIVE SMOKE — BLOCKED BY SOURCE ACCESS CONTROL`

Disable live mode and proceed only to safe evidence extraction, database checks, and cleanup.

### HTTP 429

Persist safe Retry-After evidence, activate the shared BLS request-budget pause, and stop immediately. Do not wait for the pause to expire, retry, or request a sibling scope. Classify the result blocked/deferred. The conflict between this gate and the frozen client's automatic retry behavior must be resolved before D1.

### Timeout, transport failure, or approved transient 5xx

Every actual attempt counts against the global maximum. The normal bounded client policy may be used only after the separate compatibility review specifies how it coexists with the four-request smoke cap. When the cap is reached, or the attempt budget is exhausted, stop and record a dead-letter/operational outcome as implemented by the production path. Never vary URL, host, headers, route, or User-Agent to obtain a success.

### Redirect, Content-Type, or semantic contradiction

Stop on an unsafe/external redirect, redirect-limit violation, unexpected Content-Type, structurally incompatible Atom/HTML/ICS, or any contradiction to frozen identity/publication/correction semantics. Preserve safe evidence and open an incompatibility record. Do not loosen validation or patch code/database during D1.

### Budget exhaustion

The next attempted request must be rejected locally before network activity when the global count is four. No incomplete optional stage justifies a fifth request.

## 9. Temporary database and configuration

For an authorized D1, create a new private directory using the platform temporary-directory facility, with a conceptual form such as:

`/private/tmp/bls-d1-<UTC timestamp>-<random>/`

The database path is `<temporary directory>/bls.sqlite` and must not exist before migration. The full-contact config is `<temporary directory>/bls-live-config.json`, mode `0600`. It must use the frozen registry, approved BLS defaults, monitored identifying User-Agent, and only the explicitly targeted scope(s); it must not point to a development or production database.

Apply committed migrations from zero in order:

1. `0001_sec_edgar_ingestion`
2. `0002_federal_reserve_ingestion`
3. `0003_bls_ingestion`

Before request 1, record migration versions, `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, and baseline counts. After each successful stage record:

- `source_items`;
- `source_item_versions`;
- `source_item_observations`;
- `bls_discovery_receipts`;
- `bls_release_ledger`;
- `bls_release_metadata`;
- `bls_release_representations`;
- `bls_scope_health` and held leases;
- `connector_checkpoints`;
- `connector_poll_runs`;
- quarantine records; and
- dead-letter jobs.

The queries must be read-only and restricted to the temporary database. No manual database patch is allowed.

## 10. Conditional request and idempotency

If request 1 supplies a usable ETag and/or Last-Modified, the normal BLS scope-state path must persist it. Request 3 sends only those server-provided validators as `If-None-Match` and/or `If-Modified-Since` to the exact same CPI feed URL.

- HTTP 304 is a successful completed poll with no artifact write.
- HTTP 200 is valid conditional-request evidence and is not a failure.
- If no usable validator is supplied, do not fabricate one or force 304; record real conditional/304 behavior as unresolved.
- A repeated observation must not add a duplicate SourceItem, SourceItemVersion, or stable discovery receipt.

The frozen poller cannot safely use a conditional 200 as the bounded second observation because it may retrieve every enumerated archive again. The prerequisite compatibility correction must enforce the same global budget without creating a second ingestion pipeline or altering the server response.

## 11. Evidence package and sanitization

Retain only a redacted package containing:

- `environment.json`
- `request-events.ndjson`
- `poll-results.ndjson`
- `db-counts-before.json`
- `db-counts-after-step-1.json` through the last executed step
- `database-checks.json`
- `health.json`
- `quarantine-dead-letter-summary.json`
- `body-hashes.json`
- `smoke-summary.md`

The package must state the connector commit, UTC timestamps, exact scopes, request count, limiter configuration, prior-Akamai comparison, checkpoint/health/circuit state, and final classification. It must not contain response bodies, arbitrary parser payloads, full User-Agent contact, credentials, cookies, unsafe URLs, or unnecessary absolute local paths. Official URLs must be sanitized by removing query strings/fragments unless a separately approved identity rule requires them.

## 12. Circuit half-open assessment

The current BLS store opens a 30-minute source pause, then atomically closes an expired circuit when `isRequestAllowed()` is called. It does not persist a distinct single-probe half-open lease.

For D1, one process, one scope lease owner, no parallel workers, and no sibling-scope race make the existing behavior safe enough for the smoke: there is only one possible caller after pause expiry. The operator must stop rather than wait out a 429 pause, so D1 does not exercise concurrent half-open recovery.

For a multi-process production deployment, the absence of persistent single-probe ownership remains a FIRST-DEPLOYMENT READY blocker unless deployment is explicitly constrained to a single BLS worker or a separately approved persistent probe-ownership correction is implemented and proven. D0 does not change the circuit.

## 13. Cleanup

After success, blocked status, or failure:

1. terminate the single worker and verify that no BLS lease remains held;
2. unset `BLS_LIVE_ENABLED` in the operator process;
3. confirm all SEC, Federal Reserve, BEA, and Census live flags remain unset;
4. close the database;
5. run final `PRAGMA foreign_key_check` and `PRAGMA integrity_check` before removal;
6. extract only the sanitized evidence package;
7. delete the full-contact configuration; and
8. unless separate retention approval exists, remove the temporary SQLite database plus its `-wal` and `-shm` files and the private temporary directory.

Cleanup must not modify tracked runtime files, lockfiles, migrations, or production databases.

## 14. Acceptance classifications

### D1 success

D1 passes only if:

- the request sequence runs through `bls_production_pipeline_v1` with exact live opt-in and the enforced global cap;
- the first CPI request returns acceptable production Atom;
- one discovered stable archive is compatible with the frozen parser, identity, and publication rules and persists coherently in the isolated database;
- checkpoint, poll-run evidence, scope health, and limiter state are durable;
- conditional behavior is tested once when real validators exist, with 304 or 200 accepted;
- repeated observation creates no duplicate item, version, or receipt;
- the minimum approved scheduling surface succeeds if budget remains;
- no unexpected quarantine, dead letter, unsafe redirect, or access-policy event occurs; and
- foreign-key and integrity checks pass.

### D1 blocked or failed

D1 is blocked by the first 403/access denial, first 429, inability to use the exact production pipeline, inability to enforce the cap, or an infrastructure condition that prevents the authorized observation. It fails on an approved-assumption contradiction, unsafe redirect, incompatible Content-Type/structure, data-integrity failure, unexpected duplicate, or prohibited extra request. Neither outcome authorizes improvisation.

### FIRST-DEPLOYMENT READY

A successful D1 is necessary but not sufficient. FIRST-DEPLOYMENT READY also requires:

- review and approval of the redacted evidence;
- no unresolved frozen-semantic contradiction;
- explicit resolution of the half-open ownership issue for the intended production concurrency model, or a formally approved single-worker deployment constraint;
- the complete deterministic BLS acceptance matrix and frozen SEC/Federal Reserve regressions remaining green after any prerequisite compatibility correction; and
- a separate final owner approval.

## 15. D0 network and package guard result

D0 used only local filesystem, process, environment, Git, operating-system, and installed-runtime inspection. It made no BLS, SEC, Federal Reserve, BEA, Census, package-registry, or other external request. It ran no package-manager command, changed no lockfile, enabled no live flag, and modified no runtime code or migration. The previously recorded `pnpm exec` metadata-resolution attempt remains a historical tooling deviation and was not repeated.

D0 BLOCKED
