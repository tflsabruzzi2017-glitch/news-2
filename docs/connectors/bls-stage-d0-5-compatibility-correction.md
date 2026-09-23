# BLS Stage D0.5 Controlled Live-Smoke Compatibility Correction

## Decision

Stage D0.5 removes the operational blockers recorded by the Stage D0 runbook without changing the frozen BLS release semantics. It does not authorize or execute Stage D1, and it does not make BLS FIRST-DEPLOYMENT READY.

Frozen history remains:

- Stage A: `f90877f173130e5909d439482b2e0efe71c098eb`
- Stage B: `81f36a27f0bc59dd180e793d329ea2211c2749c8`
- Stage C: `f6e694729d8ff978d655c051d99217d2b90c3fb3`
- Stage D0 runbook: `923974248765e3d3ad475c9596766dd08467f446`

No BLS, SEC, Federal Reserve, BEA, Census, DNS-probe, package-registry, or other external request occurred during D0.5.

## Transport audit and live activation

The SEC and Federal Reserve connectors both use the provider-neutral `HttpTransport` contract. The Federal Reserve live transport already demonstrated the needed Node `fetch`, timeout/abort, response mapping, and manual-redirect pattern, but its implementation and activation are provider-named. No neutral production transport existed for direct reuse without coupling BLS to Federal Reserve code.

D0.5 therefore adds the minimal neutral worker utility `createNodeFetchHttpTransport`. It uses Node's supported `fetch`, `AbortSignal.timeout`, and `redirect: "manual"`; it performs no parsing, status classification, retry, limiter, circuit, or persistence work. SEC and Federal Reserve source files and runtime behavior are unchanged.

The BLS selector is fail-closed:

```text
BLS_LIVE_ENABLED=true
```

is the only enabling value. Missing, empty, `false`, `0`, `1`, `yes`, `TRUE`, and malformed values select only a rejecting transport. Importing either transport module sends no request. Setting the flag alone also sends no request: the operator must explicitly invoke the one-shot `controlled-smoke` CLI command.

Ordinary `composeBls()`, `poll-once`, and `run` remain offline by default and do not select the live transport. There is no second production ingestion pipeline: the smoke report identifies `bls_production_pipeline_v1`, and the runner composes the existing BLS client, access policy, SQLite limiter, parsers, identity resolver, publication resolver, mapper, persistence stores, and checkpoint/provider-state stores directly.

## Controlled-smoke entry point and staged flow

The explicit entry point is:

```text
apps/worker/src/bls-cli.ts controlled-smoke --config <approved-config-path>
```

It is one-shot. It starts no daemon, recurring scheduler, release-window loop, parallel scope, or post-exit work.

The first actual request is fixed to:

```text
https://www.bls.gov/feed/cpi.rss
```

No preliminary health, `robots.txt`, calendar, current-page, archive, alternate-host, or other feed request exists in the path. Advancement is evidence-driven:

1. Retrieve and validate CPI Atom.
2. Select exactly the first valid stable official archive URL parsed from that live Atom response and retrieve only that URL.
3. Resolve the release using the frozen page parser, identity hierarchy, publication hierarchy, seven-day bootstrap, mapper, and atomic BLS persistence.
4. Complete the CPI poll/checkpoint so server-supplied ETag and Last-Modified validators are persisted normally.
5. If a validator exists and budget remains, make at most one conditional request to the exact CPI feed. A 304 bypasses parsing and canonical persistence; a 200 is structurally parsed but does not create a second artifact observation or version.
6. If budget remains, retrieve only the approved BLS ICS schedule and persist its schedule checkpoint.

If no validator exists, the report records `unresolved_no_validators`; no conditional header is invented. A stable archive URL is never substituted from a fixture or hardcoded historical value.

## Global attempt accounting and stop behavior

The controlled-smoke budget is exactly four actual HTTP attempts across the complete run. The budget wraps the same shared SQLite rate limiter used by the BLS client. Every client iteration must reacquire that limiter before transmission, so initial attempts, retries, and manually handled redirect hops all consume the same global sequence.

The fifth limiter acquisition fails locally before transport invocation. The maximum is not four logical requests and cannot be increased dynamically.

Because Node fetch uses manual redirects, the BLS client continues to validate every redirect. Each hop is visible, limiter-governed, recorded, and counted. Existing unsafe-redirect and redirect-limit behavior remains unchanged.

Required-surface 403 remains terminal. It opens the accepted BLS access circuit and returns exactly:

```text
BLS CONTROLLED LIVE SMOKE — BLOCKED BY SOURCE ACCESS CONTROL
```

No retry or later stage can run.

The normal BLS 429 behavior remains pause plus bounded retry. Only the controlled-smoke client instance sets `rateLimitBehavior=return_after_pause`: it persists the normal shared Retry-After pause, returns a terminal smoke outcome after the first 429, and sends no further request. Normal client regression proves the default still retries and reacquires the limiter.

Timeout, transport, and approved 5xx retries retain normal BLS classification/backoff behavior while the global budget remains. Every retry consumes another global slot. Budget exhaustion stops the smoke even if a logical retrieval would otherwise have attempts remaining.

## Temporary database isolation

The smoke command validates the operator configuration but ignores its configured SQLite path for execution. It creates a private smoke-owned temporary directory and a previously nonexistent `bls.sqlite`, then applies committed migrations:

1. `0001_sec_edgar_ingestion`
2. `0002_federal_reserve_ingestion`
3. `0003_bls_ingestion`

It records baseline/final provider and canonical counts, migration versions, `foreign_key_check`, `integrity_check`, held leases, scope health, rate pause/version, and circuit state. It releases its single worker's leases, closes the database, and removes the database, WAL, SHM, and private directory before returning. Tests prove an existing configured normal database remains byte-unchanged.

No migration was added or modified.

## Sanitized transport evidence

The report schema is `bls-controlled-smoke-report-v1`. It contains at most four `bls-controlled-smoke-attempt-v1` records. Each record includes:

- attempt sequence and logical smoke stage;
- sanitized requested/response/final official URL evidence;
- sanitized redirect evidence;
- UTC start/completion and limiter request/grant timestamps;
- status, Content-Type, ETag, Last-Modified, and Retry-After;
- an allowlist of bounded cache/server headers;
- response byte count and SHA-256;
- retry reason and bounded transport-error class.

Retained header values are bounded to 512 characters. Query strings and fragments are stripped from validated official URLs. Malformed, external, credential-bearing, or otherwise unsafe URL evidence is replaced by a SHA-256 diagnostic digest. Cookies, Set-Cookie, credentials, full environment variables, unnecessary request headers, and response bodies are never included in the report.

The report also exposes the persisted shared rate pause, rate-state version, circuit state/pause, health state, and lease status before temporary database cleanup.

## Circuit and concurrency boundary

The smoke runner guarantees one process, one worker/lease owner, sequential calls, no parallel BLS scope, and no sibling-scope race. Those constraints make the accepted 30-minute-pause close behavior safe for D1 without redesigning Stage B.

Persistent single-probe half-open ownership remains a separate FIRST-DEPLOYMENT READY review item for a multi-worker deployment. D0.5 does not change it.

## Test-first evidence

Initial RED evidence was explicit:

- the live transport and controlled-smoke modules did not exist;
- the new controlled 429 test observed the old normal retry-to-success behavior instead of the required one-attempt stop.

Minimum GREEN implementation then passed the focused gate:

- 35 focused unit, integration, and contract assertions before the final access-state additions;
- exact flag selection and import safety;
- manual transport mapping and timeout/abort contract;
- first-request and later-stage 403 termination;
- first-request 429 terminal smoke behavior with persisted shared pause;
- unchanged normal 429 retry behavior;
- redirect, 5xx, and timeout accounting;
- no fifth transmission;
- live-derived archive selection;
- validator persistence and 304 no-mutation behavior;
- no-validator behavior;
- isolated migration-from-zero database use;
- one-shot CLI fail-closed behavior; and
- bounded sanitized evidence without unsafe raw leakage.

The complete offline regression result is:

| Suite                               |       Result |
| ----------------------------------- | -----------: |
| Unit                                |   445 passed |
| Integration                         |   189 passed |
| Contract                            |    24 passed |
| Acceptance                          |    52 passed |
| Total                               |   710 passed |
| SEC Step 4.1 acceptance             | 16/16 passed |
| Federal Reserve Step 4.2 acceptance | 16/16 passed |

Full V8 coverage completed with 85.37% statements, 76.72% branches, 91.47% functions, and 87.26% lines repository-wide. Normal Vitest projects retained the installed no-network setup and excluded live-smoke test patterns.

Formatting, ESLint, TypeScript, Git whitespace checks, migration integrity coverage, and the complete offline verification sequence passed using installed dependencies. No package-manager command or dependency/lockfile change was used.

## Frozen boundaries confirmed

D0.5 changes no canonical contract, migration, source allowlist, identity algorithm, publication hierarchy, revision/correction rule, representation convergence rule, normal scheduler behavior, normal four-attempt retry behavior, normal 429 behavior, Stage B persistence transaction, SEC runtime, Federal Reserve runtime, or shared statistical architecture. It adds no BEA or Census work and does not touch `.superpowers/`.

No live request is authorized by this result. The next possible action is a separately approved D1 controlled live smoke following the committed Stage D runbook.

D0.5 PASS — LIVE-SMOKE COMPATIBILITY READY
