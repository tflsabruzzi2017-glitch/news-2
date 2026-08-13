# SEC EDGAR Connector — Approved Design

**Date:** 2026-08-12

**Status:** Approved; amended 2026-08-13 for subject/submitting CIK and archive-path compatibility

**Implementation status:** Deterministic implementation complete through Stage F; amended live-smoke compatibility fix pending approval

## 1. Objective and scope

Build the first V1 source connector: a production-oriented, independently runnable SEC EDGAR ingestion connector that polls a configurable CIK watchlist and emits the canonical source contracts defined in `NEWS_SOURCES.md`.

The connector uses only official SEC endpoints and documentation. SEC submissions data is its primary structured ingestion path. It preserves SEC provenance, provides deterministic identity and idempotent incremental polling, respects SEC Fair Access, and routes malformed or exhausted work to replayable quarantine or dead-letter workflows.

This connector does not download or interpret filing bodies or exhibits. It does not analyze, summarize, translate, rank, score importance, calculate sentiment, predict outcomes, or generate investment conclusions or recommendations. It does not implement other sources, event clustering, editorial processing, or frontend behavior.

No incompatibility has been found between SEC submissions data and the existing canonical `SourceItem`, `SourceItemObservation`, `SourceItemVersion`, time, rights, entity-evidence, quarantine, or dead-letter contracts. This design materializes those contracts for the first connector without redesigning them.

## 2. Approved approach

Step 4.1 uses **per-CIK submissions polling with a persistent accession ledger**.

For every enabled CIK, the connector retrieves:

```text
https://data.sec.gov/submissions/CIK##########.json
```

The CIK in the URL is digits-only and zero-padded to ten characters. Normal polling consumes `filings.recent`. Historical submission files referenced by the response are reserved for a later explicit backfill capability.

The top-level CIK is the subject/issuer CIK for the company submissions snapshot. The first ten accession digits identify the submitting/login CIK and may identify the subject or a third-party filing agent. A valid mismatch is provenance, not an error. The canonical filing URL is constructed from validated SEC components:

```text
https://www.sec.gov/Archives/edgar/data/
{subject_cik_without_leading_zeroes}/
{accession_without_hyphens}/
{primary_document}
```

The archive owner segment uses the subject CIK, while the accession directory uses the complete accession with hyphens removed and therefore retains its submitting-CIK prefix. `primary_document` may be a strictly validated SEC-relative path inside that accession directory.

This approach was selected over recent-filings-first discovery and per-CIK polling plus nightly bulk reconciliation. Those strategies can be added later behind a discovery port, but V1 avoids their additional operational complexity.

Official references:

- [SEC EDGAR Application Programming Interfaces](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)
- [SEC Accessing EDGAR Data](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)
- [SEC Developer Resources](https://www.sec.gov/about/developer-resources)

## 3. Architecture and boundaries

```text
Configurable CIK watchlist ─┐
Approved Source Registry ───┴─> Poll scheduler
                                  |
                                  v
                         FilingDiscoveryPort
                                  |
                                  v
                    Fair-access SEC HTTP client
                                  |
                                  v
                   Schema validator / row parser
                                  |
                                  v
                     Exact filing-form filter
                                  |
                                  v
              Discovery receipt + accession ledger
                                  |
                                  v
             Canonical mapper and provenance gate
                         /                 \
                        v                   v
              canonical storage      quarantine/dead letter
                                  |
                                  v
                     per-CIK checkpoint state
```

The connector depends on explicit ports rather than directly coupling core behavior to SQLite:

- `FilingDiscoveryPort`
- `SourceItemRepository`
- `AccessionLedger`
- `CheckpointRepository`
- `QuarantineRepository`
- `DeadLetterRepository`
- `Clock`
- `RateLimiter`
- `HttpTransport`

SQLite is the Step 4.1 implementation of the storage and coordinated-limiter ports. Tests may replace each port with an in-memory deterministic implementation.

The adapter only translates approved SEC delivery records into canonical contracts and entity evidence. It cannot determine editorial eligibility, materiality, ranking, translation, clustering, sentiment, advice, or publication.

## 4. Step 4.1 incremental-ingestion strategy

### 4.1 Polling cycle

Each polling cycle:

1. Loads and validates the active SEC source, endpoint, governance, rights, CIK-watchlist, and exact-form configuration.
2. Selects due CIKs under the shared SEC request budget. The 60-second default is a target for a small watchlist, not a guaranteed per-CIK cadence; due work may be deferred.
3. Acquires a per-CIK lease so two workers cannot process the same CIK snapshot concurrently.
4. Applies the shared SEC rate limiter before every HTTP attempt, including retries.
5. Retrieves the current submissions document, optionally using server-provided ETag or Last-Modified validators.
6. Validates the root document and the compatible lengths of the `filings.recent` arrays needed to enumerate rows safely.
7. Constructs a typed SEC filing row for every enumerable index.
8. Normalizes and exactly compares its form against the configured allowlist.
9. Establishes deterministic identity when CIK and accession are valid, and conflict-safely records first discovery.
10. Consults the accession ledger:
    - unseen identity: validates and maps the filing;
    - seen identity with the same stable fingerprint: records the durable unchanged outcome without another item or version;
    - seen identity with changed stable metadata: creates a new observation and `SourceItemVersion`;
    - conflicting identity or incomplete provenance: quarantines the row.
11. Commits each eligible or quarantined filing atomically at filing scope.
12. Counts exact-form filtered rows durably.
13. After every enumerable row reaches a durable accepted, unchanged, filtered, or quarantined outcome, completes the poll run and advances the CIK checkpoint in one short transaction.

SEC does not provide a per-CIK delta cursor, so Step 4.1 still retrieves the current submissions snapshot. Incrementality means that prior accessions do not become duplicate items or versions and that recovery does not require destructive full reprocessing.

### 4.2 Bootstrap

The default initial bootstrap window is seven calendar days. Configuration may instead provide an explicit `bootstrapSince` boundary. A future command may provide an explicit historical-backfill mode.

Bootstrap eligibility uses only trustworthy SEC-origin publication timing:

1. valid `acceptanceDateTime`, when present; otherwise
2. valid `filingDate` at day precision.

`retrieved_at` and `first_seen_at` never determine bootstrap eligibility. A filing outside the window cannot appear newly publishable merely because it was retrieved today. A record with no trustworthy SEC publication timing is quarantined rather than bootstrapped using a system timestamp.

### 4.3 Filing-form selection and amendments

The filing-form allowlist is external configuration, not source code. The supplied initial configuration contains exact values:

```text
8-K
10-K
10-Q
6-K
20-F
S-1
S-3
DEF 14A
SC 13D
SC 13G
3
4
5
```

Values are trimmed, uppercased, and deduplicated before exact comparison. Base forms do not imply amendments: `8-K/A` does not match `8-K`, and `SC 13D/A` does not match `SC 13D`. Any amendment or new form can be activated by adding its exact SEC form value without a code or schema change.

A well-formed disallowed form is recorded as `filtered_form`, not quarantined. Its accession-ledger record retains the exact form, first and latest observation times, SEC row fingerprint, and allowlist-configuration fingerprint. A later allowlist change automatically makes a previously filtered exact form eligible for reconsideration.

### 4.4 Transaction boundaries and checkpoints

The entire CIK snapshot is not one all-or-nothing transaction.

Each accepted filing is one transaction containing the canonical `SourceItem`, `SourceItemVersion`, filing-level observation, version-linked SEC metadata, accession-ledger state, entity evidence, and rights-policy snapshot reference.

Each quarantined filing is one transaction containing the stable attempted identity when derivable, quarantine reasons and safe diagnostics, accession-ledger quarantine state, discovery-receipt association, retrieval-run association, and replay data.

A storage failure leaves no partial committed state for that filing. After all rows have durable outcomes, poll-run completion and CIK-checkpoint advancement occur atomically. If the process crashes before this last transaction, the snapshot is replayed safely and the accession ledger prevents duplication.

A valid `304 Not Modified` may complete a poll and advance its checkpoint. A non-enumerable malformed snapshot, unresolved storage failure, or dead-lettered snapshot does not advance the checkpoint.

### 4.5 Future discovery strategies

The checkpoint contract is strategy-specific but storage-neutral:

```text
source_id
discovery_strategy
scope_key
cursor_version
cursor_payload
last_complete_run_id
updated_at
```

Step 4.1 uses `discovery_strategy=per_cik_submissions` and the normalized CIK as `scope_key`.

Future recent-filings discovery, nightly bulk reconciliation, and historical backfill implementations emit the same `SecDiscoveredFiling` envelope containing identity evidence, filing fields, issuer evidence, publication-time evidence, retrieval provenance, discovery strategy, and a raw-metadata reference. They feed the same validation, identity, mapper, ledger, quarantine, and persistence ports. They do not change the canonical `SourceItem` or connector/storage contracts.

The scheduler also permits future priority or adaptive polling policies without changing connector contracts.

## 5. Deterministic identity and first discovery

### 5.1 Source item identity

```text
identity_key = "sec-edgar" + "|" + subject_cik_10_digit + "|" + accession_number
source_item_id = "sec_" + sha256(identity_key)
```

Identity normalization requires a digits-only, ten-digit-padded subject CIK and a syntactically valid official hyphenated accession number. The accession's first ten digits are preserved separately as `submitting_cik`; they are not required to equal `subject_cik` and do not replace the filing's canonical company identity. Identity never includes URL, title, form, ticker, submitting CIK as a separate component, timestamps, retrieval time, or mutable SEC metadata.

Repeated polling and future discovery strategies therefore converge on the same item. Changed metadata for an accession creates a version, not a new item. An amendment has a distinct accession and remains a distinct `SourceItem`.

### 5.2 Unique discovery receipt with earliest-observation convergence

The database enforces exactly one discovery receipt per `(source_id, subject CIK, accession_number)` using a uniqueness constraint. After the parser has enough valid identity evidence, it performs a conflict-safe insert carrying the connector clock's observation time.

Concurrent workers attempting first discovery converge atomically on the single receipt and `stored_first_observed_at = min(existing_first_observed_at, candidate_observed_at)`. The value may move earlier and never later. The persisted receipt time becomes canonical `first_seen_at` and is preserved through retries, delayed filing transactions, quarantine, and replay.

This receipt is not a `SourceItem`, version, or editorial record. It exists to preserve the first time the ingestion system observed the accession even if later processing fails. For a malformed row whose identity cannot be established, quarantine retains snapshot observation time and explicitly records that accession-level first-seen time could not be established.

## 6. Canonical mapping and time provenance

### 6.1 Field mapping

| Canonical field | SEC source or rule |
|---|---|
| `source_item_id` | Deterministic identity above |
| `source_id` | Stable Source Registry value `sec_edgar` |
| delivery reference | Configured submissions endpoint record and discovery strategy |
| `canonical_external_id` | Accession number |
| provider identifiers | Accession number and subject CIK |
| `source_url` | Validated official SEC primary-document archive URL |
| `published_at` | SEC `acceptanceDateTime` when valid; otherwise `filingDate` at day precision |
| timestamp precision | `second` for acceptance time; `day` for filing date |
| publication-time origin | `sec_acceptance_datetime` or `sec_filing_date` |
| `updated_at` | Null unless SEC supplies a trustworthy item-specific update time |
| `effective_at` | Null in Step 4.1 |
| `first_seen_at` | Immutable discovery-receipt time |
| `retrieved_at` | Time the relevant SEC response was received |
| `original_language` | Null / not evaluated without explicit evidence |
| headline | Factual navigation label `{issuer name} — Form {exact form}` |
| headline origin | `connector_generated_metadata_label`, never SEC-authored |
| author | Null |
| rights reference | Active SEC rights-policy snapshot |
| content fingerprint | Hash of stable mapped SEC fields |
| canonical URL fingerprint | Hash of normalized official URL |
| processing state | Accepted, quarantined, or another existing canonical state |
| current version | Version generated for the current stable SEC fingerprint |

The generated label is factual navigation metadata, not a summary or interpretation.

### 6.2 Publication timing

`acceptanceDateTime` is the preferred `published_at` value and the best available official publication-proxy timestamp in submissions data. It is recorded with `publication_time_origin=sec_acceptance_datetime`. It is not described as the exact time of public dissemination.

If acceptance time is absent or invalid but `filingDate` is valid, the connector preserves the official date at day precision with `publication_time_origin=sec_filing_date`; it does not invent a time of day. If neither is trustworthy, `published_at` remains absent and the record enters quarantine with `MISSING_PUBLICATION_TIME`.

`retrieved_at` and `first_seen_at` are never silently substituted for publication time.

`effective_at` remains null in Step 4.1 and is never derived from `reportDate`. The canonical contract remains capable of accepting a future genuinely effective SEC field only when that field has explicit effectiveness semantics and its provenance is recorded.

### 6.3 URL validation

Canonical URL construction requires a numeric subject CIK, valid accession syntax, and a nonempty safe SEC-relative primary-document path. It does not require the accession-prefix submitting CIK to equal the subject CIK. The archive path is rooted at the approved SEC origin and exact expected directory `/Archives/edgar/data/{subject_cik_without_leading_zeroes}/{accession_without_hyphens}/`.

The primary-document path may contain legitimate relative path components. It must have no scheme or hostname, leading slash, empty/`.`/`..` segment, backslash, query, fragment, control character, encoded escape material, or normalization escape. The connector does not broadly URL-decode attacker-controlled input. After construction, the URL must remain on the approved SEC archive origin and under the expected accession directory. Failures use diagnostic reason codes `INVALID_ACCESSION`, `INVALID_SUBJECT_CIK`, `INVALID_PRIMARY_DOCUMENT_PATH`, or `INVALID_ARCHIVE_URL` rather than a combined identity/URL reason.

## 7. SEC-specific metadata

A version-linked `SecFilingMetadata` record preserves SEC-specific values separately from the canonical core:

- subject/issuer CIK, submitting/login CIK when derivable, and issuer/company name;
- accession number and exact form;
- filing date and acceptance datetime;
- report date;
- primary document and description;
- SEC Act, file number, and film number;
- filing items and size;
- XBRL and inline-XBRL indicators;
- tickers, exchanges, SIC, SIC description, and available issuer metadata;
- constructed archive URL;
- submissions endpoint, discovery strategy, and connector version;
- raw-row fingerprint; and
- a rights-permitted diagnostic snapshot or raw reference.

Ticker data remains issuer evidence and never becomes item identity. The connector emits the subject CIK/name and available issuer evidence for downstream entity normalization. The submitting CIK remains SEC provenance/evidence and never remaps the filing's company identity. Both values fit the existing version-linked SEC issuer-metadata/evidence structure, so this amendment requires no canonical contract or schema migration. The connector does not duplicate a complete company submissions response in every filing record.

Canonical packages cannot import or query SEC JSON fields directly.

## 8. Runtime configuration

Configuration comes from environment variables and validated files. The CIK watchlist and filing-form allowlist contain no secrets.

| Setting | Step 4.1 default | Rule |
|---|---:|---|
| Identifying SEC User-Agent | None | Required; startup fails if missing or invalid |
| CIK watchlist path | None | Required |
| Exact form allowlist | Approved list above | External and configuration-driven |
| Poll target interval | 60 seconds | Target for small watchlist; not guaranteed per CIK |
| Bootstrap lookback | 7 calendar days | SEC-origin timing only |
| Request rate | 2 requests/second | Shared SEC request budget |
| Burst capacity | 1 | Prevents bursts |
| Request timeout | 20 seconds | Connection and response-body completion |
| Maximum attempts | 4 total | Initial attempt plus three retries |
| Backoff base | 1 second | Exponential with full jitter |
| Backoff cap | 30 seconds | A valid `Retry-After` may be longer |
| SQLite path | None | Required and writable |
| Log level | `info` | Structured operational logging |

Invalid source governance, rights policy, User-Agent, rate settings, form values, paths, or CIKs fail closed.

### 8.1 CIK watchlist

Each watchlist entry supports:

```text
cik
enabled
display_name_hint        optional
poll_interval_seconds    optional target override
bootstrap_since          optional override
notes                     optional
```

CIKs normalize to ten digits. Invalid or duplicate entries are rejected with exact configuration errors. Disabled or removed CIKs are not polled, but checkpoints and prior items remain intact. Changes load at polling-cycle boundaries. Adding an enabled CIK starts the seven-day bootstrap unless it provides an explicit valid boundary.

## 9. SEC Fair Access, scheduling, and HTTP behavior

### 9.1 User-Agent

Every SEC request declares a configured application-identifying User-Agent with an operational contact, for example:

```text
US Market News <operations@example.com>
```

Missing contacts, placeholders, or control characters are rejected. Requests advertise supported compression and JSON where appropriate. The User-Agent is retained as operational configuration evidence, not public item content.

SEC guidance currently limits automated access to ten requests per second in aggregate. Step 4.1 defaults conservatively to two requests per second with burst capacity one.

### 9.2 Shared request budget

Every HTTP attempt consumes limiter capacity, including retries and conditional requests. The effective budget is the lower of runtime configuration and the active Source Registry ceiling. It applies collectively across `data.sec.gov` and `www.sec.gov`.

SQLite-participating connector processes coordinate through persisted limiter state. Operators must ensure that any other deployment sharing the public IP also participates in the same aggregate SEC budget. A future distributed limiter can replace the SQLite implementation through `RateLimiter`.

The scheduler fairly orders due CIKs, applies small scheduling jitter, and may defer work under the global budget. A slow CIK does not monopolize the queue. Future priority/adaptive selection can replace the due-work policy without changing connector contracts.

### 9.3 Per-CIK and shared health state

Per-CIK state includes next-due target, last attempt, last completed poll, last successful HTTP response, last complete durable snapshot, bootstrap boundary/status, consecutive failures, health, endpoint validators, lease, and CIK-specific pause state.

Shared SEC state includes limiter pacing and connector-level circuit breaker/pause. One failing snapshot does not permanently disable later scheduled polls unless a separate health transition pauses or disables the CIK or connector for a persistent configuration, access-policy, governance, or schema problem.

### 9.4 Response classification

| Condition | Classification | Behavior |
|---|---|---|
| `200` valid JSON | Success | Validate and process snapshot |
| valid `304` | Success/no change | Complete poll without filing versions |
| `408`, `425`, `500`, `502`, `503`, `504` | Transient | Bounded retry |
| `429` | Rate limited | Honor `Retry-After`, persist and apply shared SEC pause, then retry |
| reset, DNS failure, timeout | Transient transport | Bounded retry |
| `400` | Request/configuration failure | Terminal operational incident |
| `403` | Access-policy/blocking incident | Trip shared SEC connector circuit breaker, stop aggressive requests across CIKs/endpoints, and alert |
| CIK submissions `404` | CIK source/configuration incident | Mark affected CIK unhealthy or paused for review; do not create a filing quarantine item |
| other `4xx` | Terminal unless explicitly classified | Persist incident and require review |
| invalid content type or JSON | Snapshot schema/payload failure | Snapshot quarantine for replay |

Redirects are accepted only across approved SEC HTTPS domains and within a small configured limit.

### 9.5 Retry policy

Transient failures use bounded exponential backoff with injectable full jitter:

```text
maximum_delay = min(backoff_cap, backoff_base * 2^retry_index)
delay = random(0, maximum_delay)
```

For `429` and applicable `503` responses, a valid `Retry-After` in seconds or HTTP-date form is a minimum wait. Long waits reschedule work instead of sleeping a worker. Pause state survives restart and applies to the shared SEC budget.

After four unsuccessful attempts, the current snapshot job enters dead letter with stable job identity, CIK, prior checkpoint, attempts, last classification, trace ID, and replay state. This does not itself disable future polling for the CIK.

## 10. Validation, quarantine, dead letter, and replay

A submissions snapshot must have the expected root, a valid root CIK and issuer name, a `filings.recent` object, required arrays, and compatible lengths for fields mapped by index.

An isolatable malformed or provenance-incomplete row is committed to filing quarantine and other rows continue. Missing or unsafe canonical URL evidence, missing publication timing, invalid identity components, and other canonical validation failures are never silently dropped.

If array structure prevents reliable row enumeration, the whole snapshot enters schema quarantine with a safe fingerprint and replay reference; its checkpoint does not advance. Exhausted transport or storage work enters dead letter. A CIK endpoint `404` is a source/configuration incident, not a filing quarantine item.

Replay uses original deterministic identities, discovery receipts, `first_seen_at`, and idempotency keys. It creates an audited attempt, re-runs current source, rights, schema, and mapping validation, and cannot create duplicate `SourceItem` records.

No exception may be caught and discarded.

## 11. Persistence model

SQLite contains these connector-facing records:

| Record/table | Purpose |
|---|---|
| `source_items` | Canonical identity, URL, time provenance, rights reference, and state |
| `source_item_versions` | Versioned canonical fields and fingerprints |
| `source_item_observations` | Filing-level retrieval and mapping observations |
| `sec_filing_metadata` | Version-linked SEC fields and rights-permitted raw row metadata |
| `sec_discovery_receipts` | Immutable first observation per source/CIK/accession |
| `sec_accession_ledger` | Durable processing decision and fingerprint per accession |
| `connector_poll_runs` | Snapshot request, response, timing, fingerprint, counts, and completion |
| `connector_checkpoints` | Versioned strategy-specific checkpoint state |
| `sec_cik_health` | Scheduling, bootstrap, lease, failure, and CIK health |
| `connector_circuit_breakers` | Shared SEC access-policy pause state |
| `connector_rate_state` | Cross-process persisted request pacing |
| `quarantine_records` | Record/snapshot validation failures and replay state |
| `dead_letter_jobs` | Exhausted operational work and replay state |
| `entity_evidence` | SEC-supplied CIK/name and optional issuer evidence |

Database invariants include:

- unique canonical `source_item_id`;
- unique ledger identity `(source_id, CIK, accession_number)`;
- exactly one immutable discovery receipt under a unique `(source_id, CIK, accession_number)` constraint;
- conflict-safe receipt insertion that converges concurrent discovery on the persisted earliest receipt;
- one SEC metadata record per item version;
- no ledger success without its canonical item;
- no checkpoint referencing an incomplete poll run;
- foreign-key and state checks preventing partial relationships.

SQLite uses WAL mode, enforced foreign keys, bounded busy handling, explicit migrations, and timezone/offset-preserving timestamps. Repositories remain behind ports so another relational implementation can replace SQLite without changing connector behavior.

## 12. Observations and versions

A newly discovered accession creates a `SourceItem`, first version, and first filing observation. An unchanged accession found in a later snapshot creates no duplicate item or version. The poll run still records the HTTP request, status, endpoint, timing, validators, response fingerprint, and outcome counts.

When stable SEC metadata for an accession changes, the connector creates a new filing observation and `SourceItemVersion`. Because submissions data does not provide a trustworthy item-specific modification timestamp for this mapping, discovery of a changed row does not by itself populate canonical `updated_at`.

Amendments remain separate accessions and items, not versions of base filings.

## 13. Repository and package layout

Only the minimum connector implementation surface is planned:

```text
/
├── apps/
│   └── worker/
│       └── src/sec-edgar-cli.ts
├── packages/
│   ├── contracts/
│   │   └── src/
│   │       ├── source-item.ts
│   │       ├── ingestion-ports.ts
│   │       └── failure-contracts.ts
│   ├── connectors/
│   │   └── government-official/
│   │       └── sec-edgar/
│   │           ├── src/
│   │           │   ├── client.ts
│   │           │   ├── config.ts
│   │           │   ├── discovery.ts
│   │           │   ├── identity.ts
│   │           │   ├── mapper.ts
│   │           │   ├── parser.ts
│   │           │   ├── poller.ts
│   │           │   ├── retry.ts
│   │           │   └── types.ts
│   │           └── test/
│   └── infrastructure/
│       └── src/sqlite/
│           ├── migrations/
│           ├── sec-ingestion-store.ts
│           ├── rate-limiter.ts
│           └── transaction.ts
├── config/
│   └── sec-edgar/
│       ├── cik-watchlist.example.json
│       └── filing-forms.json
├── test/
│   └── fixtures/sec-edgar/
└── docs/
    └── connectors/sec-edgar.md
```

This follows `PROJECT_STRUCTURE.md`: contracts own DTOs and ports, connectors own SEC translation, infrastructure owns SQLite, and the worker app composes the independently runnable command. No frontend or unrelated source code is introduced.

## 14. Independent command interface

The worker entry point supports:

```text
validate-config
poll-once
poll-once --cik <CIK>
run
replay-quarantine <record-id>
replay-dead-letter <job-id>
health
```

`validate-config` performs no SEC requests. `poll-once` processes currently due CIKs and exits with a meaningful status. `poll-once --cik <CIK>` requires an enabled configured CIK and uses exactly the same production discovery, rate limiting, HTTP, validation, mapping, persistence, checkpoint, quarantine, and failure pipeline; it is not a shortcut implementation.

`run` schedules continuously and shuts down gracefully. Replay commands retain original identities and first-observation timestamps. `health` reports configuration validity, circuit breaker, checkpoints, CIK health, and backlogs without exposing sensitive configuration.

## 15. Testing strategy

Automated tests inject clocks, deterministic randomness, fake HTTP transports, and official-shape SEC fixtures. Normal local and CI test runs do not contact SEC.

### 15.1 Canonical mapping

- Domestic 8-K, 10-K, and 10-Q filings.
- Foreign 6-K and 20-F filings.
- Registration, proxy, beneficial-ownership, and Forms 3, 4, and 5 fixtures.
- Multiple issuers with different CIK and primary-document characteristics.
- A subject CIK that differs from the accession-prefix submitting CIK.
- Ownership-form primary documents with safe SEC-relative path components.
- Null original language and null `effective_at`.
- Provider-specific values remain outside canonical fields.

### 15.2 Identity and idempotency

- Same CIK/accession always produces the same identity.
- Subject/submitting CIK mismatch does not change or invalidate subject-based identity.
- Retrieval time and metadata changes never alter identity.
- Changed fingerprint creates a version, not a duplicate.
- Different discovery strategies converge on the same identity.
- Quarantine/dead-letter replay cannot duplicate an item.
- Concurrent first discovery produces exactly one immutable receipt and all workers use its persisted time.

### 15.3 Timestamp behavior

- Acceptance time is the preferred official publication proxy and is never described as exact dissemination time.
- Filing-date fallback retains day precision.
- Missing or invalid publication evidence quarantines.
- Retrieval time is never substituted.
- Seven-day bootstrap boundaries use SEC-origin timing.
- Old filings retrieved today remain outside bootstrap.
- Immutable first observation survives concurrency, retries, delayed commits, quarantine, and replay.
- `reportDate` never populates `effective_at`.

### 15.4 Forms and amendments

- Exact allowlist comparison.
- Base forms do not include amendments.
- Configured amendments are accepted without code changes.
- Previously filtered forms are reconsidered after configuration change.
- Unsupported valid forms are filtered, not quarantined.

### 15.5 Fair Access, scheduling, and retries

- Default two requests per second with burst one.
- Both SEC hostnames share one budget.
- Participating processes coordinate through SQLite.
- Due CIKs may be deferred under the global budget.
- Retry jitter stays within deterministic bounds.
- `Retry-After` seconds and dates are honored.
- `429` applies a persisted shared pause.
- `403` trips the connector-level circuit breaker.
- CIK submissions `404` changes CIK health without a filing quarantine item.
- Four exhausted attempts dead-letter the snapshot but do not independently disable future polls.

### 15.6 Persistence and recovery

- Per-filing canonical, version, observation, SEC metadata, and ledger state commit atomically.
- Injected failure leaves no partial filing state.
- Crash before checkpoint advancement replays safely.
- Duplicate polling creates no duplicate item or version.
- Quarantined rows count as durable snapshot outcomes.
- Non-enumerable snapshot failure does not advance the checkpoint.
- Completed poll-run state and checkpoint advance together.

### 15.7 Malformed payloads

- Missing arrays and incompatible array lengths.
- Invalid CIK or accession.
- Unsafe primary-document paths.
- Specific identity/path reason codes and expected-directory containment.
- Missing issuer identity or publication evidence.
- Isolatable record errors continue processing other rows.
- Non-enumerable corruption enters snapshot quarantine.

## 16. Live smoke deployment gate

Deterministic automated acceptance and live SEC smoke acceptance are separate.

Before the connector is operationally ready for its first deployment, an operator must run at least one opt-in live smoke poll against a very small number of real configured SEC CIKs. The run must use the production ingestion pipeline, configured identifying User-Agent, normal conservative limiter, persistence, and validation behavior—preferably through `poll-once --cik <CIK>`.

The smoke run verifies real endpoint and transport compatibility, records its operational result, and is documented in the deployment checklist. It is disabled by default, never runs in ordinary unit/integration tests or CI, and does not replace deterministic fixture-based acceptance.

## 17. Connector documentation deliverable

`docs/connectors/sec-edgar.md` will document:

- official endpoints and SEC references;
- submissions JSON as the Step 4.1 primary path;
- official archive URL construction;
- watchlist and exact-form configuration;
- amendment handling;
- seven-day bootstrap and incremental accession ledger;
- timestamp provenance and limitations;
- canonical field mapping and SEC-specific metadata;
- identifying User-Agent and shared rate limit;
- retry, `429`, `403`, CIK `404`, and circuit-breaker behavior;
- checkpoint, quarantine, dead-letter, and replay behavior;
- independent commands, including targeted polling;
- automated acceptance and the required opt-in live smoke gate; and
- V1 exclusions.

## 18. Acceptance criteria

Implementation is complete under deterministic automated acceptance only when:

1. A configured CIK can be polled through the official submissions endpoint.
2. Every accepted filing produces the required canonical and SEC-specific records.
3. Repeated and concurrent polling is idempotent.
4. Exactly one immutable discovery receipt exists per source/CIK/accession.
5. Initial bootstrap uses a seven-day SEC-time window.
6. Exact configurable form and amendment behavior is proven.
7. Missing publication evidence never becomes retrieval-time publication.
8. `first_seen_at` preserves first system observation through concurrency and replay.
9. Rate limiting and retry behavior pass deterministic tests.
10. Shared `429`, shared `403`, CIK-specific `404`, quarantine, dead letter, and replay behavior is tested.
11. Filing-level atomicity and checkpoint recovery pass injected-failure tests.
12. Representative filings from multiple issuers and filing classes pass.
13. The connector runs independently and targeted polling uses the production pipeline.
14. Future discovery and bulk strategies require no canonical or storage-contract changes.
15. No analysis, summarization, sentiment, importance scoring, prediction, advice, or recommendation exists.

Operational readiness for first deployment additionally requires one successful, documented, opt-in live smoke run against a very small real-CIK set using the identifying User-Agent and normal limiter. Live SEC access is never a normal CI dependency.

## 19. Deferred work

The following remain outside this implementation:

- SEC recent-filings discovery;
- nightly bulk reconciliation;
- historical backfill execution;
- filing body or exhibit downloads;
- semantic extraction, analysis, summaries, translation, ranking, or sentiment;
- other source connectors;
- event clustering and ticker/security mapping;
- frontend and editorial features; and
- production deployment itself.
