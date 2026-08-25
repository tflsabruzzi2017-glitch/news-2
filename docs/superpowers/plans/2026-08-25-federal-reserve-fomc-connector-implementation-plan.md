# Federal Reserve Board / FOMC Connector Implementation Plan — Step 4.2

**Date:** 2026-08-25

**Status:** Draft for project-owner approval; uncommitted

**Frozen design:** `docs/superpowers/specs/2026-08-25-federal-reserve-fomc-connector-design.md` at commit `57f1d82`

**SEC baseline:** SEC EDGAR Step 4.1 is FIRST-DEPLOYMENT READY at operational acceptance commit `b6d0755`.

## 1. Planning rules

1. Follow design Stages 1–9 in order. Do not move orchestration, CLI, acceptance, or speculative abstractions into earlier stages.
2. Use test-first development. Each task begins with the listed RED test and ends only after its GREEN and regression commands pass.
3. All normal tests, CI, and release-candidate verification are fully offline. No real Federal Reserve request is authorized by this plan.
4. Stage 1 is a behavior-preserving prerequisite refactor and a separate focused commit. No Fed package, configuration, migration, fixture, or runtime code may be added until Stage 1 is green and committed.
5. Do not add a universal official-source framework, generic scheduler, generic connector orchestrator, universal HTTP client, shared provider-metadata schema, or other abstraction absent from the frozen design.
6. Reuse existing provider-neutral contracts, SQLite adapter, migration runner, transaction wrapper, generic connector tables, injected time/transport/randomness, and network guard.
7. Keep Fed identity, RSS/XML and calendar/HTML parsing, publication evidence, representation convergence, governance, health, and HTTP meanings Fed-specific.
8. The discovery-receipt key is the stable `artifact_external_key` produced after identity resolution and cross-channel convergence. A raw RSS GUID, raw calendar link, or delivery-channel identifier may not become the uniqueness key unless the identity resolver has established it as the stable artifact identity.
9. If implementation reveals a genuine incompatibility with the frozen design, stop the affected task, record the incompatibility, and request design approval before changing architecture or canonical contracts.
10. Each stage ends with a focused checkpoint and reviewable evidence. Stage 1 must be committed separately; later stage commits must not rewrite the Stage 1 commit.
11. The plan stops after deterministic release-candidate verification. Passing Stage 9 permits only a request for separate live-smoke authorization.

## 2. Expected repository additions

```text
apps/worker/src/
├── federal-reserve-cli.ts
└── federal-reserve-composition.ts

config/federal-reserve/
└── source-registry.example.json

docs/connectors/
├── federal-reserve.md
└── federal-reserve-live-smoke-checklist.md

packages/connectors/government-official/federal-reserve/
├── package.json
├── src/
│   ├── access-policy.ts
│   ├── client.ts
│   ├── config.ts
│   ├── discovery.ts
│   ├── governance.ts
│   ├── identity.ts
│   ├── index.ts
│   ├── mapper.ts
│   ├── observability.ts
│   ├── parser-calendar.ts
│   ├── parser-page-metadata.ts
│   ├── parser-rss.ts
│   ├── poller.ts
│   ├── replay.ts
│   ├── scheduler.ts
│   ├── time-evidence.ts
│   └── types.ts
└── test/

packages/infrastructure/src/
├── http/
│   ├── index.ts
│   └── retry-policy.ts
└── sqlite/
    ├── fed-ingestion-store.ts
    ├── fed-scheduler-store.ts
    └── migrations/0002_federal_reserve_ingestion.sql

test/
├── acceptance/federal-reserve-step-4-2.acceptance.test.ts
├── contract/
│   ├── fed-connector.contract.test.ts
│   ├── fed-discovery.contract.test.ts
│   └── no-live-ci.contract.test.ts
├── fixtures/federal-reserve/
├── integration/
│   ├── fed-cli.test.ts
│   ├── fed-discovery-receipts.test.ts
│   ├── fed-persistence.test.ts
│   ├── fed-poller.test.ts
│   ├── fed-poller-recovery.test.ts
│   ├── fed-replay.test.ts
│   └── fed-scheduler.test.ts
└── helpers/
```

Exact filenames may be split when needed to keep one responsibility per module, but ownership and dependency direction may not change. Fed code depends on provider-neutral contracts and infrastructure ports; canonical contracts never import Fed or SQLite code.

## 3. Acceptance identifiers

The frozen design defines `FED-AC-01` through `FED-AC-16`. Every implementation task below maps to at least one criterion, and Tasks 23–25 provide final traceability and release proof.

## 4. Stage 1 — Separate neutral prerequisite refactor

No Fed implementation is permitted in this stage.

### Task 1 — Behavior-preserving rate-limiter generalization

**Objective:** Expose the proven source-keyed SQLite limiter under the neutral `SqliteSourceRateLimiter` name while retaining complete SEC compatibility.

**Design mapping:** Sections 2.1–2.4 and 8.

**Acceptance mapping:** FED-AC-11, FED-AC-16.

**Files:** Modify `packages/infrastructure/src/sqlite/rate-limiter.ts`, `packages/infrastructure/src/sqlite/index.ts`, and `test/integration/sec-rate-limiter.test.ts`; add `test/integration/source-rate-limiter-compatibility.test.ts` if clearer than extending the SEC test.

**RED tests first:** Import and instantiate `SqliteSourceRateLimiter`; prove the compatibility export resolves; run identical fake-clock vectors through both names; prove schema/table/key usage, pacing, burst, persisted pause, restart, and concurrent acquisition behavior are unchanged.

**Minimum GREEN:** Rename/generalize the class and options type only as needed, retain `SqliteSecRateLimiter` and its existing options type as compatibility exports, and preserve `connector_rate_state`, `source_id`, SQL, timing calculations, validation bounds, pause semantics, and SEC composition behavior.

**Deterministic verification:** `pnpm exec vitest run test/integration/source-rate-limiter-compatibility.test.ts test/integration/sec-rate-limiter.test.ts && pnpm typecheck && pnpm lint`

**Regression checks:** `pnpm exec vitest run test/integration/sqlite-adapter.test.ts test/integration/sqlite-migrations.test.ts test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** RED import failure recorded; GREEN parity vectors pass under both exports; migration and SEC acceptance output show no behavioral or schema change.

### Task 2 — Extract only pure retry-policy primitives

**Objective:** Move provider-neutral retry calculations out of the SEC package without generalizing connector-specific status or health semantics.

**Design mapping:** Sections 2.2–2.4 and 9.

**Acceptance mapping:** FED-AC-11, FED-AC-16.

**Files:** Create `packages/infrastructure/src/http/retry-policy.ts`, `packages/infrastructure/src/http/index.ts`, and `packages/infrastructure/test/retry-policy.test.ts`; modify `packages/connectors/government-official/sec-edgar/src/retry.ts`, `client.ts`, and exports/tests only as required.

**RED tests first:** Fixed vectors for exponential cap, full jitter at boundary/random values, retry-delay calculation, seconds/date `Retry-After`, malformed/past values, and generic remaining-attempt calculations; compile tests proving SEC status classification remains in the SEC package.

**Minimum GREEN:** Extract only pure exponential-backoff, full-jitter, delay, `Retry-After`, and generic attempt-budget functions. Retain SEC HTTP status classification, 403/404 meaning, circuit behavior, and health transitions in SEC modules. Use compatibility re-exports so existing SEC imports and outputs remain stable.

**Deterministic verification:** `pnpm exec vitest run packages/infrastructure/test/retry-policy.test.ts packages/connectors/government-official/sec-edgar/test/retry.test.ts packages/connectors/government-official/sec-edgar/test/client.test.ts && pnpm typecheck && pnpm lint`

**Regression checks:** Run `pnpm test:unit`, `pnpm test:integration`, `pnpm test:contract`, `pnpm test:acceptance`, and `pnpm verify` with live access unset.

**Completion evidence:** Pure-function RED/GREEN vectors, source scan showing connector-specific classification remains under SEC, complete SEC suite counts, clean diff, and one focused Stage 1 commit. No Fed-named file exists in the commit.

### Stage 1 gate and mandatory commit

Run:

```sh
test -z "${SEC_EDGAR_LIVE_ENABLED:-}"
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm test:contract
pnpm test:acceptance
pnpm verify
git diff --check
```

Expected: the complete SEC FIRST-DEPLOYMENT READY deterministic state remains green. Commit Tasks 1–2 alone. Do not start Task 3 before this commit is green.

## 5. Stage 2 — Fed contracts, configuration, and migration

### Task 3 — Establish the Fed package and internal discovery contracts

**Objective:** Define Fed-specific immutable evidence and processing shapes behind existing provider-neutral ports without changing canonical contracts.

**Design mapping:** Sections 1, 2.1, 4, 6, and 10.

**Acceptance mapping:** FED-AC-02, FED-AC-03, FED-AC-15.

**Files:** Create the Fed package manifest plus `src/types.ts`, `src/index.ts`, and `test/types.test.ts`; update workspace metadata only if package discovery requires it.

**RED tests first:** Compile-time/type-shape tests for RSS/calendar discovery evidence, artifact representations, official identifiers, identity basis, meeting metadata, time evidence, raw metadata references, and processing outcomes; dependency-boundary test rejecting Fed/SQLite fields in canonical contracts.

**Minimum GREEN:** Add only internal `FedDiscoveredArtifact` and supporting evidence types. Reuse `DiscoveredSourceItem`, canonical time/evidence contracts, and failure ports. Do not add orchestration, parsers, repositories, or a generic official-source abstraction.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/types.test.ts packages/contracts && pnpm typecheck && pnpm lint`

**Regression checks:** `pnpm exec vitest run packages/connectors/government-official/sec-edgar packages/contracts`

**Completion evidence:** Dependency graph and type tests prove canonical/provider separation and absence of prohibited fields.

### Task 4 — Implement Source Registry and configuration validation

**Objective:** Materialize exact official scopes, governed Other rules, operational defaults, calendar bounds, and reproducible fingerprints.

**Design mapping:** Sections 3, 3.1, 8, and 10.

**Acceptance mapping:** FED-AC-01, FED-AC-07, FED-AC-08, FED-AC-12.

**Files:** Create `src/config.ts`, `test/config.test.ts`, and `config/federal-reserve/source-registry.example.json`.

**RED tests first:** Table-driven tests for required/enabled scope keys, exact official HTTPS endpoints, duplicate scopes, unsupported hosts, empty required scopes, optional `press_other`, nonempty approved Other ruleset, rule versions/fingerprints, identifying User-Agent, rights/governance references, 60-second targets, 1 request/second, burst 1, 20-second timeout, four attempts, 1-second/30-second backoff, seven-day bootstrap, current/previous calendar discovery bounds, explicit backfill separation, and safe SQLite path.

**Minimum GREEN:** Parse and normalize configuration fail-closed. Fingerprint source endpoints, identity policy, calendar discovery bounds, publication hierarchy, rights reference, operational settings, and Other rules. Record target cadence semantics as non-guaranteed. Do not implement scheduling.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/config.test.ts && pnpm typecheck && pnpm lint`

**Regression checks:** `pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/config.test.ts`

**Completion evidence:** Approved example config validates; every invalid case has a stable reason code; fingerprints are deterministic and change only with governed inputs.

### Task 5 — Add the Fed migration and repository interfaces

**Objective:** Establish database invariants before persistence behavior or orchestration.

**Design mapping:** Sections 2.1, 7, and 8.

**Acceptance mapping:** FED-AC-02, FED-AC-05, FED-AC-09, FED-AC-10, FED-AC-16.

**Files:** Create `packages/infrastructure/src/sqlite/migrations/0002_federal_reserve_ingestion.sql`, `fed-ingestion-store.ts`, `fed-scheduler-store.ts` interfaces/skeletons, and `test/integration/fed-sqlite-migrations.test.ts`; modify SQLite exports and migration tests.

**RED tests first:** Migrate a nonexistent temporary database through `0001` and `0002`; assert all Fed tables, strict checks, foreign keys, indexes, unique `(source_id, artifact_external_key)` receipt key, representation uniqueness, valid outcome constraints, filter evidence requirements, and checkpoint references. Prove repeated migration, foreign-key check, integrity check, and SEC schema compatibility.

**Minimum GREEN:** Add only the approved Fed-specific tables and narrow repository interfaces. Reuse generic canonical/poll/checkpoint/circuit/rate/quarantine/dead-letter tables. Do not add a meeting table, ticker table, EventCluster, shared provider-metadata schema, or persistence orchestration.

**Deterministic verification:** `pnpm exec vitest run test/integration/fed-sqlite-migrations.test.ts test/integration/sqlite-migrations.test.ts && pnpm typecheck`

**Regression checks:** `pnpm exec vitest run test/integration/sqlite-adapter.test.ts test/integration/sec-filing-persistence.test.ts test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** Migration-from-zero output, expected schema version, empty foreign-key violations, integrity `ok`, and unchanged SEC persistence behavior.

## 6. Stage 3 — Parsing, identity, time, and fixtures

### Task 6 — Add the representative fixture corpus and RSS parser

**Objective:** Establish official-shaped evidence for every approved RSS artifact class and edge case before orchestration.

**Design mapping:** Sections 1, 3, 4, 5, and 11.

**Acceptance mapping:** FED-AC-01, FED-AC-03, FED-AC-06, FED-AC-13.

**Files:** Create `test/fixtures/federal-reserve/manifest.json`, RSS XML fixtures, `src/parser-rss.ts`, and `test/parser-rss.test.ts`.

**RED tests first:** Fixtures/tests for monetary releases, regulatory policy, matched/unmatched Other items, speeches, testimony, stable GUID, missing/unstable identifier fallback, duplicate discovery, exact RSS `pubDate`, alternate language evidence, malformed entry, malformed XML, wrong root/channel, unsafe URL, and absent publication evidence.

**Minimum GREEN:** Parse approved RSS fields into `FedDiscoveredArtifact`, preserve safe raw-entry/response references without duplicating full responses per item, distinguish entry-level malformed data from snapshot structural corruption, and perform no canonical mapping or content analysis.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/parser-rss.test.ts && pnpm exec vitest run --coverage packages/connectors/government-official/federal-reserve/test/parser-rss.test.ts`

**Regression checks:** `pnpm test:unit`

**Completion evidence:** Manifest enumerates every RSS class/edge case; typed outcomes and failure classifications are deterministic; network guard remains active.

### Task 7 — Add calendar and page-metadata fixtures/parsers

**Objective:** Parse bounded FOMC structure and only the minimum official HTML metadata approved by the design.

**Design mapping:** Sections 3, 4.1, 4.3, 5, 6, and 8.

**Acceptance mapping:** FED-AC-04, FED-AC-06, FED-AC-07, FED-AC-13.

**Files:** Add calendar/page fixtures; create `src/parser-calendar.ts`, `src/parser-page-metadata.ts`, and corresponding tests.

**RED tests first:** Fixtures/tests for statement, implementation note, SEP, minutes released weeks after a meeting, press-conference materials, strategy statement, HTML/PDF siblings, two same-type artifacts with an official discriminator, current/previous-year discovery, older-year exclusion, January release from a prior-year meeting, explicit page release datetime, calendar day-precision release, explicit Last Update, malformed grouping, and external media links.

**Minimum GREEN:** Enumerate only configured current/previous-year groups; derive meeting/artifact evidence from explicit structure; parse only identity, representation, publication, update, meeting, and provenance metadata; retain external/PDF URLs without fetching bodies; never use calendar range, meeting date, or event date as eligibility.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/parser-calendar.test.ts packages/connectors/government-official/federal-reserve/test/parser-page-metadata.test.ts`

**Regression checks:** `pnpm test:unit && pnpm typecheck`

**Completion evidence:** Fixture manifest covers all FOMC artifact classes; parser tests prove bounded enumeration and forbidden-body/media behavior.

### Task 8 — Implement stable identity resolution and representation convergence

**Objective:** Resolve cross-channel evidence into one stable artifact key before uniqueness or canonical persistence.

**Design mapping:** Sections 4.1–4.3 and 7.

**Acceptance mapping:** FED-AC-03, FED-AC-04, FED-AC-05.

**Files:** Create `src/identity.ts`, `test/identity.test.ts`, and identity fixture vectors.

**RED tests first:** Fixed vectors for FOMC `meeting_key + artifact_type`, optional official discriminator, stable publisher identifier preference, conservative URL fallback, forbidden headline/time/retrieval inputs, safe host/scheme, path/query preservation, no aggressive normalization, and explicit HTML/PDF relationship. Add competing RSS/calendar cases that resolve to one `artifact_external_key` despite different raw discovery identifiers.

**Minimum GREEN:** Implement a Fed-only identity resolver that outputs identity basis, stable artifact external key, supporting evidence, and representation relationships. Raw channel IDs remain evidence only until resolved. Do not write database code or generic identity machinery.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/identity.test.ts && pnpm typecheck`

**Regression checks:** `pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/identity.test.ts packages/contracts`

**Completion evidence:** Fixed-vector artifact keys and convergence cases pass; mutable metadata changes never alter identity.

### Task 9 — Implement publication evidence and bootstrap eligibility

**Objective:** Apply artifact-level time precedence and seven-day publication eligibility without retrieval, meeting, or event-date substitution.

**Design mapping:** Sections 5 and 8.

**Acceptance mapping:** FED-AC-06, FED-AC-07.

**Files:** Create `src/time-evidence.ts`, `test/time-evidence.test.ts`, and time-boundary fixtures.

**RED tests first:** Explicit page release datetime over RSS `pubDate` over calendar released date; day precision; missing evidence; same-tier conflict; lower-to-higher evidence upgrade; exact seven-day inclusive/exclusive boundaries; minutes released today from an old meeting; January release tied to prior-year meeting; old artifact retrieved today; meeting/event/speech date attempts; explicit update evidence; null effectiveness.

**Minimum GREEN:** Select and retain provenanced evidence deterministically, quarantine irreconcilable same-tier evidence, compute bootstrap from artifact publication evidence only, keep retrieval out of publication, and leave `effective_at` null.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/time-evidence.test.ts`

**Regression checks:** `pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/eligibility.test.ts packages/connectors/government-official/sec-edgar/test/mapper.test.ts && pnpm typecheck`

**Completion evidence:** Boundary table and precedence/version candidate snapshots match the frozen design exactly.

### Task 10 — Map resolved Fed artifacts to canonical and provider metadata

**Objective:** Produce canonical bundles while preserving Fed-specific identity, meeting, representation, source, and rights evidence separately.

**Design mapping:** Sections 2.1, 4.3, 5, 6, and 7.

**Acceptance mapping:** FED-AC-02, FED-AC-03, FED-AC-06, FED-AC-15.

**Files:** Create `src/mapper.ts`, `test/mapper.test.ts`, and mapping snapshots.

**RED tests first:** Every canonical field, source URL, provider identifiers, publication origin/precision, earliest receipt `first_seen_at`, retrieval time, explicit update, null effectiveness, language evidence, rights snapshot, official title/excerpt/author where explicitly supplied, entity evidence for Board/FOMC/speaker, representations, meeting metadata, and prohibited-field scan.

**Minimum GREEN:** Map resolved accepted artifacts through existing canonical contracts. Keep representations and Fed metadata provider-specific. Do not infer companies, securities, topics, importance, or article content.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/mapper.test.ts packages/contracts && pnpm typecheck && pnpm lint`

**Regression checks:** `pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/mapper.test.ts`

**Completion evidence:** Canonical/provider separation snapshots and product-boundary scan pass for every representative artifact class.

## 7. Stage 4 — Fed access layer

### Task 11 — Implement bounded official HTTP retrieval

**Objective:** Fetch only approved RSS, calendar, and minimum metadata HTML through the existing transport and limiter ports.

**Design mapping:** Sections 6, 8, and 9.

**Acceptance mapping:** FED-AC-11, FED-AC-13.

**Files:** Create `src/client.ts`, `test/client.test.ts`, and fake transport helpers.

**RED tests first:** Required configurable User-Agent, Accept headers by RSS/HTML endpoint type, timeout, shared limiter before every attempt, approved HTTPS hosts, safe bounded redirects, XML/HTML content types, conditional ETag/Last-Modified headers, valid 200/304, and rejection of PDF/media/external-host fetch attempts.

**Minimum GREEN:** Implement a Fed-specific client over `HttpTransport`, `Clock`, and `RateLimiter`. Return raw validated RSS or bounded HTML bytes plus provenance. Do not build a universal HTTP client, parse content, download PDFs/media, or store page bodies.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/client.test.ts && pnpm typecheck`

**Regression checks:** `pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/client.test.ts test/integration/sec-rate-limiter.test.ts`

**Completion evidence:** Fake transport request log proves every request uses approved host/type, limiter, headers, and no external/body retrieval.

### Task 12 — Implement Fed-specific retries and status policy

**Objective:** Apply the frozen Fed HTTP/failure meanings using neutral calculations only.

**Design mapping:** Sections 8 and 9.

**Acceptance mapping:** FED-AC-11, FED-AC-12.

**Files:** Create `src/access-policy.ts`, `test/access-policy.test.ts`, and extend client tests.

**RED tests first:** Transport failure, timeout, 408/425/429/500/502/503/504, four-attempt exhaustion, deterministic jitter, valid/invalid `Retry-After`, shared 429 pause, limiter reacquisition, 403 connector-wide circuit, feed/calendar 404 source incident, artifact-page 404 reconciliation incident, terminal status, unsafe redirect, and future polling after dead letter.

**Minimum GREEN:** Keep status classification and outcome types in the Fed package. Use shared pure delay functions without importing SEC status/circuit/health code. Invoke the shared request-budget pause and Fed access-control ports; persisted circuit and scope-health behavior belongs to Task 13.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/access-policy.test.ts packages/connectors/government-official/federal-reserve/test/client.test.ts`

**Regression checks:** `pnpm exec vitest run packages/infrastructure/test/retry-policy.test.ts packages/connectors/government-official/sec-edgar/test/retry.test.ts packages/connectors/government-official/sec-edgar/test/client.test.ts test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** Injected clock/random timeline proves connector-specific outcomes, shared pauses/circuit behavior, and no live network.

### Task 13 — Implement scope health and conditional-validator persistence

**Objective:** Persist independent endpoint health, validators, leases, and target timing without implementing poll orchestration.

**Design mapping:** Sections 3, 7–9.

**Acceptance mapping:** FED-AC-10, FED-AC-11, FED-AC-12.

**Files:** Implement `packages/infrastructure/src/sqlite/fed-scheduler-store.ts`; create `test/integration/fed-scheduler.test.ts` and validator tests.

**RED tests first:** Independent health per scope, lease exclusivity/stale recovery, target-not-guaranteed cadence, ETag/Last-Modified persistence, 304 success, 403 shared circuit, endpoint 404 scope incident, failure count, optional Other isolation, and dead-letter without permanent disablement.

**Minimum GREEN:** Implement only Fed scope scheduling-state persistence and generic checkpoint/circuit integration. Do not add a generic scheduler or compose discovery/polling.

**Deterministic verification:** `pnpm exec vitest run test/integration/fed-scheduler.test.ts && pnpm typecheck`

**Regression checks:** `pnpm exec vitest run test/integration/sec-scheduler.test.ts test/integration/sec-checkpoints.test.ts test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** State-transition table and fake-clock lease/validator results show scope independence and SEC regression safety.

## 8. Stage 5 — Governance and persistence

### Task 14 — Implement governed Other Announcement decisions

**Objective:** Apply the versioned default-deny Other ruleset and retain unmatched items for deterministic reconsideration.

**Design mapping:** Sections 3.1, 7, and 10.

**Acceptance mapping:** FED-AC-01, FED-AC-08.

**Files:** Create `src/governance.ts` and `test/governance.test.ts`.

**RED tests first:** Approved series/category/exact title/anchored pattern/source-path rules, forbidden fuzzy/importance behavior, unmatched `filtered_other_announcement`, deterministic reason, ruleset/config fingerprint, retained official URL/publication/identity/raw reference, and later matching-rule reconsideration.

**Minimum GREEN:** Implement deterministic rules and immutable filter-decision evidence only. Do not persist, replay, or create canonical items in this task; atomic receipt/filter persistence follows Tasks 15 and 17.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/governance.test.ts && pnpm typecheck`

**Regression checks:** `pnpm test:unit`

**Completion evidence:** Rule matrix, fingerprint changes, retained decision shape, and deterministic reconsideration inputs are recorded.

### Task 15 — Enforce stable-key receipts and atomic earliest observation

**Objective:** Persist exactly one receipt per resolved stable artifact and converge concurrent observations to the earliest timestamp.

**Design mapping:** Sections 4.2 and 7.

**Acceptance mapping:** FED-AC-03, FED-AC-04, FED-AC-05, FED-AC-09.

**Files:** Implement receipt methods in `fed-ingestion-store.ts`; create `test/integration/fed-discovery-receipts.test.ts` and a bounded worker helper if cross-connection concurrency requires it.

**RED tests first:** Reject unresolved/raw channel IDs as receipt keys; RSS and calendar discoveries resolve to one `artifact_external_key`; sequential minimum; later timestamp never moves forward; concurrent identical key; deliberately inverted observation-order/commit-order case where the later observation commits first; HTML/PDF discoveries share the receipt.

**Minimum GREEN:** Use one database uniqueness constraint and atomic upsert implementing `min(existing, candidate)`. Return the authoritative stored receipt for the transaction. Keep raw discovery identifiers as evidence, not uniqueness keys.

**Deterministic verification:** `pnpm exec vitest run test/integration/fed-discovery-receipts.test.ts packages/connectors/government-official/federal-reserve/test/identity.test.ts`

**Regression checks:** `pnpm exec vitest run test/integration/sec-discovery-receipts.test.ts test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** Exactly one receipt/item identity under RSS/calendar competition; inverted commit order stores the earliest contender time; no later movement is possible.

### Task 16 — Implement atomic canonical/Fed persistence and versioning

**Objective:** Persist accepted, unchanged, and versioned artifacts with representations and improving official metadata without duplicate items.

**Design mapping:** Sections 4.3, 5, and 7.

**Acceptance mapping:** FED-AC-02, FED-AC-04, FED-AC-06, FED-AC-09.

**Files:** Complete `fed-ingestion-store.ts`; create `test/integration/fed-persistence.test.ts` and failure-injection fixtures.

**RED tests first:** Atomic item/version/observation/entity/Fed metadata/representation/ledger transaction; rollback at every step; unchanged observation without duplicate version; lower-to-higher publication evidence creates a version under one item; HTML/PDF convergence; multiple same-type discriminated artifacts; earlier receipt reconciles canonical `first_seen_at` earlier and never later; accepted→versioned→unchanged outcome history.

**Minimum GREEN:** Implement artifact-level transactions using existing canonical tables plus Fed tables. Treat outcome values as latest processing results while retaining immutable version/observation history. Do not make the whole snapshot transactional.

**Deterministic verification:** `pnpm exec vitest run test/integration/fed-persistence.test.ts && pnpm typecheck`

**Regression checks:** `pnpm exec vitest run test/integration/sec-filing-persistence.test.ts test/integration/sec-quarantine-replay.test.ts`

**Completion evidence:** Failure-injection matrix leaves no partial artifacts; counts and version histories match all scenarios.

### Task 17 — Implement filtered, quarantine, dead-letter, and replay persistence

**Objective:** Durably preserve governed filters, malformed artifacts, and operational jobs with idempotent replay and original identity/observation evidence.

**Design mapping:** Sections 7 and 9.

**Acceptance mapping:** FED-AC-08, FED-AC-09, FED-AC-10, FED-AC-14.

**Files:** Complete filtered/failure methods in `fed-ingestion-store.ts`; create `src/replay.ts`, `test/replay.test.ts`, `test/integration/fed-filter-decisions.test.ts`, and `test/integration/fed-replay.test.ts`.

**RED tests first:** Atomic receipt/ledger/filter-decision persistence without a publishable item; duplicate filtered observation; later ruleset reconsideration; entry quarantine versus snapshot quarantine; safe references; unresolved versus resolved identity; first observation preservation; retry exhaustion dead letter; replay state transitions; duplicate replay; changed rules/evidence; and future polling eligibility.

**Minimum GREEN:** Persist filtered receipt/ledger/decision atomically after stable identity resolution. Reuse canonical failure contracts and generic failure tables while keeping Fed reason codes/source context specific. Replay through the same mapper/governance/persistence services; never fabricate missing publication evidence.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/replay.test.ts test/integration/fed-filter-decisions.test.ts test/integration/fed-replay.test.ts`

**Regression checks:** `pnpm exec vitest run test/integration/sec-replay.test.ts test/integration/sec-quarantine-replay.test.ts`

**Completion evidence:** Filtered transaction state and replay ledger prove idempotency, stable identity, earliest observation, governed reconsideration, and correct resolved/available states.

## 9. Stage 6 — Poll orchestration

### Task 18 — Compose Fed discovery adapters and bounded page reconciliation

**Objective:** Turn each configured RSS/calendar scope into Fed-specific discovered artifacts through one source-correct discovery contract.

**Design mapping:** Sections 3–6 and 8.

**Acceptance mapping:** FED-AC-01, FED-AC-04, FED-AC-07, FED-AC-13.

**Files:** Create `src/discovery.ts`, `test/discovery.test.ts`, and `test/contract/fed-discovery.contract.test.ts`.

**RED tests first:** Every configured source, cross-channel same artifact, calendar current/previous discovery-only bound, seven-day artifact eligibility independent of calendar range, metadata fetch only when necessary, RSS-sufficient acceptance after artifact-page 404, PDF/media non-fetch, and raw metadata references.

**Minimum GREEN:** Compose existing client/parsers/identity/time components into Fed `DiscoveryPort` adapters. Emit resolved stable identity evidence before downstream receipt persistence. Do not persist, schedule, or poll in this task.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/discovery.test.ts test/contract/fed-discovery.contract.test.ts`

**Regression checks:** `pnpm exec vitest run test/contract/sec-discovery.contract.test.ts packages/contracts`

**Completion evidence:** Contract output for every fixture class and proof that no discovery path fetches prohibited bodies or uses raw channel identity as the stable key.

### Task 19 — Implement Fed scope scheduling and checkpoint service

**Objective:** Select due independent scopes and safely coordinate leases, validators, checkpoints, and connector-wide access state.

**Design mapping:** Sections 3, 6–9.

**Acceptance mapping:** FED-AC-10, FED-AC-11, FED-AC-12.

**Files:** Create `src/scheduler.ts`, `test/scheduler.test.ts`; extend `fed-scheduler-store.ts` and integration tests.

**RED tests first:** Required/optional scope ordering, 60 seconds as target not guarantee, global budget deferral, no overlapping scope lease, stale lease, checkpoint envelopes, validators, circuit pause, endpoint-specific incident, Other failure isolation, and graceful lease release.

**Minimum GREEN:** Implement a Fed-specific scheduler over the existing stores/ports. Do not generalize SEC scheduling or introduce priority/adaptive behavior not required by the frozen design.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/scheduler.test.ts test/integration/fed-scheduler.test.ts`

**Regression checks:** `pnpm exec vitest run test/integration/sec-scheduler.test.ts test/integration/sec-checkpoints.test.ts`

**Completion evidence:** Deterministic fake-clock schedule and lease timeline with independent scope checkpoints.

### Task 20 — Implement durable mixed-snapshot poll orchestration

**Objective:** Compose the approved components without duplicating their behavior and advance checkpoints only after complete durable outcomes.

**Design mapping:** Sections 6–9.

**Acceptance mapping:** FED-AC-01, FED-AC-04–FED-AC-13.

**Files:** Create `src/poller.ts`, `test/poller.test.ts`, `test/integration/fed-poller.test.ts`, and `test/integration/fed-poller-recovery.test.ts`.

**RED tests first:** Mixed accepted/unchanged/versioned/filtered/quarantined entries; RSS/calendar competing discovery; lower-to-higher evidence version; per-artifact transactions; all-enumerable-outcomes checkpoint; structural corruption/no checkpoint; operational dead letter/no checkpoint; crash before completion/replay; 200 validators then conditional 304/no versions; 403 circuit; endpoint/artifact 404 distinction; Other scope isolation.

**Minimum GREEN:** Compose config/source → lease → HTTP/limiter/status policy → parser → identity/time/governance → bounded reconciliation → receipt/mapper/persistence → health/checkpoint. Do not duplicate parser, identity, time, governance, or HTTP rules in the poller.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/poller.test.ts test/integration/fed-poller.test.ts test/integration/fed-poller-recovery.test.ts`

**Regression checks:** `pnpm test:unit && pnpm test:integration && pnpm exec vitest run test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** Poll-run/checkpoint/count snapshots, crash-replay database state, conditional request log, and zero duplicate item/version results.

## 10. Stage 7 — CLI, replay, observability, and documentation

### Task 21 — Add the independent CLI and production composition root

**Objective:** Expose required operator commands through exactly one production pipeline.

**Design mapping:** Sections 6 and 10.

**Acceptance mapping:** FED-AC-14.

**Files:** Create `apps/worker/src/federal-reserve-composition.ts`, `federal-reserve-cli.ts`, and `test/integration/fed-cli.test.ts`; modify root `package.json` only to add the Fed command.

**RED tests first:** Subprocess `validate-config`, `poll-once`, `poll-once --scope`, `run` startup/shutdown, `replay-filtered`, `replay-quarantine`, `replay-dead-letter`, and `health`; enabled-scope requirement; documented exit codes; same poller instance/path for targeted and normal polling; signal lease release; health redaction.

**Minimum GREEN:** Wire one production composition root using existing ports and Fed-specific services. Add no debug polling path and no live default.

**Deterministic verification:** `pnpm exec vitest run test/integration/fed-cli.test.ts && pnpm federal-reserve validate-config --config config/federal-reserve/source-registry.example.json`

**Regression checks:** `pnpm exec vitest run test/integration/sec-cli.test.ts && pnpm typecheck && pnpm lint`

**Completion evidence:** Subprocess exit/output matrix and production-path identity proof; no request leaves fake transport.

### Task 22 — Complete replay, observability, documentation, and network guards

**Objective:** Make the connector operable and auditable while structurally excluding live access from normal workflows.

**Design mapping:** Sections 1, 9, 10, and 12.

**Acceptance mapping:** FED-AC-08, FED-AC-12, FED-AC-14, FED-AC-15.

**Files:** Create `src/observability.ts`, observability tests, `docs/connectors/federal-reserve.md`, `docs/connectors/federal-reserve-live-smoke-checklist.md`; modify `test/contract/no-live-ci.contract.test.ts` and test helpers as required.

**RED tests first:** Structured operational event schema, absence of prohibited scoring/content fields, replay counters, redacted health, package/CI source scan blocking live commands or `FEDERAL_RESERVE_LIVE_ENABLED`, and runtime guard rejecting live transport in normal tests.

**Minimum GREEN:** Emit request/poll/parse/identity/outcome/version/filter/quarantine/dead-letter/replay/checkpoint/health/circuit events only. Document sources, rights, identity, time, representations, governance, calendar bounds, failures, commands, exclusions, and an unexecuted opt-in live checklist.

**Deterministic verification:** `pnpm exec vitest run packages/connectors/government-official/federal-reserve/test/observability.test.ts test/integration/fed-replay.test.ts test/contract/no-live-ci.contract.test.ts && pnpm lint && pnpm typecheck`

**Regression checks:** `pnpm exec vitest run test/integration/sec-replay.test.ts test/contract/sec-connector.contract.test.ts test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`

**Completion evidence:** Event snapshots, replay idempotency, documentation checklist, and static/runtime proof that normal CI cannot perform live Fed access.

## 11. Stage 8 — Contract and deterministic acceptance suites

### Task 23 — Build the Fed connector contract suite and scope guard

**Objective:** Prove provider-neutral compatibility plus Fed-specific boundaries before the full acceptance suite.

**Design mapping:** Sections 1, 2, 6, 10, and 11.

**Acceptance mapping:** FED-AC-02, FED-AC-04, FED-AC-14, FED-AC-15.

**Files:** Create `test/contract/fed-connector.contract.test.ts`; extend `fed-discovery.contract.test.ts`, source/scope scan, and fixture manifest.

**RED tests first:** Canonical/provider separation, stable resolved key, representations outside canonical core, Source Registry scope, production CLI path, replay/health contracts, prohibited feature/source scan, and no universal-framework modules.

**Minimum GREEN:** Add contract assertions and manifest traceability only; fix missing implementation only within its owning earlier-stage component rather than adding acceptance-only behavior.

**Deterministic verification:** `pnpm test:contract && pnpm typecheck && pnpm lint`

**Regression checks:** `pnpm exec vitest run test/contract/sec-connector.contract.test.ts test/contract/sec-discovery.contract.test.ts test/contract/no-live-ci.contract.test.ts`

**Completion evidence:** Contract report maps assertions to FED-AC-02/04/14/15 and confirms existing SEC contracts remain green.

### Task 24 — Build the complete Step 4.2 acceptance suite

**Objective:** Prove FED-AC-01 through FED-AC-16 end to end from deterministic offline state.

**Design mapping:** Section 11 and all referenced source sections.

**Acceptance mapping:** FED-AC-01 through FED-AC-16.

**Files:** Create `test/acceptance/federal-reserve-step-4-2.acceptance.test.ts` and `test/fixtures/federal-reserve/acceptance-manifest.json`; update only missing deterministic helpers.

**RED tests first:** One named assertion group per acceptance ID covering approved scopes/exclusions; canonical separation; official ID/URL/discriminator identity; RSS/calendar and HTML/PDF convergence; concurrent inverted-order earliest receipt; time precedence/versioning; seven-day publication bootstrap; Other governance/replay; atomic mixed outcomes; crash/checkpoint/304; all Fed HTTP meanings; scope isolation; metadata-only retrieval; CLI/replay/observability; product-boundary scan; and SEC release regression.

**Minimum GREEN:** Assemble existing production components using fake transport, injected clock/randomness, real temporary SQLite, committed migrations, representative fixtures, and normal network guard. Do not weaken unit/integration behavior or add test-only production branches.

**Deterministic verification:** `pnpm test:acceptance && pnpm exec vitest run --coverage test/acceptance/federal-reserve-step-4-2.acceptance.test.ts`

**Regression checks:** `pnpm test:unit && pnpm test:integration && pnpm test:contract && pnpm exec vitest run test/acceptance/sec-edgar-step-4-1.acceptance.test.ts && pnpm verify`

**Completion evidence:** Acceptance manifest maps every FED-AC ID to named tests; complete offline test and coverage counts; SEC acceptance remains green.

## 12. Stage 9 — Deterministic release-candidate verification

### Task 25 — Verify a clean, offline release candidate and stop

**Objective:** Prove the complete Fed implementation and frozen SEC baseline from a clean tracked state and a nonexistent database, without live access.

**Design mapping:** Sections 11 and 12, Stage 9.

**Acceptance mapping:** FED-AC-01 through FED-AC-16, with FED-AC-16 as the release gate.

**Files:** Add only deterministic verification documentation/evidence if the repository convention requires it; do not add runtime capability.

**RED tests first:** Run the release sequence once before declaring readiness and treat any failure as RED. Explicitly assert the temporary database path does not exist, live guards are unset, all migrations are committed, all AC IDs appear in the manifest, and the tracked working tree is clean.

**Minimum GREEN:** Correct failures only in their owning task/stage. Do not add live access, relax source validation, modify the frozen design, or bypass SEC tests.

**Deterministic verification:** From the release-candidate commit and frozen lockfile:

```sh
test -z "${SEC_EDGAR_LIVE_ENABLED:-}"
test -z "${FEDERAL_RESERVE_LIVE_ENABLED:-}"
git diff --exit-code
git diff --cached --exit-code
git status --short --untracked-files=no
pnpm install --frozen-lockfile
FED_RC_DIR="$(mktemp -d)"
FED_RC_DB="$FED_RC_DIR/federal-reserve-rc.sqlite"
test ! -e "$FED_RC_DB"
pnpm db:migrate --database "$FED_RC_DB"
sqlite3 "$FED_RC_DB" 'PRAGMA foreign_key_check; PRAGMA integrity_check; SELECT version FROM schema_migrations ORDER BY version;'
rg -n 'FED-AC-(0[1-9]|1[0-6])' test/fixtures/federal-reserve/acceptance-manifest.json test/acceptance/federal-reserve-step-4-2.acceptance.test.ts
pnpm format:check
pnpm exec prettier --check apps/worker/src/federal-reserve-*.ts config/federal-reserve docs/connectors/federal-reserve*.md
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm test:contract
pnpm test:acceptance
pnpm exec vitest run --coverage
pnpm verify
git diff --check
git diff --exit-code
git diff --cached --exit-code
git status --short --untracked-files=no
```

**Regression checks:** The listed unit/integration/contract/acceptance/full-verify commands include the complete SEC FIRST-DEPLOYMENT READY suites. Also run the SEC acceptance test explicitly and report it separately: `pnpm exec vitest run test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`.

**Completion evidence:** Frozen dependency result; nonexistent-to-migrated database evidence; no foreign-key rows; integrity `ok`; expected migration versions; FED-AC-01–16 traceability; Fed and SEC suite counts; coverage; formatting/lint/TypeScript/full verify results; diff checks; clean tracked tree; confirmation that both live guards remained disabled.

**Mandatory stop:** Stage 9 completion does not authorize a Federal Reserve request. Report deterministic readiness and ask the project owner for separate approval before defining or executing a narrowly scoped live-smoke gate.

## 13. Stage gates and commit boundaries

| Stage                          | Tasks | Gate                                                  | Commit rule                                      |
| ------------------------------ | ----: | ----------------------------------------------------- | ------------------------------------------------ |
| 1 — Neutral prerequisite       |   1–2 | Complete SEC regression and acceptance green          | Mandatory separate refactor commit; no Fed files |
| 2 — Contracts/config/migration |   3–5 | Fed foundations green; migration from zero; SEC green | Focused Fed foundation commit                    |
| 3 — Parsing/identity/time      |  6–10 | All fixtures and pure translation tests green         | No HTTP/orchestration code                       |
| 4 — Access layer               | 11–13 | Offline client/status/health tests green              | Fed-specific policy only                         |
| 5 — Governance/persistence     | 14–17 | Atomic/replay/concurrency suites green                | No orchestration                                 |
| 6 — Poll orchestration         | 18–20 | Mixed snapshot/recovery/304 green                     | Compose proven components                        |
| 7 — Operations/docs            | 21–22 | CLI/replay/docs/network guard green                   | No live execution                                |
| 8 — Deterministic acceptance   | 23–24 | FED-AC-01–16 plus SEC acceptance green                | Acceptance-focused commit                        |
| 9 — Release candidate          |    25 | Clean database/repository verification green          | Evidence only; stop before live                  |

At every stage run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, the stage-specific tests, the complete already-green earlier-stage Fed tests, and the SEC acceptance suite. A stage may be committed only when all listed checks are green.

## 14. Final traceability matrix

| Criterion | Primary tasks       | Final proof                                           |
| --------- | ------------------- | ----------------------------------------------------- |
| FED-AC-01 | 4, 6, 14, 18, 20    | Tasks 23–25 scope and acceptance manifests            |
| FED-AC-02 | 3, 5, 10, 16        | Canonical separation contract and persistence tests   |
| FED-AC-03 | 3, 6, 8, 10, 15     | Identity vectors and acceptance                       |
| FED-AC-04 | 7–8, 15–16, 18, 20  | RSS/calendar and HTML/PDF convergence suites          |
| FED-AC-05 | 5, 8, 15, 20        | Stable-key uniqueness and inverted concurrency proof  |
| FED-AC-06 | 6–7, 9–10, 16       | Publication precedence/version tests                  |
| FED-AC-07 | 4, 7, 9, 18, 20     | Bootstrap, minutes, and year-boundary tests           |
| FED-AC-08 | 4, 14, 17, 22       | Ruleset filtering/reconsideration/replay              |
| FED-AC-09 | 5, 14–17, 20        | Atomic processing-outcome persistence                 |
| FED-AC-10 | 5, 13, 17, 19–20    | Checkpoint/crash/304/dead-letter acceptance           |
| FED-AC-11 | 1–2, 11–13, 19–20   | Limiter/retry/status/validator acceptance             |
| FED-AC-12 | 4, 12–13, 19–20, 22 | Scope-isolation and circuit tests                     |
| FED-AC-13 | 6–7, 11, 18         | Metadata-only retrieval fixtures and request logs     |
| FED-AC-14 | 17, 21–23           | CLI/replay/observability contracts                    |
| FED-AC-15 | 3, 10, 22–24        | Source/product-boundary scan                          |
| FED-AC-16 | 1–2, 5, 23–25       | Clean migration, full Fed matrix, full SEC regression |

## 15. Completion definition

Step 4.2 is deterministically release-candidate ready only when Task 25 passes from a clean tracked state and FED-AC-01 through FED-AC-16 are traceably green while the SEC EDGAR FIRST-DEPLOYMENT READY regression/acceptance state remains green.

No live Federal Reserve access, source addition, product feature, or implementation beyond the frozen design is part of this plan. A passing release candidate may request a separately approved, narrowly scoped live-smoke gate; it may not execute one.
