# SEC EDGAR Connector Step 4.1 — Implementation Plan

**Date:** 2026-08-12

**Status:** Completed and FIRST-DEPLOYMENT READY at operational acceptance commit `b6d0755`

**Implementation specification:** `docs/superpowers/specs/2026-08-12-sec-edgar-connector-design.md` at commit `6e8e1fa`

**Scope:** SEC EDGAR Step 4.1 only. No implementation code exists when this plan is created.

**Planning-skill note:** The approved brainstorming workflow prescribes a `writing-plans` skill, but that skill is not installed in this session. This document applies the required fallback directly: small test-first increments, exact file ownership, explicit verification checkpoints, and traceability to the approved design.

**Approved implementation clarification:** For the single discovery receipt keyed by `(source_id, CIK, accession_number)`, receipt identity is immutable but `first_observed_at` converges atomically to `min(existing_first_observed_at, candidate_observed_at)`. The value may move earlier when earlier observation evidence arrives and may never move later. This user-approved correction supersedes conflicting timestamp-immutability wording in design Section 5.2 and any earlier plan wording; all other approved design requirements remain unchanged.

**Approved Task 20 compatibility amendment:** The per-company snapshot's top-level CIK is the subject CIK; the accession prefix is the submitting/login CIK and may differ legitimately. Identity remains SEC namespace + subject CIK + accession. Official archive URLs use the subject archive-owner segment, the complete accession-without-hyphens directory, and a strictly contained safe SEC-relative primary-document path. Specific identity/path reason codes replace `INVALID_IDENTITY_OR_URL`. This is a compatibility correction to Tasks 6–9 and 18, not an architecture redesign.

## 1. Fixed implementation rules

1. The approved design is the source of truth. An implementation task may clarify code-level details but may not redesign a canonical, connector, storage, timing, failure, or operational contract.
2. If an actual incompatibility is found, stop the affected task. Record the observed evidence and impacted design clauses in `docs/superpowers/specs/2026-08-12-sec-edgar-connector-incompatibility.md`. Do not change the affected contract or schema until a design amendment is approved.
3. Every behavior begins with a failing deterministic test or is added alongside its deterministic test in the same increment.
4. Contracts and database migrations precede repositories; repositories precede SEC transport; transport and mapping precede orchestration; orchestration precedes the CLI.
5. Normal unit, integration, contract, and acceptance commands must make zero SEC network requests.
6. The live smoke run happens only after deterministic acceptance passes and is never added to normal CI.
7. Each increment must keep the tree type-safe and its targeted tests green before moving forward.
8. Do not add frontend, editorial, analysis, clustering, translation, ranking, sentiment, prediction, advice, or other-source work.

## 2. Planned implementation stack

- TypeScript on Node.js 24.
- pnpm workspace and lockfile.
- Vitest for deterministic unit, integration, contract, and acceptance tests.
- Zod for runtime validation of configuration and SEC transport payload boundaries.
- `better-sqlite3` behind repository/transaction ports for synchronous, explicit SQLite transactions and WAL configuration.
- Node's built-in `fetch` behind `HttpTransport`; tests use a fake transport and never monkey-patch global network behavior.
- `tsx` for the independently runnable TypeScript CLI.
- ESLint plus TypeScript-aware configuration and Prettier/check-only formatting.

The SQLite library remains an infrastructure choice. Canonical and connector contracts may not import it. If native dependency installation is unavailable in the target deployment, that is an infrastructure incompatibility to document before substituting another SQLite adapter; it is not permission to leak SQLite APIs into contracts.

## 3. Required repository shape

```text
/
├── apps/worker/src/sec-edgar-cli.ts
├── config/sec-edgar/
│   ├── cik-watchlist.example.json
│   └── filing-forms.json
├── docs/connectors/
│   ├── sec-edgar.md
│   └── sec-edgar-first-deployment-checklist.md
├── packages/contracts/src/
│   ├── failure-contracts.ts
│   ├── ingestion-ports.ts
│   ├── source-item.ts
│   └── index.ts
├── packages/connectors/government-official/sec-edgar/
│   ├── src/
│   │   ├── client.ts
│   │   ├── config.ts
│   │   ├── discovery.ts
│   │   ├── identity.ts
│   │   ├── mapper.ts
│   │   ├── parser.ts
│   │   ├── poller.ts
│   │   ├── retry.ts
│   │   ├── scheduler.ts
│   │   ├── types.ts
│   │   └── index.ts
│   └── test/
├── packages/infrastructure/src/sqlite/
│   ├── migrations/
│   │   └── 0001_sec_edgar_ingestion.sql
│   ├── database.ts
│   ├── migrate.ts
│   ├── rate-limiter.ts
│   ├── sec-ingestion-store.ts
│   ├── transaction.ts
│   └── index.ts
├── test/
│   ├── acceptance/sec-edgar-step-4-1.acceptance.test.ts
│   ├── contract/sec-connector.contract.test.ts
│   ├── fixtures/sec-edgar/
│   ├── helpers/no-network.ts
│   ├── integration/
│   └── setup/no-network.test.ts
└── package/workspace/TypeScript/lint configuration
```

Names may change only to satisfy an existing tool convention discovered during Task 1. Module ownership and dependency direction may not change.

## 4. Acceptance identifiers

The plan maps tasks to the formal design's Section 18 criteria:

| ID | Approved acceptance criterion |
|---|---|
| AC-01 | Poll a configured CIK through the official submissions endpoint contract. |
| AC-02 | Persist required canonical and SEC-specific records for every accepted filing. |
| AC-03 | Repeated and concurrent polling is idempotent. |
| AC-04 | Exactly one discovery receipt exists per source/CIK/accession and its timestamp converges atomically to the earliest successful contender observation. |
| AC-05 | Bootstrap uses a seven-day SEC-time window. |
| AC-06 | Exact configuration-driven form and amendment handling works. |
| AC-07 | Missing publication evidence never becomes retrieval-time publication. |
| AC-08 | `first_seen_at` preserves first system observation through concurrency and replay. |
| AC-09 | Rate limiting and retries pass deterministic tests. |
| AC-10 | Shared `429`, shared `403`, CIK-specific `404`, quarantine, dead letter, and replay work. |
| AC-11 | Filing atomicity and checkpoint recovery survive injected failures. |
| AC-12 | Representative issuer and filing-class fixtures pass. |
| AC-13 | Connector runs independently; targeted polling uses the production pipeline. |
| AC-14 | Future discovery/bulk strategies require no canonical or storage-contract changes. |
| AC-15 | No prohibited analysis or adjacent product behavior exists. |
| OR-01 | First-deployment readiness includes a documented opt-in live smoke run after deterministic acceptance. |

## 5. Implementation tasks

### Task 1 — Establish the workspace and deterministic test harness

**Design mapping:** Sections 13 and 15; fixed implementation rules 3–5.

**Acceptance mapping:** Foundation for AC-01 through AC-15.

**Files:** Root `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig*.json`, Vitest/ESLint/Prettier configuration, `.gitignore`, `test/helpers/no-network.ts`, `test/setup/no-network.test.ts`, and package manifests.

**Steps:**

1. Add a failing harness test that proves normal test setup replaces or rejects unapproved real network transport.
2. Add the minimal pnpm workspace and scripts: `typecheck`, `lint`, `format:check`, `test:unit`, `test:integration`, `test:contract`, `test:acceptance`, and `verify`.
3. Pin the Node and pnpm versions and dependencies.
4. Configure separate deterministic test projects while excluding any live-smoke path.
5. Make the harness test pass and document how the bundled Node runtime is resolved when `node` is not globally available.

**Checkpoint:**

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm exec vitest run test/setup/no-network.test.ts
```

Expected: clean install; no production module yet; the test proves ordinary tests cannot reach SEC.

### Task 2 — Materialize canonical contracts and provider-neutral ports

**Design mapping:** Sections 1, 3, 4.5, 5, 6, and 7.

**Acceptance mapping:** AC-02, AC-07, AC-08, AC-14, AC-15.

**Files:** `packages/contracts/src/source-item.ts`, `ingestion-ports.ts`, `failure-contracts.ts`, `index.ts`, and colocated tests.

**Steps:**

1. Write type/contract tests for `SourceItem`, `SourceItemVersion`, `SourceItemObservation`, time precision/origin, rights reference, provider-neutral discovered filing, checkpoint envelope, quarantine, dead-letter, and replay identity.
2. Define immutable value shapes and port interfaces without SEC or SQLite imports.
3. Represent `original_language`, `updated_at`, and `effective_at` as nullable with explicit provenance fields where applicable.
4. Ensure the canonical model has no analysis, sentiment, prediction, importance, recommendation, ticker-identity, or provider-payload fields.
5. Add a compile-time dependency test or lint boundary preventing contracts from importing connector/infrastructure packages.

**Checkpoint:**

```sh
pnpm exec vitest run packages/contracts
pnpm typecheck
pnpm lint
```

Expected: canonical contracts compile independently and AC-15's prohibited-field check passes.

### Task 3 — Add the initial SQLite migration and migration runner

**Design mapping:** Sections 4.4, 5.2, and 11.

**Acceptance mapping:** AC-02, AC-04, AC-08, AC-11, AC-14.

**Files:** `packages/infrastructure/src/sqlite/migrations/0001_sec_edgar_ingestion.sql`, `database.ts`, `migrate.ts`, `transaction.ts`, migration integration tests.

**Steps:**

1. Write failing migration tests using a new temporary database per test.
2. Create all Section 11 tables, foreign keys, unique constraints, state checks, and indexes.
3. Enforce the unique discovery-receipt identity `(source_id, cik, accession_number)` and the accession-ledger key at database level; permit only an atomic move to an earlier `first_observed_at`, never a later one.
4. Enforce one SEC metadata record per item version and prevent ledger success without a canonical item.
5. Configure foreign keys, WAL mode, bounded busy timeout, migration version tracking, and safe repeated migration execution.
6. Prove checkpoint rows can reference only completed poll runs.
7. Expose a deterministic `db:migrate --database <path>` command that creates a nonexistent SQLite database and applies only committed migrations from version zero.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sqlite-migrations.test.ts
pnpm typecheck
```

Expected: migrations are idempotent; integrity checks return no violations and `ok`.

### Task 4 — Implement discovery receipts and atomic earliest-observation convergence

**Design mapping:** Section 5.2 and Section 11 invariants.

**Acceptance mapping:** AC-03, AC-04, AC-08.

**Files:** `sec-ingestion-store.ts`, `test/integration/sec-discovery-receipts.test.ts`, test database helpers.

**Steps:**

1. Write failing sequential tests proving `stored_first_observed_at = min(existing_first_observed_at, candidate_observed_at)` and proving later candidates can never move the value forward.
2. Write a deliberately inverted concurrency test in which the later-observing worker commits first and the earlier-observing worker commits second.
3. Implement one atomic upsert under the database uniqueness constraint that inserts a new receipt or updates only `first_observed_at` to the earlier of the stored and candidate UTC instants, returning the stored row from the same database statement/transaction.
4. Return the authoritative stored receipt as of that transaction. Do not assume a worker can know about an earlier contender that commits afterward.
5. Prove concurrent workers converge on exactly one row containing the earliest timestamp presented by any successful contender, regardless of observation order or commit order.
6. Prove receipt key/evidence identity is immutable and no API can move `first_observed_at` later.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-discovery-receipts.test.ts
pnpm exec vitest run test/integration/sqlite-migrations.test.ts
```

Expected: row count is exactly one under concurrency; the inverted commit-order case stores the earlier observation; later evidence never advances the timestamp.

### Task 5 — Implement configuration validation

**Design mapping:** Sections 4.2, 4.3, 8, and 8.1.

**Acceptance mapping:** AC-05, AC-06, AC-13.

**Files:** `packages/connectors/.../sec-edgar/src/config.ts`, config fixtures/tests, `config/sec-edgar/cik-watchlist.example.json`, `filing-forms.json`.

**Steps:**

1. Write table-driven tests for valid/invalid CIKs, duplicates, disabled entries, bootstrap overrides, exact forms, empty allowlist, rate bounds, timeout/retry values, SQLite path, governance/rights references, and identifying User-Agent.
2. Implement normalized ten-digit CIK values and exact trimmed/uppercased/deduplicated forms.
3. Reject placeholder or contact-free User-Agent values and unsafe numeric settings.
4. Preserve per-CIK target polling overrides without promising cadence.
5. Add configuration fingerprints for allowlist reconsideration and audit.

**Checkpoint:**

```sh
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/config.test.ts
pnpm typecheck
```

Expected: the approved defaults validate; every fail-closed case has a machine-readable error.

### Task 6 — Implement identity and official URL construction

**Design mapping:** Sections 5.1 and 6.3.

**Acceptance mapping:** AC-03, AC-12, AC-14.

**Files:** `identity.ts`, identity/URL fixture tests.

**Steps:**

1. Write fixed-vector tests for SHA-256 identity from source namespace, normalized subject CIK, and official accession, including a valid third-party submitting-CIK mismatch.
2. Prove retrieval time, form, URL, ticker, and mutable metadata do not affect identity.
3. Implement official archive URL construction from subject archive owner + complete accession directory + safe SEC-relative primary-document path.
4. Reject invalid accession syntax, invalid subject CIK, unsafe relative paths, traversal, query, fragment, backslash/encoded escape material, foreign host material, and final URL containment failures with specific reason codes.
5. Add a mock future discovery strategy test proving identical identity output.

**Checkpoint:**

```sh
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/identity.test.ts
pnpm typecheck
```

Expected: fixed vectors and all path-safety cases pass.

### Task 7 — Parse SEC submissions snapshots and isolate malformed rows

**Design mapping:** Sections 4.1, 9.4, and 10.

**Acceptance mapping:** AC-01, AC-10, AC-12.

**Files:** `types.ts`, `parser.ts`, parser tests, representative rights-safe fixtures under `test/fixtures/sec-edgar/`.

**Steps:**

1. Add representative official-shape fixtures for domestic, foreign, registration, proxy, beneficial-ownership, Forms 3/4/5 with safe relative primary-document paths, and a third-party submitter whose accession prefix differs from the subject CIK.
2. Write tests for expected root, root CIK/name, required recent arrays, compatible lengths, optional SEC fields, and record enumeration.
3. Implement snapshot validation and typed row construction by aligned array index.
4. Distinguish isolatable row failure from non-enumerable snapshot corruption.
5. Preserve safe raw-row and response fingerprints without copying the whole response per item.

**Checkpoint:**

```sh
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/parser.test.ts
pnpm exec vitest run --coverage packages/connectors/government-official/sec-edgar/test/parser.test.ts
```

Expected: all representative and malformed fixtures resolve to explicit typed outcomes; no network is used.

### Task 8 — Implement exact form filtering and bootstrap eligibility

**Design mapping:** Sections 4.2 and 4.3.

**Acceptance mapping:** AC-05, AC-06, AC-07.

**Files:** `discovery.ts` or a focused `eligibility.ts`, tests for forms/bootstrap boundaries.

**Steps:**

1. Write exact comparison tests showing base forms exclude `/A` amendments.
2. Prove configured amendments work with no code path change.
3. Implement seven-calendar-day bootstrap eligibility using valid acceptance time first and filing date second.
4. Test exact inclusive/exclusive boundary behavior in UTC with date precision preserved.
5. Prove old filings retrieved today remain ineligible and missing SEC time evidence goes to quarantine.
6. Generate and persist `filtered_form` decisions with allowlist fingerprint for later reconsideration.

**Checkpoint:**

```sh
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/eligibility.test.ts
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/forms.test.ts
```

Expected: AC-05 through AC-07 pass without using `retrieved_at` in eligibility.

### Task 9 — Map SEC rows into canonical and SEC-specific records

**Design mapping:** Sections 6, 7, and 12.

**Acceptance mapping:** AC-02, AC-07, AC-08, AC-12, AC-15.

**Files:** `mapper.ts`, canonical mapping tests.

**Steps:**

1. Write tests for every approved canonical field and every retained SEC metadata field.
2. Map valid `acceptanceDateTime` as the preferred official publication proxy with `sec_acceptance_datetime`, never exact dissemination time.
3. Map valid filing date only as day precision with `sec_filing_date`; never invent a time of day.
4. Keep language, `updated_at`, and `effective_at` null under Step 4.1; never derive effectiveness from `reportDate`.
5. Use the receipt's atomically converged earliest `first_observed_at` for `first_seen_at` and response receipt time for `retrieved_at`.
6. Generate only the approved factual navigation label and mark its origin explicitly.
7. Keep ticker/issuer data as entity evidence and SEC metadata, not canonical identity.
8. Produce stable content and URL fingerprints.

**Checkpoint:**

```sh
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/mapper.test.ts
pnpm exec vitest run packages/contracts
pnpm typecheck
```

Expected: mapping snapshots prove canonical/provider separation and all time-provenance safeguards.

### Task 10 — Implement filing transactions, ledger decisions, versions, and quarantine

**Design mapping:** Sections 4.4, 10, 11, and 12.

**Acceptance mapping:** AC-02, AC-03, AC-04, AC-08, AC-10, AC-11.

**Files:** `sec-ingestion-store.ts`, `transaction.ts`, filing-persistence integration tests.

**Steps:**

1. Write failure-injection tests for every point in accepted and quarantined filing transactions.
2. Implement atomic accepted persistence: item, version, observation, SEC metadata, ledger, entity evidence, rights reference. Canonical `first_seen_at` uses `min(existing_first_seen_at, converged_receipt_first_observed_at)` so a later-arriving earlier receipt can reconcile the canonical item earlier but never later.
3. Implement atomic quarantine persistence with stable identity when derivable and replay information.
4. Implement unchanged behavior without a duplicate item or version.
5. Implement changed stable fingerprint behavior with a new observation/version and null `updated_at` unless trustworthy evidence exists.
6. Implement filtered-ledger reconsideration after allowlist fingerprint change.
7. Prove replay reuses identity and receipt evidence, and prove an earlier receipt committed after initial canonical persistence moves canonical `first_seen_at` earlier without creating a new item or moving the timestamp later.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-filing-persistence.test.ts
pnpm exec vitest run test/integration/sec-quarantine-replay.test.ts
```

Expected: injected failures leave no partial filing state; repeated/replayed items remain singular; receipt and canonical first-seen timestamps converge monotonically to the earliest successful observation evidence.

### Task 11 — Implement the persisted shared rate limiter

**Design mapping:** Sections 8, 9.1, and 9.2.

**Acceptance mapping:** AC-09, AC-10.

**Files:** `packages/infrastructure/src/sqlite/rate-limiter.ts`, deterministic integration tests.

**Steps:**

1. Write fake-clock tests for two requests/second, burst one, deferred acquisition, restart persistence, and cross-process contention.
2. Implement a SQLite-coordinated next-permitted-request schedule behind `RateLimiter`.
3. Apply one budget across both approved SEC hostnames and all attempts.
4. Persist a shared `pause_until` that a restart cannot bypass.
5. Reject runtime rates above the active project/registry safety ceiling.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-rate-limiter.test.ts
pnpm typecheck
```

Expected: deterministic timelines prove pacing, no burst above one, and shared pause behavior.

### Task 12 — Implement retry policy, HTTP client, and circuit breaker

**Design mapping:** Sections 9.1, 9.4, and 9.5.

**Acceptance mapping:** AC-01, AC-09, AC-10.

**Files:** `retry.ts`, `client.ts`, fake transport, client/retry tests.

**Steps:**

1. Write deterministic tests for full-jitter bounds, four total attempts, timeout, approved redirects, status classification, transport errors, and conditional-request header emission.
2. Implement the injected `HttpTransport` client with required identifying User-Agent, compression, timeout, and content-type validation.
3. Consume rate-limiter capacity before every initial or retry attempt.
4. Parse both `Retry-After` formats; persist shared pause for `429` and applicable `503`.
5. Trip a shared connector circuit breaker on `403` and stop aggressive requests across CIKs/endpoints.
6. Return a CIK source/configuration incident for submissions `404`, with no filing quarantine output.
7. Dead-letter a snapshot after four exhausted attempts while leaving future polls eligible absent a separate health pause.
8. Enforce approved SEC HTTPS redirect domains and limit.
9. Given persisted ETag and Last-Modified values, prove a subsequent request emits `If-None-Match` and `If-Modified-Since` respectively; prove either validator can be used independently when only one exists.

**Checkpoint:**

```sh
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/retry.test.ts
pnpm exec vitest run packages/connectors/government-official/sec-edgar/test/client.test.ts
pnpm exec vitest run test/integration/sec-rate-limiter.test.ts
```

Expected: all status and retry timelines are deterministic; fake transport records required headers; no network is used.

### Task 13 — Implement per-CIK scheduling, leases, health, and checkpoints

**Design mapping:** Sections 4.1, 4.4, 4.5, 9.2, and 9.3.

**Acceptance mapping:** AC-03, AC-10, AC-11, AC-14.

**Files:** `scheduler.ts`, checkpoint/health repository methods, scheduler integration tests.

**Steps:**

1. Write fake-clock tests showing 60 seconds is a target and due CIKs may be deferred by the shared budget.
2. Implement fair due-CIK selection, small deterministic schedule jitter, per-CIK leases, and stale-lease recovery.
3. Persist last attempt, last HTTP success, last complete snapshot, bootstrap status, ETag/Last-Modified validators, consecutive failures, next target, and health.
4. Implement CIK-specific unhealthy/paused state for endpoint `404` and shared pause state for `403`.
5. Implement the strategy-versioned checkpoint envelope.
6. Prove a dead-lettered run does not independently disable later due polling.
7. Add a mock priority/adaptive selector proving schedulers can change without connector/storage contract changes.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-scheduler.test.ts
pnpm exec vitest run test/integration/sec-checkpoints.test.ts
```

Expected: no overlapping lease for one CIK; health and future-poll behavior match the approved failure policy.

### Task 14 — Compose the per-CIK submissions discovery adapter

**Design mapping:** Sections 2, 3, 4.1, and 4.5.

**Acceptance mapping:** AC-01, AC-05, AC-06, AC-12, AC-14.

**Files:** `discovery.ts`, discovery contract tests.

**Steps:**

1. Write a provider-neutral discovery contract test using official-shape fixtures.
2. Implement `per_cik_submissions` retrieval of `filings.recent` through the approved client.
3. Emit the common `SecDiscoveredFiling` envelope with identity, issuer, publication-time, retrieval, strategy, and raw-reference evidence.
4. Preserve historical-file references for future explicit backfill without fetching them.
5. Add a fake recent-filings/bulk producer in tests proving both can satisfy the same discovery contract without canonical/storage changes.

**Checkpoint:**

```sh
pnpm exec vitest run test/contract/sec-discovery.contract.test.ts
pnpm typecheck
```

Expected: per-CIK discovery passes the neutral contract; extension proof compiles without schema changes.

### Task 15 — Implement snapshot poll orchestration and durable completion

**Design mapping:** Sections 4.1, 4.4, 9, and 10.

**Acceptance mapping:** AC-01 through AC-12, AC-14.

**Files:** `poller.ts`, orchestration integration tests.

**Steps:**

1. Write end-to-end-in-process tests for a mixed snapshot: accepted, unchanged, changed, filtered, and quarantined rows.
2. Compose source validation, lease, rate limiter, client, parser, eligibility, receipt, mapper, repositories, and health ports.
3. Process filings with filing-level transactions rather than one snapshot transaction.
4. Persist filtered counts and quarantine outcomes as durable poll results.
5. Atomically mark the poll complete and advance checkpoint only after every enumerable row has a durable outcome.
6. Prove crash before final completion replays safely with no duplicate item/version.
7. Prove non-enumerable schema quarantine and dead-lettered operational failure do not advance checkpoint.
8. Prove an initial `200` persists ETag and/or Last-Modified, the subsequent poll emits the corresponding conditional headers, and a valid resulting `304` completes the poll/checkpoint without creating filing observations or versions.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-poller.test.ts
pnpm exec vitest run test/integration/sec-poller-recovery.test.ts
```

Expected: all durable-outcome and recovery paths match the design; test transport makes no external requests.

### Task 16 — Add independent CLI commands using one production pipeline

**Design mapping:** Section 14.

**Acceptance mapping:** AC-01, AC-10, AC-13.

**Files:** `apps/worker/src/sec-edgar-cli.ts`, CLI tests, package scripts.

**Steps:**

1. Write subprocess tests for `validate-config`, `poll-once`, `poll-once --cik`, `run` startup/shutdown, replay commands, and `health`.
2. Build one composition root for repositories, limiter, client, discovery adapter, mapper, and poller.
3. Ensure targeted polling requires an enabled configured CIK and uses the same composition root and behavior as normal polling.
4. Return documented exit codes for success, validation failure, partial/quarantined result, circuit-open state, and operational failure.
5. Implement graceful signal handling and per-CIK lease release.
6. Ensure health output does not expose the full User-Agent contact or sensitive paths unnecessarily.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-cli.test.ts
pnpm sec-edgar validate-config --config test/fixtures/sec-edgar/config/valid
pnpm sec-edgar health --config test/fixtures/sec-edgar/config/valid
```

Expected: targeted and untargeted commands resolve to the same tested poller; no SEC request occurs with fake-test configuration.

### Task 17 — Add replay, structured observability, and connector documentation

**Design mapping:** Sections 10, 14, and 17.

**Acceptance mapping:** AC-08, AC-10, AC-13, AC-15, OR-01 preparation.

**Files:** replay application methods, logging/metrics contracts as needed, `docs/connectors/sec-edgar.md`, first-deployment checklist, `test/contract/no-live-ci.contract.test.ts`.

**Steps:**

1. Add deterministic replay tests for item and snapshot quarantine plus dead-letter jobs.
2. Emit structured poll/request/filing outcome events and approved health counters without analysis or materiality signals.
3. Document endpoints, mapping, SEC-specific metadata, timing caveats, forms/amendments, bootstrap, Fair Access, retries, failures, commands, and V1 exclusions.
4. Document the live-smoke prerequisite, environment isolation, small CIK set, expected evidence, and cleanup/retention behavior.
5. Add a deterministic contract test that inspects package scripts and any normal CI workflow definitions and fails if they invoke the opt-in live smoke command or enable its environment guard.

**Checkpoint:**

```sh
pnpm exec vitest run test/integration/sec-replay.test.ts
pnpm exec vitest run test/contract/no-live-ci.contract.test.ts
pnpm lint
pnpm typecheck
```

Expected: replay is idempotent; docs cover every Section 17 deliverable; no normal CI command enables live access.

### Task 18 — Build shared connector contract and Step 4.1 acceptance suites

**Design mapping:** Sections 15 and 18.

**Acceptance mapping:** AC-01 through AC-15.

**Files:** `test/contract/sec-connector.contract.test.ts`, `test/acceptance/sec-edgar-step-4-1.acceptance.test.ts`, fixture manifest.

**Steps:**

1. Create a shared provider-neutral connector compliance suite covering active configuration, canonical/provider separation, stable identity, time provenance, rights snapshot, error classification, health, replay, and no prohibited fields.
2. Create the complete Step 4.1 acceptance suite using fake transport, real SQLite temporary databases, injected clock/randomness, and representative fixtures.
3. Trace every assertion group to AC-01 through AC-15 in test names or a manifest.
4. Run duplicate and concurrent polls—including inverted observation/commit order—crash/failure injection, conditional validator/`304` flow, circuit breaker, CIK `404`, `429`, malformed data, exact amendments, seven-day bootstrap, subject/submitting CIK mismatch, safe SEC-relative primary-document paths, specific reason codes, and future-strategy substitution.
5. Add a source scan preventing accidental analysis/translation/clustering/other-source modules in this increment.

**Checkpoint:**

```sh
pnpm test:contract
pnpm test:acceptance
pnpm verify
```

Expected: all deterministic criteria pass with the network guard enabled.

### Task 19 — Deterministic release-candidate acceptance checkpoint

**Design mapping:** Section 18 automated acceptance.

**Acceptance mapping:** AC-01 through AC-15.

**Steps:**

1. Start from a clean checkout with no local database or generated test state.
2. Install only from the committed lockfile.
3. Create a new temporary directory, assert that its release-candidate SQLite path does not exist, then create and migrate that empty database from version zero using only the committed migration command.
4. Run foreign-key, integrity, and schema-version assertions against the newly created database before any deterministic acceptance suite runs.
5. Run formatting, lint, typecheck, unit, integration, contract, acceptance, migration-integrity, and clean-tree checks.
6. Save the command versions, zero-state migration result, and acceptance output as release-candidate evidence.
7. Do not proceed to live smoke if migration-from-zero or any deterministic check fails.

**Complete deterministic verification:**

```sh
pnpm install --frozen-lockfile
SEC_RC_DIR="$(mktemp -d)"
SEC_RC_DB="$SEC_RC_DIR/sec-edgar-rc.sqlite"
test ! -e "$SEC_RC_DB"
pnpm db:migrate --database "$SEC_RC_DB"
sqlite3 "$SEC_RC_DB" 'PRAGMA foreign_key_check; PRAGMA integrity_check; SELECT version FROM schema_migrations ORDER BY version;'
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm test:contract
pnpm test:acceptance
pnpm verify
git diff --check
git status --short
```

Expected: the previously nonexistent database is created solely from committed migrations, foreign-key check emits no rows, integrity check emits `ok`, the expected migration version is present, and every later command succeeds. No test contacts SEC; only explicitly documented generated evidence, if any, may remain untracked.

### Task 20 — Opt-in live SEC smoke gate for first deployment

**Design mapping:** Section 16 and Section 18 operational readiness.

**Acceptance mapping:** OR-01 after AC-01 through AC-15 pass.

**Prerequisites:** Task 19 is green; an identifying operational User-Agent is configured; a dedicated temporary/staging SQLite database and a very small approved watchlist exist; operator has network authorization.

**Steps:**

1. Validate the live configuration without network access.
2. Select one or at most a few configured real CIKs; record selection and purpose in the deployment checklist.
3. Run targeted `poll-once --cik` through the normal production pipeline and conservative two-per-second limiter.
4. Inspect exit status, health, poll run, checkpoint, canonical item, SEC metadata, discovery receipt, ledger, observation/version, and quarantine/dead-letter state.
5. Poll the same CIK again and confirm idempotency.
6. Record timestamp, connector commit, redacted User-Agent identity, CIKs, rate configuration, result, and reviewer in the deployment checklist/evidence system.
7. Never add this command to normal CI or make live SEC availability a deterministic acceptance dependency.

**Operator commands:**

```sh
SEC_EDGAR_USER_AGENT='US Market News <real-operations-contact>' \
  pnpm sec-edgar validate-config --config <live-smoke-config>

SEC_EDGAR_USER_AGENT='US Market News <real-operations-contact>' \
  pnpm sec-edgar poll-once --config <live-smoke-config> --cik <configured-CIK>

SEC_EDGAR_USER_AGENT='US Market News <real-operations-contact>' \
  pnpm sec-edgar health --config <live-smoke-config>
```

Expected: at least one successful documented real-SEC poll through the same production path, normal limiter, and persistence; a second poll creates no duplicate item/version. Any live failure is diagnosed separately and does not weaken deterministic tests or Fair Access controls.

## 6. Stage checkpoints and suggested commits

Each stage is independently reviewable and should end with a focused commit after its checkpoint passes:

| Stage | Tasks | Suggested commit outcome |
|---|---|---|
| A — Toolchain and contracts | 1–2 | Workspace, network guard, canonical contracts, and ports |
| B — Schema and persistence foundations | 3–4 | Migration, constraints, transactions, unique receipt with atomic earliest-time convergence |
| C — Pure SEC translation | 5–9 | Configuration, identity, parsing, eligibility, and mapping |
| D — Durable ingestion behavior | 10–13 | Ledger/version/quarantine, limiter, HTTP/retry, scheduler/checkpoints |
| E — Orchestration and operation | 14–17 | Discovery adapter, poller, CLI, replay, observability, docs |
| F — Deterministic acceptance | 18–19 | Contract/acceptance suites and clean release-candidate verification |
| G — Deployment readiness | 20 | Separately documented opt-in live smoke evidence |

Do not combine a failing stage with unrelated cleanup. If a task exposes a design incompatibility, stop only the affected path, document it, and keep already-valid independent stages intact.

## 7. Final traceability matrix

| Criterion | Primary implementing tasks | Final proof |
|---|---|---|
| AC-01 | 7, 12, 14–16 | Contract and acceptance suites |
| AC-02 | 2, 3, 9, 10 | Mapping plus atomic persistence tests |
| AC-03 | 4, 6, 10, 13, 15 | Duplicate/concurrent poll acceptance |
| AC-04 | 3–4 | Database uniqueness plus inverted commit-order minimum-timestamp test |
| AC-05 | 5, 8, 15 | Bootstrap boundary acceptance |
| AC-06 | 5, 8, 10 | Exact-form/amendment and reconsideration tests |
| AC-07 | 2, 8–9 | Time-provenance and missing-time quarantine tests |
| AC-08 | 4, 9–10, 17 | Concurrent observation and replay tests |
| AC-09 | 11–12, 15 | Fake-clock limiter/retry and conditional-request/`304` acceptance |
| AC-10 | 10–13, 15, 17 | `429`/`403`/`404`/failure/replay acceptance |
| AC-11 | 3, 10, 13, 15 | Failure injection and checkpoint recovery |
| AC-12 | 6–9, 14, 18 | Representative fixture manifest, third-party submitter/relative-path fixtures, and acceptance |
| AC-13 | 16–17 | CLI subprocess tests and targeted-pipeline proof |
| AC-14 | 2, 6, 13–14 | Mock strategy substitution with no schema change |
| AC-15 | 2, 9, 17–18 | Contract/source scan and scope review |
| OR-01 | 17, 20 | Documented post-acceptance opt-in live smoke |

## 8. Completion definition

Step 4.1 implementation is deterministically complete only when Task 19 passes from a clean checkout and all AC-01 through AC-15 are traceably green. It is operationally ready for first deployment only after Task 20 also records a successful opt-in live smoke run.

No live test failure authorizes weakening the approved identity, timestamp, Fair Access, atomicity, failure, replay, or canonical-boundary design. No adjacent product work is included in this plan.
