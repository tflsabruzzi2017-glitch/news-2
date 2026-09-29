# BEA Stage B Production-Pipeline Design

**Date:** 2026-09-29

**Status:** Proposed for review; design only

**Frozen input:** BEA Stage A at `b567a4b3dd49d64b532c66b4b423786b28d44a78`

**Parent architecture:** `docs/superpowers/specs/2026-09-17-us-official-statistical-releases-design.md`

## 1. Purpose and boundaries

This document defines the bounded Stage B production pipeline for the U.S. Bureau of Economic Analysis connector. It converts the frozen Stage A parser, identity, publication, correction, combined-release, and canonical-mapping semantics into a restart-safe offline production design.

It does not authorize implementation, migration `0004`, package installation, external network access, or live BEA access.

The connector remains a pure official-news connector. It does not ingest statistical observations as news; analyze values; calculate surprises; score importance or materiality; infer ticker impact; summarize or translate releases; predict markets; recommend investments; or create event clusters.

The following remain frozen:

- the exact six-family V1 allowlist;
- BEA-specific identity precedence;
- BEA-specific publication precedence;
- GDP edition and combined-release semantics;
- explicit-only correction/reissue lineage;
- the seven-day publication-based bootstrap;
- BEA ownership and BEA/Census joint-publisher provenance for U.S. International Trade in Goods and Services;
- canonical contracts and committed migrations `0001` through `0003`;
- SEC, Federal Reserve, and BLS runtime behavior.

## 2. Considered production-scope approaches

### 2.1 Approach A — two scheduled scopes with bounded inline page reconciliation

Scheduled scopes are:

1. `rss:broad`, the core discovery scope; and
2. `schedule:full`, the supplemental expectation-metadata scope.

For a newly discovered or materially changed RSS item, the RSS poll performs a bounded linked-page reconciliation inside the same claimed scope and job. The linked page is fetched only when mandatory identity, eligibility, publication, edition, grouping, representation, or provenance evidence is not already sufficient. Page reconciliation is not independently scheduled.

Official correction/reissue evidence is processed when it is discovered through the approved broad feed or through a required page reconciliation. No correction-only scope is created without an authenticated independent correction surface and cadence.

### 2.2 Approach B — separate RSS, schedule, and release-page scopes

This approach adds a durable page-work queue and an independently scheduled page-reconciliation scope. It can revisit pages after the broad feed becomes unchanged, but Stage A did not establish a provider contract or cadence for periodic page changes. It adds another lease, checkpoint, queue state, and failure domain before production evidence shows that those are required.

### 2.3 Approach C — one scope containing feed, schedule, and page work

This approach minimizes scope records, but couples a five-minute discovery target to a six-hour schedule refresh and lets a supplemental schedule failure obstruct core RSS work. It also obscures which validators and checkpoint belong to which official surface.

### 2.4 Decision

Use **Approach A**.

It is the smallest source-correct model supported by authenticated Stage A content evidence. It isolates the supplemental schedule from core discovery without inventing a periodic correction crawler. If later authentic evidence proves that corrections are not discoverable through the approved flow and require periodic page reconciliation, that is a separately reviewed design change, not an assumed Stage B feature.

## 3. Production flow

The single BEA production path is identified as `bea_production_pipeline_v1`:

```text
Source Registry and validated BEA configuration
  -> due-scope selection
  -> scope lease
  -> BEA access-circuit authorization
  -> shared BEA rate budget
  -> conditional official HTTP request
  -> RSS or schedule parser
  -> exact eligibility/governance classification
  -> bounded official release-page reconciliation when required
  -> stable identity convergence
  -> publication-evidence resolution
  -> explicit correction/reissue resolution
  -> seven-day publication bootstrap decision
  -> atomic earliest-observation receipt
  -> provider-separated canonical mapping
  -> artifact-atomic persistence or durable governed outcome
  -> poll evidence + checkpoint + scope health + lease completion
```

Rules already owned by Stage A are composed, not reimplemented inside the poller. The poller must not contain a second classifier, identity algorithm, publication hierarchy, correction matcher, combined-release rule, or canonical mapper.

### 3.1 RSS processing order

For each enumerable RSS item:

1. Retain delivery evidence, safe official references, `observed_at`, and `retrieved_at`.
2. Apply the exact source-registry allowlist and deterministic governed-exclusion rules.
3. Reconcile the linked durable BEA page when required to establish a mandatory fact.
4. Resolve the final stable BEA artifact identity before receipt persistence.
5. Resolve publication evidence without using retrieval, schedule, reference-period, or transport metadata.
6. Resolve an explicit correction/reissue relationship, if present.
7. Apply the seven-day bootstrap to artifact publication evidence only.
8. Persist the artifact or governed outcome atomically.

Raw RSS GUID, feed position, headline, and linked current URL remain delivery evidence. None may bypass identity resolution and become a receipt key.

### 3.2 Schedule processing order

The schedule poll parses `News` and `Data` rows, stores current bounded expectation metadata in the schedule checkpoint, records governed outcomes that require historical audit, and adjusts the due time of `rss:broad` within the approved release window.

Schedule metadata may supply `scheduled_for`; it cannot supply `published_at`, canonical identity, or a canonical item. A schedule row never creates a `SourceItem`.

## 4. Scope model

| Scope key       | Role                                                                          | Required | Target cadence                                                                                                   | Validators                                                                          | Canonical writes                                 |
| --------------- | ----------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------ |
| `rss:broad`     | Core broad release discovery and bounded linked-page reconciliation           | Yes      | approximately 300 seconds normally; approximately 60 seconds during the approved `-10/+20` minute release window | feed ETag/Last-Modified in scope state; page validators per resolved release ledger | Yes, after final identity/publication resolution |
| `schedule:full` | Supplemental `News`/`Data` expectation metadata and release-window scheduling | No       | approximately 21,600 seconds                                                                                     | schedule ETag/Last-Modified in scope state                                          | Never                                            |

Cadences are targets, not guarantees. The shared BEA request budget may defer either scope. A `schedule:full` failure does not block `rss:broad` unless the connector-wide access circuit is already open for an independently justified core access event.

There is no separate page-fetch scope and no correction-reconciliation scope in Stage B. Page requests are bounded children of a claimed RSS job. A future page scope requires authentic evidence of a separate operational need and explicit approval.

## 5. Shared-infrastructure reuse

| Existing neutral component                                                         | Stage B use                                                                                         | Reuse rule                                                                                     |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `HttpTransport`                                                                    | Injected request boundary for offline fake transport and a later separately approved live transport | Unchanged; no parsing, status classification, retry, or rate semantics move into the transport |
| `SqliteSourceRateLimiter`                                                          | One shared budget for every BEA host, scope, redirect, page fetch, and retry                        | Unchanged behavior; BEA uses its own source key                                                |
| Neutral retry/backoff/full-jitter/`Retry-After` helpers                            | Delay calculation and attempt accounting                                                            | Calculations only; BEA owns retry/status classification                                        |
| SQLite database adapter, transaction wrapper, and migration runner                 | Atomic artifact and poll-completion writes                                                          | Unchanged                                                                                      |
| Canonical `SourceItem`, version, observation, and entity-evidence contracts/tables | Provider-neutral artifact persistence                                                               | Unchanged; BEA fields stay outside canonical core                                              |
| Generic quarantine records                                                         | Item/snapshot provenance failures and replay                                                        | Reused with BEA-specific reason codes and safe references                                      |
| Generic dead-letter jobs                                                           | Exhausted operational scope jobs and replay                                                         | Reused; dead letter does not permanently disable future polling                                |
| Generic checkpoints                                                                | Latest resumable RSS/schedule state                                                                 | Reused; not the historical governance boundary                                                 |
| Generic poll runs                                                                  | Immutable completed-run evidence in `response_counts`                                               | Reused with BEA-owned `bea-poll-evidence-v1` only                                              |
| Generic circuit-breaker table                                                      | Connector-wide core access state                                                                    | Reused with BEA-specific transition meaning                                                    |
| Generic rate-state table                                                           | Persistent shared BEA limiter state                                                                 | Reused                                                                                         |
| Generic evidence-size enforcement pattern                                          | Deterministic decision-count and serialized-byte validation                                         | Behavior/pattern reused; no BLS or Fed evidence type is imported                               |

No BLS parser, classifier, identity, publication, correction, scheduler, poller, persistence store, poll-evidence type, or reason code is reused. Similar source shapes do not create a statistical framework.

## 6. BEA-specific runtime components

The smallest proposed BEA runtime layer is:

| Component                                    | Responsibility                                                                                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BeaRuntimeConfig` and registry materializer | Validate endpoints, enabled scopes, six-family allowlist, ruleset/fingerprints, rights/governance references, cadence, limiter, timeout, and retry settings            |
| `BeaHttpClient`                              | Approved hosts/paths, identifying User-Agent, conditional headers, redirects, response validation, BEA-specific status policy, attempt budget, and circuit interaction |
| `BeaDiscoveryAdapter`                        | Retrieve and parse the broad RSS response into Stage A BEA discovery evidence                                                                                          |
| `BeaPageReconciler`                          | Fetch the minimum linked official HTML metadata required for identity, publication, edition, grouping, representation, correction, or provenance                       |
| `BeaScheduleAdapter`                         | Parse schedule expectation metadata and `News`/`Data` classifications without canonical mapping                                                                        |
| `BeaEligibilityService`                      | Compose the frozen allowlist, combined-release rule, and governed exclusions                                                                                           |
| `BeaIdentityService`                         | Compose frozen release-number, durable-page, and complete-composite precedence; detect conflict/collision                                                              |
| `BeaPublicationService`                      | Compose frozen release-header, verified RSS, and approved page-date precedence                                                                                         |
| `BeaCorrectionService`                       | Accept only explicit official correction/reissue relationships and retain unresolved conflicts                                                                         |
| `BeaArtifactRepository`                      | Stable receipts, canonical bundles, provider metadata, representations, lineage, observations, and ledger outcomes                                                     |
| `BeaGovernedDecisionRepository`              | Durable, replayable BEA-only exclusion decisions from broad discovery and schedule governance                                                                          |
| `BeaSchedulerStore`                          | Scope health, leases, validators, due state, checkpoints, and atomic poll completion                                                                                   |
| `BeaPollEvidenceCodec`                       | Validate and serialize `bea-poll-evidence-v1` bounds and legacy `{}` reads                                                                                             |
| `BeaPoller`                                  | Compose the services in the production order without duplicating their rules                                                                                           |
| `composeBea`                                 | One production composition root using injected transport/clock/randomness; importing it performs no network activity                                                   |

The runtime may expose later operator commands through the same composition root, but Stage B design does not authorize a live transport or a second live-only pipeline.

## 7. HTTP and failure policy

### 7.1 Conservative defaults

- Global BEA rate: 1 request per 2 seconds.
- Burst capacity: 1.
- Timeout: 20 seconds per actual transmission.
- Total attempt budget: 4 actual transmissions for one logical retrieval, including retries and manually followed redirects.
- Backoff: bounded exponential backoff with injected full jitter, using the existing neutral calculations.
- `Retry-After`: valid server evidence takes precedence; otherwise a 429 pauses the shared BEA budget for 60 seconds.
- Every actual transmission, including a redirect hop or retry, must reacquire the shared limiter.

These are implementation policies, not observed BEA transport facts.

### 7.2 Hosts, redirects, and content types

Initial approved origins are HTTPS `apps.bea.gov` for the configured broad feed and HTTPS `www.bea.gov`/canonicalized `bea.gov` for the approved schedule and release-page families. Credentials, non-HTTPS URLs, external hosts, traversal, and unsafe query/fragment identity changes are rejected.

Redirects are followed manually so each hop is host/path validated, rate-limited, timeout-bounded, and counted against the four-transmission budget. A redirect may remain only within the approved BEA hosts and the expected endpoint role. Redirect loops, external destinations, downgrade, credentials, or an unexpected path family fail closed.

Until production transport evidence is captured, the proposed response media-type allowlist is conservative:

- RSS: `application/rss+xml`, `application/xml`, or `text/xml`;
- BEA release/schedule HTML: `text/html` or `application/xhtml+xml`.

This allowlist is a policy to test offline and review in the production-shape gate; it is not claimed as observed server behavior. Missing or incompatible types fail closed rather than invoking an incorrect parser.

### 7.3 Conditional requests and 304

Persisted ETag and Last-Modified validators are emitted as `If-None-Match` and `If-Modified-Since` on the matching scope or release page only.

Page validators may be reused only after the discovery evidence maps unambiguously to an existing ledger row for that exact validated page URL. A first page reconciliation, or a discovery that cannot yet map safely to an existing resolved release, is unconditional. Validators from one page or unresolved candidate must never be transferred to another.

A valid 304 is a successful retrieval outcome:

- feed/schedule 304 may complete its poll, record immutable poll evidence, advance the matching checkpoint, update scope health, and release the lease;
- page 304 reuses only previously persisted, already validated page metadata for the same resolved release identity;
- 304 creates no canonical item, version, observation, or new semantic metadata by itself;
- a 304 without matching prior validators/state is a protocol inconsistency and fails closed.

### 7.4 Status and malformed-data semantics

| Condition                                                          | BEA Stage B behavior                                                                                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timeout or transient transport failure                             | Retry within the four-transmission budget; on exhaustion, dead-letter the current scope job; no checkpoint advancement                                      |
| Approved transient 5xx (`500`, `502`, `503`, `504`) or `408`/`425` | Same bounded retry policy; no universal status policy is created                                                                                            |
| 429                                                                | Honor valid `Retry-After`, otherwise shared 60-second pause; retry must reacquire the global limiter                                                        |
| Core broad RSS 403                                                 | End the job, open the connector-wide BEA access circuit for the initial 30-minute pause, release/expire the claim safely, and do not advance the checkpoint |
| Required linked release-page 403                                   | Treat as a core access event when that page is mandatory to complete the artifact; open the BEA circuit and block the job checkpoint                        |
| Supplemental schedule 403                                          | Record a local schedule incident; do not automatically open the connector-wide circuit                                                                      |
| Optional/reference-only representation 403                         | Record a local reference incident; do not invalidate a sufficient artifact or open the global circuit                                                       |
| Broad RSS 404                                                      | Core source/configuration incident; pause the scope for review; no item quarantine and no checkpoint advancement                                            |
| Schedule 404                                                       | Supplemental endpoint/configuration incident local to `schedule:full`                                                                                       |
| Required linked page 404                                           | Continue only if independent approved evidence establishes every mandatory fact; otherwise durable item quarantine/replay and the snapshot may continue     |
| Malformed RSS document/root structure                              | Snapshot quarantine; no item enumeration and no checkpoint advancement                                                                                      |
| Malformed RSS item in a valid enumerable document                  | Durable item quarantine with safe evidence; other items continue                                                                                            |
| Malformed required release page                                    | Durable item quarantine unless previously validated independent evidence satisfies the same strict continuation predicate                                   |
| Unsafe redirect/content type                                       | Operational/provenance failure appropriate to endpoint role; never parse the response as another type                                                       |

The linked-page 404 continuation predicate requires independently established:

1. exact allowlist eligibility and edition/combined-release classification;
2. final stable identity under the frozen hierarchy;
3. trustworthy artifact publication evidence;
4. complete reference-period set;
5. ingestion-owner and official-publisher provenance;
6. a sufficient validated official representation/reference; and
7. no trustworthy identity or provenance conflict.

RSS title and link alone are insufficient.

## 8. Access circuit and half-open ownership

BEA must not inherit BLS's current multi-worker half-open limitation.

The generic connector circuit row stores `closed`, `open`, or `half_open`. The BEA-specific scheduler makes the `rss:broad` scope lease the sole half-open probe ownership token:

1. When an eligible `open` circuit pause expires, a worker transactionally changes it to `half_open` and acquires the due `rss:broad` lease.
2. Only the worker holding that exact scope lease may perform the single probe retrieval.
3. Other RSS, page, and schedule requests remain denied while the circuit is `half_open`.
4. A successful 200 or valid 304 completes the RSS poll and closes the circuit in the poll-completion transaction.
5. A new 403, retry exhaustion, or access-policy failure reopens the circuit with a new pause and does not advance the checkpoint.
6. If the worker crashes, the RSS lease expires. Another worker may atomically reclaim the expired lease while leaving the circuit `half_open`; concurrent probes remain impossible.

This requires no new circuit table or universal circuit abstraction. It uses the existing circuit row plus the proposed BEA scope lease. The behavior receives multi-worker and crash-recovery tests before implementation is accepted.

## 9. Persistence decision

### 9.1 Does migration `0004` appear necessary?

**Yes.** This is a design conclusion, not authorization to create the migration.

Existing neutral tables safely cover canonical items/versions/observations/entity evidence, poll runs, checkpoints, rate state, circuit state, quarantine, and dead letters. They do not safely store:

- BEA scope leases, due state, endpoint validators, and health;
- one stable receipt per resolved BEA artifact with atomic minimum first observation;
- immutable identity basis/rule separate from raw RSS evidence;
- current BEA lineage/outcome and page-level validators;
- versioned BEA release metadata, including reference-period sets, edition, components, correction relationship, BEA/CB identifiers, and publisher roles;
- official HTML/PDF representations outside canonical core; or
- replayable, deduplicated, recurring governed exclusions from the broad RSS feed.

Forcing these into checkpoint JSON would make identity, uniqueness, atomicity, replay, and historical audit depend on mutable latest state. Forcing them into canonical fields would leak BEA semantics into provider-neutral contracts.

### 9.2 Proposed minimum `0004_bea_ingestion` tables

No SQL is implemented by this design. The later migration must use strict SQLite constraints, foreign keys, indexes, and immutable/minimum-convergence triggers consistent with committed migration conventions.

#### `bea_scope_health`

One row per `(source_id, scope_key)` for the two fixed scopes.

Fields: health status, target cadence, next due time, last attempted/success/completed times, last completed poll-run reference, scope ETag/Last-Modified, lease owner/expiry, consecutive failures, pause time, and updated time.

Constraints:

- primary key `(source_id, scope_key)`;
- `scope_key` limited to `rss:broad` and `schedule:full`;
- positive cadence;
- completed run references the generic poll-run table;
- only the current lease owner can complete/release the scope.

#### `bea_discovery_receipts`

One immutable receipt per resolved artifact.

Fields: receipt ID, source ID, `release_external_key`, identity basis, identity rule version, and earliest observed time.

Constraints:

- unique `(source_id, release_external_key)`;
- the external key must use the BEA namespace;
- identity basis limited to `release_number`, `release_page`, or `composite`;
- conflict-safe insertion/update atomically stores `min(existing_first_observed_at, candidate_observed_at)`;
- receipt/source/key/basis/rule are immutable;
- a later observation can never move the time forward.

Raw RSS GUID, feed index, headline, and unresolved link cannot be inserted as `release_external_key`.

#### `bea_release_ledger`

One current processing row per `(source_id, release_external_key)`.

Fields: latest outcome, canonical `source_item_id` when accepted, current content fingerprint, first/last observed times, primary durable page URL, page ETag/Last-Modified, last page reconciliation result/time, and latest safe lineage reference.

Constraints:

- foreign key to the BEA receipt;
- accepted/unchanged/versioned outcomes require a canonical item;
- quarantined outcome may omit it;
- last observation cannot precede first observation;
- page validators are tied to the validated page URL and cleared rather than reused when that URL changes under approved reconciliation.

The ledger stores current processing state. It does not replace immutable versions, observations, quarantines, or poll evidence.

#### `bea_release_metadata`

One provider-metadata row per canonical `source_item_version_id`.

Fields: source and release key, family, edition, reference-period set, normalized BEA release number, normalized Census/CB release number if present, identity basis/rule/evidence, publication evidence and precision, combined components, ingestion owner, official publishers, `joint_release_owner_v1`, explicit correction/reissue relationship, raw safe metadata references, connector version, rights-policy snapshot, and diagnostic reference.

Constraints:

- unique version reference;
- foreign keys to the canonical version and BEA receipt;
- family/edition values limited to the frozen V1 model;
- JSON fields must be valid and deterministically serialized;
- ingestion owner is BEA;
- trade rows encode BEA ownership and may encode BEA+Census publishers; non-trade rows cannot acquire the joint-trade ownership marker;
- the table cannot store full release bodies or statistical observations.

#### `bea_release_representations`

Official representation references per canonical version.

Fields: representation ID, source-item-version ID, validated official URL, format, role, evidence origin, identity-authority flag, and retrieval policy.

Constraints:

- unique `(source_item_version_id, official_url)`;
- only approved BEA official URL families;
- HTML may be `metadata_html_only`; PDF and other assets are `reference_only`;
- representation rows store no body.

#### `bea_governed_decisions`

A BEA-only latest-state/replay repository for recurring non-ingestion decisions from the broad RSS and schedule sources.

Fields: decision ID, source ID, scope key, stable governance-subject key, ruleset version, configuration fingerprint, outcome/reason, safe official reference, bounded safe replay-evidence JSON, first/last observed times, replay state, and latest poll-run reference.

Constraints:

- unique `(source_id, scope_key, governance_subject_key, ruleset_version)`;
- the governance-subject key is a deterministic decision/delivery evidence key, explicitly not a canonical artifact identity;
- conflict-safe observation convergence preserves minimum first observation and maximum last observation;
- evidence JSON uses a strict allowlist of parser-visible safe fields and a deterministic per-record byte limit proposed as 16 KiB;
- no response body, arbitrary description, credentials, unsafe external URL, query/fragment payload, or statistical observations;
- a changed ruleset creates a separately auditable decision and may replay retained evidence through the normal classifier;
- retention starts from the frozen 24-month recommendation and is not automatically purged in Stage B.

This table is justified because the broad feed repeatedly carries non-allowlisted items. Poll-run envelopes prove what happened in each completed run, but they are neither a deduplicated latest-state repository nor sufficient replay input. The table remains BEA-specific; no generic government exclusion table is introduced.

### 9.3 Identity-mutation protection

A receipt is created only after final identity convergence. Once persisted, its external key, basis, and identity rule cannot mutate.

If later evidence presents a different stable key:

- explicit official correction/reissue evidence may version an established lineage only when the frozen resolver still produces that lineage's existing external key;
- a trustworthy unresolved conflict is quarantined;
- a changed release identifier alone does not merge or split lineage and remains quarantined unless a separately approved alias design becomes necessary;
- no alias table is proposed because Stage A evidence does not yet require one.

If future authentic correction evidence requires durable cross-identifier aliases, implementation must stop and present a separate schema/design amendment.

## 10. Atomicity model

### 10.1 Artifact transaction

Each resolved RSS item is its own transaction. A successful accepted/versioned result atomically writes:

- discovery receipt and earliest-observation convergence;
- canonical item and new version when content changed;
- delivery observation;
- entity evidence;
- BEA version metadata;
- official representations;
- release ledger and page validators/reconciliation state;
- provider lineage, rights, and safe diagnostic references.

An unchanged result atomically converges the receipt, records only the approved delivery observation for the new retrieval, updates last-observed/current ledger and validators, and creates no duplicate item or version. Crash replay of the same poll/run-item identity must not duplicate an observation.

A resolved-identity quarantine atomically writes the receipt, quarantine, and ledger outcome. A pre-identity malformed discovery writes a deterministic quarantine record without manufacturing an artifact receipt.

A governed exclusion atomically updates the BEA governed-decision row and prepares its bounded poll evidence. It creates no artifact receipt, item, version, observation, metadata, representation, or ledger identity.

The entire RSS snapshot is never one transaction.

### 10.2 Poll-completion transaction

After every enumerable record has a durable outcome, one transaction atomically writes:

- immutable `connector_poll_runs.response_counts` using `bea-poll-evidence-v1`;
- the latest matching checkpoint cursor and completed-run reference;
- scope health, next due time, and response validators;
- lease release; and
- closing of a successful half-open probe, when applicable.

All commit or all roll back. A checkpoint cannot advance without historical poll evidence, and a completed poll run cannot be recorded while leaving a stale lease or old checkpoint.

## 11. Checkpoint rules

### 11.1 Outcomes that permit RSS completion

The RSS checkpoint may advance only after every enumerable item is durably one of:

- `accepted`;
- `unchanged`;
- `versioned`;
- governed exclusion, including non-allowlisted or outside-bootstrap when evidence is complete;
- item quarantine with a replayable safe record.

An outside-bootstrap decision is based only on approved artifact publication evidence. Missing publication evidence cannot be converted into outside-bootstrap by meeting, reference, schedule, retrieval, or transport time.

### 11.2 Conditions that block advancement

- malformed/snapshot-corrupt RSS structure that prevents reliable enumeration;
- dead-lettered or retry-exhausted scope retrieval;
- a mandatory linked-page operational failure without the strict continuation evidence;
- any artifact/governed-outcome transaction failure;
- lost or mismatched lease ownership;
- circuit-open interruption;
- poll-evidence decision-count or byte-size overflow;
- checkpoint/poll-run/health completion transaction failure.

Dead-lettering the current job blocks that run's checkpoint but does not permanently disable future polling.

### 11.3 Schedule checkpoint

The schedule checkpoint advances after every enumerable schedule row has a durable expectation/governance outcome and the same bounded poll-completion transaction succeeds. `News` expectations may appear in latest cursor state; `Data` and other governed decisions requiring audit also appear in the historical envelope and BEA decision repository. No schedule outcome creates a canonical artifact.

## 12. Replay and idempotency

| Scenario                                          | Required result                                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Same RSS snapshot replayed                        | Resolved key converges to one receipt/item; unchanged fingerprint creates no new version; the same run-item observation key is not duplicated |
| Later overlapping snapshot                        | Existing items stay on one lineage; a genuinely new retrieval may add a delivery observation, but never a duplicate item/version              |
| RSS plus durable page                             | Evidence converges before receipt; page does not create a second item                                                                         |
| Repeated same release                             | Stable identity and earliest first-seen remain unchanged; later timestamps never move first-seen forward                                      |
| Stronger publication evidence                     | Same identity; version only if canonical publication metadata changes under the existing versioning rules; first-seen unchanged               |
| Explicit correction/reissue                       | Same SourceItem lineage and a new version when content/metadata warrants it; explicit relationship evidence retained                          |
| Changed identifier without explicit relationship  | Quarantine/provenance inconsistency; do not guess merge or split                                                                              |
| Feed/schedule 304                                 | Complete poll/checkpoint with no artifact item/version/observation/metadata write                                                             |
| Page 304                                          | Reuse only prior validated page evidence for the same resolved key; no semantic write solely because of 304                                   |
| Crash before artifact commit                      | Full item transaction rolls back; replay processes it normally                                                                                |
| Crash after artifact commit but before checkpoint | Snapshot replays; receipt uniqueness, observation idempotency, content fingerprinting, and governed-decision uniqueness prevent duplicates    |
| Governed exclusion replay under same ruleset      | Same decision row and audit identity; no canonical write                                                                                      |
| Governed exclusion after ruleset change           | Retained bounded evidence is reclassified through the normal production services; old decision remains auditable                              |

Replay never invents publication evidence. Quarantine/dead-letter replay uses the original safe discovery reference and earliest observation where available.

## 13. Historical poll-evidence envelope

`connector_poll_runs.response_counts` stores an agency-owned, deterministic envelope:

```json
{
  "schemaVersion": "bea-poll-evidence-v1",
  "outcomeCounts": {
    "enumerated": 0,
    "accepted": 0,
    "unchanged": 0,
    "versioned": 0,
    "excluded": 0,
    "quarantined": 0
  },
  "auditDecisions": [
    {
      "decisionId": "sha256:...",
      "scopeKey": "rss:broad",
      "outcome": "excluded",
      "reasonCode": "BEA_NOT_IN_V1_ALLOWLIST",
      "rulesetVersion": "...",
      "configurationFingerprint": "sha256:...",
      "releaseExternalKey": null,
      "safeOfficialReference": "https://www.bea.gov/news/...",
      "firstObservedAt": "...",
      "lastObservedAt": "..."
    }
  ]
}
```

Rules:

- maximum 256 `auditDecisions`;
- maximum 128 KiB UTF-8 serialized payload;
- exactly at either limit succeeds;
- validation occurs before the poll-completion transaction;
- overflow fails closed, creates an operationally diagnosable failure/dead letter, and does not advance the checkpoint;
- no truncation, eviction, dynamic expansion, raw response, release body, credentials, unsafe URL, query, fragment, or arbitrary parser payload;
- legacy `{}` rows remain readable;
- deterministic field order/serialization is required for tests;
- `dead_lettered` is not a completed-poll item outcome: a dead-lettered scope job cannot produce a successful completion envelope.

This schema is BEA-specific and imports neither `bls-poll-evidence-v1` nor Fed poll-evidence types.

## 14. Fixture-to-production fidelity

### 14.1 Proven by authenticated Stage A fixtures

- parser-visible BEA RSS 2.0 structure and BEA-specific item fields;
- optional/empty fields and observed scheme-less official URL form;
- parser-visible GUID/link/publication fields as delivery evidence;
- durable `/news/YYYY/...` page shapes in the supplied captures;
- release-number formatting across the approved families;
- release-header publication evidence in supplied captures;
- GDP Advance, Second, and Third edition distinctions;
- combined GDP plus Corporate Profits as one release artifact;
- Personal Income and Outlays page semantics;
- monthly trade versus annual trade revision distinction;
- BEA/Census joint-publisher evidence for the trade family;
- schedule `News` versus `Data` content classification;
- explicit correction relationship evidence in the supplied historical example.

### 14.2 Parser-visible but not connector-transport-proven

- the saved RSS and browser HTML content at the time of manual capture;
- RSS publication strings/timezones as present in the captured bytes;
- canonical/PDF references visible in browser-saved pages;
- scheme-less/normalized URL content behavior;
- page structures after browser/manual capture transformations recorded in the fixture manifest.

Browser/manual captures do not prove HTTP status, redirects, headers, validators, content type, or runtime access.

### 14.3 Still unresolved for production

- successful BEA access from the eventual connector runtime;
- actual HTTP status and redirect chain for every configured endpoint;
- production `Content-Type` behavior;
- server-provided ETag and Last-Modified values;
- real conditional 304 behavior;
- second sequential/overlapping live RSS behavior;
- GUID stability across live snapshots;
- whether corrections reliably surface through the approved discovery flow;
- production volume relative to 256 decisions/128 KiB and the proposed 16 KiB per governed decision;
- deployment-time 403, 404, 429, 5xx, timeout, retry, and half-open behavior;
- current official automated-access guidance at live-gate time.

No unresolved transport fact is fabricated in Stage B deterministic tests.

## 15. Stage B offline RED-to-GREEN acceptance matrix

All tests use injected fake transport, clock, randomness, real temporary SQLite databases, committed migrations, authenticated Stage A fixtures, and the normal network guard.

| Area                        | RED test written first                                                                                                                           | Minimum GREEN behavior                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Configuration/registry      | Reject unknown scope, empty allowlist, malformed User-Agent, bad cadence/rate/attempt values, missing rights/governance refs; fingerprint stable | Exact two scopes, frozen six families/defaults, deterministic fingerprint                   |
| Migration                   | New nonexistent DB through `0001`/`0002`/`0003` plus proposed `0004`; repeat migrate; schema scans                                               | Correct order/version, FK/integrity clean, old schemas unchanged                            |
| HTTP headers                | Identifying User-Agent, conditional validators, approved hosts, no import-time network                                                           | Headers emitted through injected transport only                                             |
| Redirect/content type       | Safe BEA redirect, external/downgrade/loop, media mismatch, four-transmission accounting                                                         | Fail closed outside approved policy; every hop limiter-controlled                           |
| Fresh RSS                   | Authentic fixture through discovery/parser/orchestration                                                                                         | Eligible records processed via normal Stage A services                                      |
| Overlapping snapshot        | Repeated and partially overlapping items                                                                                                         | One stable receipt/item/version for unchanged content                                       |
| Allowlist/governance        | Every excluded family and schedule `Data` row                                                                                                    | Durable BEA decision + bounded audit evidence; no canonical write                           |
| Page reconciliation         | Missing identity/publication/grouping/provenance evidence                                                                                        | Minimum official HTML fetched; no PDF/body/media retrieval                                  |
| Identity convergence        | RSS/page/repeated observations plus conflicts/collisions                                                                                         | Final stable key before receipt; raw GUID never receipt key                                 |
| Receipt concurrency         | Sequential, concurrent, inverted observation/commit order                                                                                        | One receipt; atomic minimum first observation; never later                                  |
| GDP editions                | Advance/Second/Third same reference period                                                                                                       | Three distinct artifacts under frozen rules                                                 |
| Combined release            | GDP plus Corporate Profits                                                                                                                       | One item with component metadata, not component items                                       |
| PIO                         | Representative monthly PIO fixture                                                                                                               | Correct family, period, identity, publication, mapping                                      |
| Trade                       | Monthly and annual-revision fixtures                                                                                                             | Distinct artifacts; BEA owner; BEA+Census publisher evidence; both identifiers when present |
| Correction                  | Explicit official correction fixture                                                                                                             | Same lineage/new version when warranted; no inference from title/period/time                |
| Publication                 | Header > verified RSS > approved page date; absent/conflicts                                                                                     | Exact provenance/precision; no retrieval/schedule/Last-Modified/reference-period fallback   |
| Bootstrap                   | Seven-day boundaries and missing time                                                                                                            | Publication evidence only; missing evidence quarantines rather than appears new             |
| Malformed snapshot          | Bad RSS root/structure                                                                                                                           | Snapshot quarantine; checkpoint unchanged                                                   |
| Malformed item              | One bad item among valid items                                                                                                                   | Durable item quarantine; valid rows continue; completion allowed                            |
| Linked page 404             | Both sufficient and insufficient independent evidence                                                                                            | Continue only under the complete strict predicate; otherwise item quarantine                |
| 304                         | Feed, schedule, and page cases                                                                                                                   | Validators emitted; no semantic write; appropriate checkpoint completion                    |
| 403 circuit                 | Core RSS/required page, schedule, optional reference                                                                                             | Core opens circuit; supplemental/reference remains local                                    |
| Half-open                   | Competing workers and crashed probe owner                                                                                                        | One RSS probe; stale lease reclaim; success close/failure reopen                            |
| 429                         | Valid/invalid/missing Retry-After                                                                                                                | Shared pause; retry reacquires limiter                                                      |
| Timeout/5xx                 | Controlled clock/random sequence and exhaustion                                                                                                  | Deterministic delays; max four transmissions; dead letter; future eligibility               |
| Atomic artifact persistence | Failure injection at each receipt/item/version/observation/metadata/representation/ledger step                                                   | All commit or all roll back                                                                 |
| Poll completion             | Failure injection at poll evidence/checkpoint/health/lease/circuit close                                                                         | All commit or all roll back; no checkpoint-only success                                     |
| Crash/replay                | Before artifact commit and after artifact commit/before checkpoint                                                                               | Safe replay without duplicate item/version/observation                                      |
| Evidence bounds             | Below, exactly 256/128 KiB, and above each limit                                                                                                 | Exact limit passes; overflow blocks completion without truncation                           |
| Governed replay             | Restart, repeated decision, ruleset change                                                                                                       | Historical evidence survives; deterministic idempotent reconsideration                      |
| Product/scope guards        | Source scan and public-contract scan                                                                                                             | No analysis, API observations, Census runtime, universal framework, or canonical BEA fields |
| Regression                  | SEC/Fed acceptance and complete deterministic BLS suite                                                                                          | All remain green with no behavioral changes                                                 |

## 16. Proposed Stage B implementation sequence

This is sequencing guidance, not implementation authorization.

1. **B1 — runtime contracts and configuration:** BEA-only access, scope, outcome, validator, and evidence-envelope contracts; exact registry validation; no database writes.
2. **B2 — HTTP/access layer:** BEA client, shared limiter composition, conditional behavior, redirects, status policy, circuit transitions, and deterministic offline tests.
3. **B3 — migration and repositories:** only after review explicitly authorizes proposed migration `0004`; migration-from-zero, receipt convergence, metadata/representation/decision stores, scheduler store, failure injection.
4. **B4 — discovery and orchestration:** RSS/schedule adapters, bounded page reconciliation, one production poller/composition root, mixed outcomes, checkpoints, crash replay, 304.
5. **B5 — offline integration and regression:** complete Stage B matrix, network guard, coverage, SEC/Fed/BLS regression, documentation, and Production-Shape Review report.

No later step may import a source-specific BLS or Fed semantic class to make an earlier task easier.

## 17. Stage C entry criteria

BEA may request Stage C deterministic acceptance only when all of the following are true:

1. The exact two-scope production model and one `bea_production_pipeline_v1` path are implemented and documented.
2. All ordinary tests and CI are structurally offline; live enablement is absent or fail-closed and unexecuted.
3. Migration `0004`, if separately authorized, migrates a nonexistent database after `0001`–`0003`, repeats safely, and passes foreign-key/integrity checks.
4. Stable receipt uniqueness and inverted-order atomic earliest observation are proven.
5. Identity convergence occurs before receipt persistence; raw RSS GUID/link/order never becomes artifact identity.
6. Exact allowlist, GDP editions, combined releases, PIO, monthly/annual trade, joint publishers, and correction lineage match frozen Stage A semantics.
7. Publication precedence, precision, and prohibited fallbacks are proven, including seven-day boundaries.
8. Linked-page 404 continuation is proven only under the full mandatory-evidence predicate.
9. Redirect, content-type, 403, 404, 429, timeout, approved 5xx, retries, conditional requests, and 304 are deterministic and source-specific.
10. Multi-worker half-open ownership and stale-probe recovery are proven.
11. Artifact and poll-completion transactions pass failure injection at every write boundary.
12. Governed decisions survive restart, remain replayable, and fit deterministic bounds; overflow fails closed.
13. Mixed accepted/unchanged/versioned/excluded/quarantined snapshots complete only after all enumerable outcomes are durable.
14. Structural corruption, operational dead letter, evidence overflow, and lost lease block checkpoint advancement.
15. Crash/replay and repeated/overlapping snapshots produce no duplicate item, version, or same-run observation.
16. No release/PDF/statistical-data body is stored or retrieved beyond approved metadata-only HTML.
17. Source/scope/product-boundary scans are green.
18. Complete SEC and Federal Reserve acceptance plus deterministic BLS regression remain green.
19. Coverage, formatting, lint, TypeScript, full repository verification, and `git diff --check` are green.
20. A Production-Shape Review explicitly labels every behavior as fixture-proven, documented policy, or unresolved live fact.

Stage C deterministic acceptance does not authorize BEA live access. A later live fixture or smoke gate requires separate approval.

## 18. Cross-connector architecture audit

### 18.1 Current code audit at frozen Stage A

Targeted source scans found:

- no SEC runtime import or reference to BEA code;
- no Federal Reserve runtime import or reference to BEA code;
- no BEA runtime import or semantic reference to SEC or Federal Reserve code;
- no BEA-specific field in canonical contract definitions.

The accepted SEC fixture/test accommodation is not a runtime dependency and must remain only a test boundary.

### 18.2 Stage B design guard

This design:

- does not modify SEC, Federal Reserve, or BLS behavior;
- does not reopen BLS semantics or solve its source-access blocker;
- does not create Census runtime or persistence;
- reuses only provider-neutral transport, limiter, retry calculations, SQLite/transaction, canonical storage, and generic operational boundaries;
- proposes BEA-specific scheduler, poll evidence, metadata, decision, and orchestration types;
- does not create a universal statistical parser, identity engine, revision engine, scheduler, poller, metadata schema, or governed-decision table;
- keeps BEA identifiers, publishers, reference periods, editions, components, and correction relationships outside canonical `SourceItem`;
- does not couple SEC acceptance/runtime behavior to BEA runtime behavior;
- leaves committed migrations `0001`–`0003` unchanged.

Any implementation pressure to change a frozen connector, canonical contract, committed migration, or BEA Stage A semantic rule triggers the documented incompatibility stop procedure.

## 19. Design conclusion

BEA Stage B should use two scheduled scopes, bounded inline release-page reconciliation, existing provider-neutral infrastructure, and a small BEA-specific runtime layer. Migration `0004_bea_ingestion` appears necessary because stable receipt convergence, provider lineage/metadata, representations, scope state, page validators, and replayable recurring governed exclusions cannot safely live in mutable checkpoints or canonical fields.

The proposed migration is intentionally narrow and is not created by this design. No runtime implementation or live access may begin until separately authorized.
