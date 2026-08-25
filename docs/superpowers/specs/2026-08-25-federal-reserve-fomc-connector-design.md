# Federal Reserve Board / FOMC Connector Design — Step 4.2

**Date:** 2026-08-25

**Status:** Consolidated design for final consistency review

**Prerequisite:** SEC EDGAR Step 4.1 is FIRST-DEPLOYMENT READY at operational acceptance commit `b6d0755`. Its approved runtime behavior is frozen unless changed by a separately approved bug fix or future feature.

## 1. Objective and product boundary

Step 4.2 ingests market-relevant official news from the Federal Reserve Board and the Federal Open Market Committee into the existing canonical `SourceItem` model. It uses only official Federal Reserve sources and preserves source identity, official publication evidence, retrieval provenance, rights metadata, versions, and auditable processing outcomes.

The connector performs no analysis, summarization, transcript extraction, translation, event clustering, sentiment, materiality or importance scoring, prediction, recommendation, or investment advice. It does not interpret changes in policy or compare one artifact with another.

### 1.1 Included content

- Monetary-policy announcements and decisions
- FOMC statements
- FOMC minutes
- Implementation notes
- Summary of Economic Projections and projection materials
- Official press-conference materials
- Separately published monetary-policy strategy statements and related official materials
- Monetary-policy and liquidity-related releases
- Banking and regulatory policy announcements
- Governed market-relevant series from the Other Announcements feed
- Speeches
- Testimony

### 1.2 Excluded content

- Routine enforcement actions
- Routine bank-application approvals and orders
- Routine personnel and administrative notices
- Statistical time-series and data feeds as standalone news ingestion
- Research papers and publications unless separately released through an approved official-news source
- Beige Book releases in Step 4.2
- Historical FOMC materials unless an explicit backfill mode is configured
- Filing bodies, full page bodies, PDF bodies, video, audio, external media, and transcript/content extraction

Filtering is based on explicit official feed, category, and versioned Source Registry rules. The connector never decides whether an individual item is important to investors.

## 2. Bounded reuse assessment

The approved architecture choice is bounded reuse with two small neutral extractions. It rejects both duplication of proven primitives and a speculative universal official-source framework.

### 2.1 Components reused directly without redesign

- Canonical `SourceItem`, `SourceItemVersion`, `SourceItemObservation`, entity-evidence, and provenanced-timestamp contracts
- `DiscoveryPort`, `DiscoveredSourceItem`, and existing ingestion ports
- HTTP transport, clock, rate-limiter, checkpoint, identity-ledger, quarantine, and dead-letter ports
- SQLite database adapter, transaction wrapper, and migration runner
- Canonical source-item, version, observation, and entity-evidence tables
- Generic connector poll-run, checkpoint, circuit-breaker, and rate-state tables
- Injected clocks, transports, randomness, deterministic fixtures, and the normal network guard
- Migration-from-zero and offline acceptance-test conventions

The Fed connector adds committed migrations. It does not edit the committed SEC migration or change the canonical database model.

### 2.2 Reusable infrastructure currently coupled to SEC

| Component | Decision |
|---|---|
| `SqliteSecRateLimiter` | Its implementation is source-keyed and provider-neutral. Generalize its name only, preserving behavior and compatibility. |
| Exponential-backoff, full-jitter, retry-delay, attempt-budget, and `Retry-After` helpers | Move only genuinely pure calculations to a neutral HTTP-policy module. |
| SEC HTTP client | Do not extract wholesale. Host rules, content validation, status meanings, CIK-specific outcomes, and result types are SEC-specific. |
| SEC scheduler store | Reuse the generic poll/checkpoint/circuit concepts, not the CIK health model or SEC scheduler implementation. |
| SEC ingestion store | Reuse canonical contracts and transaction principles, not the accession-ledger implementation or its mixed SEC persistence code. |
| SEC replay and observability | Reuse patterns and ports only. Fed identities, outcomes, and event vocabulary remain Fed-specific. |

### 2.3 Components that remain SEC-specific

CIK and accession identity, subject/submitting CIK provenance, archive URL construction, Submissions JSON parsing, filing-form and amendment selection, the SEC bootstrap implementation, discovery receipts and accession ledger, per-CIK health, SEC 403/404 meanings, SEC User-Agent/Fair Access rules, SEC metadata, SEC CLI composition, and the SEC live-smoke gate remain unchanged and SEC-specific.

### 2.4 Minimal prerequisite refactor

The prerequisite refactor is limited to:

1. Rename/generalize `SqliteSecRateLimiter` to `SqliteSourceRateLimiter` and retain `SqliteSecRateLimiter` as a compatibility export.
2. Move only pure exponential-backoff, full-jitter, retry-delay, `Retry-After`, and generic attempt-budget helpers into a neutral HTTP-policy module, with compatibility re-exports where required.

The rate-limiter change must preserve the persisted schema, `source_id` key semantics, rate calculations, pause behavior, concurrency behavior, SEC composition, and SEC runtime behavior. HTTP status classification, circuit meaning, 403/404 handling, and source-health semantics remain connector-specific.

This prerequisite is implemented and committed separately from all Fed work. The complete SEC regression and acceptance suites must be green before Fed implementation begins. No universal HTTP client, scheduler, ingestion framework, provider-metadata model, or connector lifecycle is extracted in Step 4.2.

### 2.5 Concrete Fed differences from SEC

The Fed connector must solve requirements that the SEC connector does not: overlapping RSS and calendar discovery, RSS/XML plus bounded HTML parsing, one artifact with multiple official representations, several artifacts linked to one meeting, official-time evidence that can improve after first discovery, independent endpoint health, and a governed filtered-item workflow for the broad Other Announcements category. These concrete differences are why SEC orchestration, CIK scheduling, status meanings, and persistence stores are not generalized or reused wholesale.

## 3. Official source registry

The connector uses these official sources:

| Scope key | Official source | Access method | Default decision |
|---|---|---|---|
| `press_monetary` | `https://www.federalreserve.gov/feeds/press_monetary.xml` | RSS | Include all valid entries |
| `press_bcreg` | `https://www.federalreserve.gov/feeds/press_bcreg.xml` | RSS | Include all valid policy announcements |
| `press_other` | `https://www.federalreserve.gov/feeds/press_other.xml` | RSS | Apply governed allowlist |
| `speeches` | `https://www.federalreserve.gov/feeds/speeches.xml` | RSS | Include all valid entries |
| `testimony` | `https://www.federalreserve.gov/feeds/testimony.xml` | RSS | Include all valid entries |
| `fomc_calendar` | `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm` | Official HTML | Bounded discovery and reconciliation |

The Board documents the category-specific feeds in its [official RSS catalog](https://www.federalreserve.gov/feeds/feeds.htm). Step 4.2 does not poll the overlapping All Press Releases feed. Excluded Enforcement Actions and Orders feeds are not configured.

Each scope has independent scheduling, lease, validators, checkpoint, and health. Failure of the optional `press_other` scope cannot block monetary, regulatory, speech, testimony, or calendar processing.

### 3.1 Governed Other Announcements

The Other Announcements feed is an official discovery source governed by a default-deny allowlist in the Source Registry. Rules may use only explicit, deterministic official evidence such as an approved release series, official category, exact title, anchored title pattern, or official source/path rule. Rules are narrow, versioned, reviewed, fingerprinted, and auditable. They are not keyword importance heuristics.

An unmatched item receives the processing outcome `filtered_other_announcement`. It is not silently discarded and is not treated as malformed data. The retained decision includes feed/source identity, official URL, official publication evidence when present, deterministic filter reason, identity evidence, safe raw-metadata reference, ruleset version, and active configuration fingerprint. A later ruleset may replay the retained record through the same production path where the retained evidence is sufficient.

## 4. Artifact model and deterministic identity

### 4.1 Canonical granularity

Every independently published official artifact is one canonical `SourceItem`. A statement, implementation note, SEP, minutes, press-conference artifact, or separate strategy statement is not a version or attachment of another artifact merely because it relates to the same meeting.

HTML and PDF links are representations of one artifact when explicit official structure identifies them as alternate formats of that artifact. They are separate items only when the Fed publishes them as genuinely distinct artifacts. Convergence relies on explicit feed/calendar/page relationships and identity-resolution rules, not filename-extension replacement or broad URL heuristics.

The connector stores meeting linkage as Fed-specific metadata:

- `meeting_key`
- meeting start date
- meeting end date
- meeting type when explicitly available
- artifact type
- optional `official_artifact_discriminator`

This linkage is not an `EventCluster` and does not depend on the future clustering system.

### 4.2 Identity rules

Canonical identity is deterministic and excludes headline, retrieval time, inferred importance, and mutable publication metadata.

For FOMC artifacts, the normal external identity basis is:

`Fed namespace + meeting_key + artifact_type + optional official_artifact_discriminator`

The optional discriminator supports multiple independently published artifacts of the same type for one meeting. It may be derived only from stable official Fed structure or identity evidence, such as an explicit official identifier or deterministic official calendar grouping. It must not be invented from mutable text or observation order.

For non-FOMC releases, speeches, and testimony:

1. Prefer a publisher-supplied stable identifier when the endpoint's versioned identity policy and deterministic fixtures establish that it is stable.
2. Otherwise use a conservatively normalized canonical Federal Reserve URL.

A URL-derived key is recorded as `canonical_url_fallback`, never described as an official GUID. Conservative normalization validates HTTPS and an approved Fed host, removes no meaningful path or query data, preserves path case and segments, and does not discard parameters without an explicit versioned rule. Cross-feed and HTML/PDF convergence uses explicit identity-resolution evidence rather than aggressive URL normalization.

### 4.3 Representations and provenance

Each artifact has one primary official URL and may have alternate official representations with format, media type, relationship evidence, discovery source, and retrieval provenance. Only official Fed HTML needed for bounded metadata reconciliation may be retrieved. PDF and media URLs may be retained as representations, but their bodies are not downloaded.

Named Fed organizations, FOMC, and explicitly identified speakers may be stored as entity evidence. The connector does not infer companies, securities, market impact, or topic entities from artifact content.

## 5. Time and rights contracts

Publication provenance belongs to the artifact, not to whichever channel discovered it first. The fixed evidence precedence is:

1. Explicit artifact/page release datetime
2. RSS `pubDate`
3. Explicit calendar released date, retained at day precision

These values are official publication proxies, not guarantees of exact dissemination time. All available evidence and its origin, precision, and timezone are retained. Retrieval time is never substituted for absent publication evidence.

If lower-priority evidence creates an item and later reconciliation obtains higher-priority evidence, the same `SourceItem` is versioned under normal canonical version rules. `first_seen_at` remains unchanged. Irreconcilable evidence at the same precedence level is quarantined as a provenance inconsistency rather than silently overwritten.

- `first_seen_at` is the atomic minimum observation time presented by successful discovery contenders.
- `retrieved_at` is the actual retrieval time for the observation.
- `updated_at` is populated only from explicit artifact-level update evidence.
- `effective_at` remains null unless a separately approved structured rule captures genuine effectiveness semantics with provenance.
- Meeting dates, event dates, and speech-delivery dates never populate `effective_at` and never determine bootstrap eligibility.
- `original_language` is `en` only where explicit RSS or page language evidence supports it; otherwise it is null.

Unless an artifact states otherwise, Board-produced website information uses the Board public-domain rights policy with Board attribution. Third-party photographs, graphics, media, and linked materials remain excluded or require a separate rights policy. See the Board's [website disclaimer](https://www.federalreserve.gov/disclaimer.htm).

## 6. Connector components and flow

Each scope follows one production path:

`Source Registry -> scope lease -> conditional HTTP -> parser -> identity resolver -> governance decision -> bounded page reconciliation -> canonical mapper -> atomic persistence -> checkpoint`

The components are:

1. **Fed configuration and Source Registry adapter:** validates enabled scopes, endpoints, approved hosts, operational limits, rights references, rulesets, calendar scope, and fingerprints.
2. **Fed scheduler:** selects due scope keys while respecting the shared source request budget. Target intervals are not guaranteed cadences.
3. **Fed HTTP client:** applies the identifying User-Agent, connector-specific status policy, conditional validators, timeout, redirect restrictions, and shared rate limiter.
4. **RSS parser:** validates snapshot structure and emits Fed-specific discovered-artifact records without mapping directly to canonical storage.
5. **Calendar/materials parser:** enumerates only the configured current/recent scope and records explicit meeting/artifact relationships.
6. **Identity resolver:** converges official IDs, calendar artifacts, feed entries, and representations under the rules in Section 4.
7. **Governance filter:** applies category/source rules and the versioned Other Announcement allowlist.
8. **Page metadata reconciler:** retrieves the minimum official HTML needed for identity, canonical/alternate representations, explicit publication evidence, meeting/artifact metadata, and provenance.
9. **Canonical mapper:** emits the existing canonical contracts while keeping Fed-specific metadata separate.
10. **Fed repository:** persists per-artifact outcomes atomically and updates scope checkpoints only after complete durable processing.
11. **Replay and observability services:** replay retained failures/filtered decisions and emit operational events only.

Page reconciliation never stores the full page body, downloads PDF bodies, fetches video/audio/media, or extracts transcripts or article content. External media hosts are never fetched.

## 7. Persistence and transaction boundaries

The existing canonical and generic connector tables remain unchanged. A new Fed migration adds:

- `fed_endpoint_health`: scope health, lease, target cadence, validators, and failure count
- `fed_discovery_receipts`: unique artifact identity and earliest observation
- `fed_artifact_ledger`: latest processing outcome, canonical association where accepted, fingerprints, and observation bounds
- `fed_artifact_metadata`: identity basis, official identifier, artifact type, meeting metadata, category, and provenance
- `fed_artifact_representations`: primary and alternate official URLs and relationship evidence
- `fed_filter_decisions`: retained Other Announcement filter evidence and ruleset/configuration fingerprints

No separate meeting entity, ticker model, or EventCluster is introduced.

Discovery receipt uniqueness is enforced by database constraint under `(source_id, artifact_external_key)`. Conflict-safe insertion atomically applies:

`stored_first_observed_at = min(existing_first_observed_at, candidate_observed_at)`

The timestamp may move earlier when earlier evidence arrives and never moves later.

For an accepted artifact, the receipt, identity-ledger update, canonical item/version/observation, entity evidence, Fed metadata, representations, and processing outcome are persisted in one artifact-level transaction. Filtered and quarantined artifacts receive equivalent atomic receipt, ledger, and durable decision records without creating a publishable canonical item.

`accepted`, `unchanged`, `versioned`, `filtered`, and `quarantined` are processing outcomes, not immutable artifact lifecycle states. The ledger supports acceptance, later versioning from stronger official evidence, and subsequent unchanged observations without erasing history.

The entire feed/calendar snapshot is not one transaction. Its checkpoint advances only after every enumerable entry reaches a durable outcome. A crash before final completion replays safely without duplicate items or versions. Structural snapshot corruption and dead-lettered operational failure do not advance the checkpoint. A valid `304 Not Modified` completes the scope poll without artifact observations or versions.

## 8. Incremental polling, bootstrap, and calendar bounds

Recommended defaults are:

- 60-second target interval per RSS scope
- 60-second target interval for current FOMC calendar reconciliation
- Shared global limit of 1 request/second, burst capacity 1
- 20-second request timeout
- Four total attempts
- Full-jitter exponential delay with 1-second base and 30-second cap
- Seven-calendar-day bootstrap lookback

These are configurable conservative operating values, not Federal Reserve guarantees. Every request attempt, including a retry or page reconciliation request, reacquires the shared Fed request limiter.

Bootstrap eligibility is evaluated independently for each artifact using the approved publication-evidence hierarchy. The seven-day window never uses retrieval time, meeting date, event date, or speech-delivery date. Minutes released today remain eligible even when their meeting occurred weeks earlier.

Normal calendar discovery/reconciliation is bounded to the current year plus the immediately preceding year where needed to capture recent releases across a year boundary. This range only limits discovery work; it is never an artifact eligibility rule. Within that range, publication evidence alone controls bootstrap eligibility. Historical years require a separately explicit backfill mode with configured year/publication bounds and must not activate through normal polling.

Feed and calendar validators are stored per scope and emitted as `If-None-Match` and `If-Modified-Since` on later requests. Newly discovered or changed artifacts are reconciled only where additional official metadata is necessary.

## 9. Fed-specific failure semantics

These policies belong to the Fed Step 4.2 connector and are not inherited universal meanings from SEC:

- Transport failures, timeouts, HTTP 408/425/429/500/502/503/504: bounded retries using the approved neutral delay calculations.
- HTTP 429: extend the shared Fed request-budget pause using valid `Retry-After`; every retry reacquires the limiter.
- HTTP 403: open the connector-wide Fed access circuit and stop unrelated Fed scopes from issuing aggressive requests.
- Feed/calendar HTTP 404: endpoint source/configuration incident; do not create artifact quarantine records.
- Linked artifact-page HTTP 404: artifact reconciliation incident. An RSS-derived artifact may still be accepted when it already has sufficient identity and publication evidence.
- Other terminal HTTP status: connector-specific terminal operational incident.
- Unsafe redirect or redirect outside approved Fed hosts: terminal access/provenance incident; do not follow it.
- Malformed RSS/calendar snapshot structure: snapshot quarantine; no checkpoint advance.
- Malformed individual entry: artifact quarantine; valid sibling entries continue.
- Retry exhaustion: dead-letter the current scope job without permanently disabling future polls unless a separate health transition explicitly pauses or disables it.
- Optional Other Announcements failure: isolate it from all required scopes.

Quarantine and dead-letter records retain safe replay evidence. Replay uses the original deterministic identity and earliest-observation evidence and remains idempotent.

## 10. Configuration, CLI, and observability

The configuration includes source and delivery IDs, enabled scopes, exact endpoints, approved hosts, target intervals, global rate/burst settings, timeouts and attempt budget, backoff values, seven-day bootstrap, bounded calendar range, optional explicit backfill settings, identifying User-Agent, SQLite path, governance/rights references, connector version, Other ruleset, and configuration/ruleset fingerprints.

No personal or environment-specific User-Agent is hard-coded. Configuration validation rejects empty required scopes, duplicate scope keys, unsupported hosts or schemes, invalid operational bounds, absent governance/rights references, invalid calendar bounds, and an enabled Other feed without an approved nonempty ruleset.

The independent CLI provides:

- `validate-config`
- `poll-once`
- `poll-once --scope <scope-key>`
- `run`
- `replay-filtered <record-id>`
- `replay-quarantine <record-id>`
- `replay-dead-letter <job-id>`
- `health`

Targeted polling requires an enabled configured scope and uses the same production pipeline, limiter, persistence, validation, and checkpoint behavior. Graceful shutdown releases leases. Health output omits monitored contact information and unnecessary local paths.

Structured events and counters cover requests, outcomes, parsing, identity convergence, processing decisions, versions, filters, quarantines, dead letters, replays, checkpoints, scope health, and circuit state. They contain no materiality, importance, sentiment, analysis, prediction, recommendation, advice, or editorial score.

## 11. Deterministic acceptance criteria

All normal tests are offline. They use official-shaped RSS/HTML fixtures, fake/injected HTTP transport, injected clocks, deterministic randomness, real temporary SQLite databases, committed migrations, and the normal network guard.

- **FED-AC-01 — Approved scope:** exact approved feeds and calendar scope are ingested; enforcement, orders, routine administrative notices, statistical feeds, research, Beige Book, and unapproved sources are excluded.
- **FED-AC-02 — Canonical separation:** Fed-specific discovery and metadata remain separate from unchanged canonical contracts.
- **FED-AC-03 — Identity:** stable official identifiers are preferred; conservative URL fallback, FOMC discriminator, and forbidden mutable fields behave exactly as specified.
- **FED-AC-04 — Cross-discovery convergence:** RSS, calendar, and official HTML paths converge without duplicate items; explicit HTML/PDF representations converge correctly.
- **FED-AC-05 — Idempotency:** repeated and concurrent polling produces one item and atomic earliest-observation convergence, including inverted observation/commit order.
- **FED-AC-06 — Publication time:** precedence, precision, provenance, later stronger-evidence versioning, unchanged `first_seen_at`, and no retrieval-time fallback are proven.
- **FED-AC-07 — Bootstrap:** seven-day eligibility uses artifact publication evidence only; minutes and year-boundary cases prove meeting/event dates and calendar range do not control eligibility.
- **FED-AC-08 — Governance:** approved category behavior, Other ruleset fingerprints, audited filtering, retained evidence, deterministic reconsideration, and replay are proven.
- **FED-AC-09 — Atomic persistence:** mixed accepted/unchanged/versioned/filtered/quarantined snapshots, artifact transactions, version history, and processing-outcome transitions are proven.
- **FED-AC-10 — Checkpoint recovery:** all enumerable rows must be durable before checkpoint advance; crash, structural corruption, dead-letter, and valid 304 paths behave as specified.
- **FED-AC-11 — Access controls:** shared rate limiting, deterministic jitter, attempt budget, timeout, conditional validators, 429 pause, 403 circuit, endpoint 404, artifact-page 404, redirects, and future-poll eligibility are proven as Fed-specific policies.
- **FED-AC-12 — Scope isolation:** failure of Other Announcements or another individual scope does not corrupt or block unrelated scope progress except an explicitly connector-wide access circuit.
- **FED-AC-13 — Metadata-only retrieval:** only minimum necessary official HTML is fetched; no full body storage, PDF/media download, external-host fetch, or transcript/content extraction occurs.
- **FED-AC-14 — CLI/replay/observability:** targeted CLI uses the production path; replay is idempotent; health is redacted; events remain operational only.
- **FED-AC-15 — Product boundary:** no analysis, summarization, translation, clustering, sentiment, scoring, prediction, recommendation, advice, or other-source behavior exists.
- **FED-AC-16 — Release regression:** migration from zero, the complete Fed deterministic matrix, and the complete SEC FIRST-DEPLOYMENT READY regression/acceptance suites are green together.

Normal CI and test commands must be structurally unable to enable live Fed access. A source/scope scan is an acceptance guard, not a reason to redesign runtime architecture.

## 12. Implementation stages

### Stage 1 — Neutral prerequisite refactor

Implement only the rate-limiter rename/compatibility export and pure retry-policy extraction. Commit it separately. Run the complete SEC regression and acceptance suites. Do not begin Fed implementation until this behavior-preserving commit is green.

### Stage 2 — Fed contracts, configuration, and migration

Define Fed internal discovery contracts, configuration and ruleset validation, fingerprints, committed migration, and provider-specific repositories before orchestration.

### Stage 3 — Parsing, identity, time, and fixtures

Implement representative RSS/calendar/page-metadata fixtures, parsers, identity resolver, representation rules, discriminators, publication precedence, and bootstrap tests.

### Stage 4 — Fed access layer

Implement identifying headers, conditional HTTP, shared limiter, connector-specific retries/status policy, redirects, and circuit behavior using only the approved neutral primitives.

### Stage 5 — Governance and persistence

Implement category decisions, Other rules, filtered retention/replay evidence, receipt convergence, canonical mapping, versions, representations, and atomic artifact transactions.

### Stage 6 — Poll orchestration

Compose independent scope leases, HTTP, parsing, identity, governance, bounded page reconciliation, persistence, checkpointing, crash recovery, and failure isolation.

### Stage 7 — CLI, replay, observability, and documentation

Implement the independent production CLI, idempotent replay, structured operational events, connector documentation, and the opt-in live-smoke checklist.

### Stage 8 — Contract and deterministic acceptance suites

Prove FED-AC-01 through FED-AC-16 with explicit traceability and the normal network guard.

### Stage 9 — Release-candidate verification

From clean state and a nonexistent temporary SQLite path, run frozen install, migration from zero, database foreign-key/integrity/version checks, formatting, lint, TypeScript, all unit/integration/contract/acceptance suites, full repository verification, diff checks, and clean-tree review. Both the full Fed acceptance matrix and the existing SEC FIRST-DEPLOYMENT READY regression/acceptance state must be green.

Only after Stage 9 passes may the project request approval for an isolated, opt-in Fed live-smoke gate. The live gate is not implementation, never runs in normal CI, and is not authorized by this design approval alone.

## 13. Official references

- [Federal Reserve Board RSS feeds](https://www.federalreserve.gov/feeds/feeds.htm)
- [FOMC meeting calendars, statements, minutes, implementation notes, and projection materials](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm)
- [Federal Reserve monetary-policy landing page](https://www.federalreserve.gov/monetarypolicy.htm)
- [Federal Reserve speeches and testimony](https://www.federalreserve.gov/newsevents/speeches-testimony.htm)
- [Federal Reserve website disclaimer and rights policy](https://www.federalreserve.gov/disclaimer.htm)
