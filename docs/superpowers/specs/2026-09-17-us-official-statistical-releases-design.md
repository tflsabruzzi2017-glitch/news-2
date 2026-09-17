# Step 4.3 — U.S. Official Statistical Releases Design Report

**Date:** 2026-09-17  
**Status:** Approved and frozen for implementation planning  
**Connectors in scope:** Bureau of Labor Statistics (BLS), Bureau of Economic Analysis (BEA), and U.S. Census Bureau  
**Implementation order:** BLS reference slice, then independent BEA and Census adapters

## 1. Objective and product boundary

Step 4.3 adds official U.S. statistical release artifacts to the existing news-ingestion system. It ingests the official publication event—the release, correction, or separately scheduled release edition—not the underlying time-series observations.

The connectors remain pure-news connectors. They do not analyze data, compare values with expectations, calculate surprises, infer market impact, generate sentiment, score materiality or importance, predict prices, recommend securities, provide investment advice, summarize releases, translate content, or create event clusters.

V1 uses only official, free sources. It stores official identity and publication evidence, canonical and alternate official references, retrieval and first-observation provenance, provider metadata, revisions or corrections, rights evidence, and auditable processing outcomes. It does not ingest full datasets as news, download supporting spreadsheets merely to obtain observations, or turn individual economic-series values into `SourceItem` records.

### 1.1 Design goals

- Maximize timely coverage of a narrow, explicitly governed set of market-relevant official releases.
- Preserve the agencies' different publication, identity, correction, calendar, and access semantics.
- Reuse infrastructure already proven by SEC EDGAR Step 4.1 and Federal Reserve Step 4.2 without importing their provider semantics.
- Keep the existing canonical contracts unchanged.
- Prevent duplicate canonical items across overlapping official discovery surfaces and across the BEA/Census joint trade release.
- Keep all ordinary development and CI tests deterministic and offline.
- Require an independently authorized production-shape capture or live gate for each agency.

### 1.2 Explicit exclusions

- Statistical data APIs and series observations as standalone news items
- Market analysis, commentary, consensus comparison, or surprise calculations
- Ticker or company-impact inference
- Event clustering
- Automatic summaries or translations
- Historical archive crawling outside an explicit bounded backfill mode
- Full PDF, spreadsheet, table, chart, video, audio, or other supporting-asset body ingestion unless separately approved
- Non-allowlisted release families

## 2. Reuse audit and architectural boundaries

The approved approach is **BLS reference slice, then independent BEA and Census adapters**. BLS proves whether existing infrastructure can be reused; BLS does not define a statistical-source inheritance model.

### 2.1 Components reused directly

The following existing provider-neutral components should be reused without redesign:

- canonical `SourceItem`, `SourceItemVersion`, `SourceItemObservation`, entity-evidence, rights, and provenanced-time contracts;
- provider-neutral discovery and persistence ports;
- injected HTTP transport, clock, deterministic randomness, and network guard;
- `SqliteSourceRateLimiter` and pure retry/backoff/full-jitter/`Retry-After` calculations;
- SQLite adapter, transaction wrapper, and migration runner;
- generic canonical item, version, observation, and entity-evidence tables;
- generic `connector_poll_runs`, `connector_checkpoints`, circuit, rate-state, quarantine, and dead-letter boundaries;
- deterministic fixture, migration-from-zero, contract-test, and acceptance-test conventions.

Reuse of a storage boundary does not make the data stored in it provider-neutral. Each agency owns its own evidence schema and interpretation.

### 2.2 Components that remain agency-specific

Each connector independently owns:

- source registry entries and enabled scopes;
- discovery surfaces and parsing;
- artifact identity and collision handling;
- publication-time evidence and precedence;
- reference-period and release-edition semantics;
- combined-release behavior;
- correction, reissue, estimate, revision, and benchmark semantics;
- calendar reconciliation;
- allowed hosts, redirects, content types, and endpoint roles;
- HTTP status classification, circuit meaning, and source health;
- provider metadata and representations;
- governed exclusion identities and replay behavior;
- production-shape review and live acceptance.

There is no approved universal statistical parser, identity engine, revision engine, scheduler, orchestration layer, provider-metadata schema, or statistical connector framework. Similar-looking provider code is not sufficient evidence for extraction.

### 2.3 Extraction rule

A new neutral abstraction may be proposed only after:

1. BLS has reached deterministic Stage C acceptance;
2. BEA or Census independently needs the same behavior;
3. production evidence demonstrates genuinely identical stable semantics;
4. the extraction leaves source-specific rules outside the shared component; and
5. SEC and Federal Reserve regression evidence proves no behavioral change.

Until then, bounded duplication is safer than false generalization.

### 2.4 Frozen reference connectors

SEC EDGAR Step 4.1 and Federal Reserve Step 4.2 remain frozen FIRST-DEPLOYMENT READY references. Step 4.3 must not change their runtime behavior, identity rules, time semantics, persistence rules, scheduling, status meanings, acceptance criteria, or live gates. Migrations `0001_sec_edgar_ingestion` and `0002_federal_reserve_ingestion` are immutable.

If implementation discovers a genuine incompatibility with a frozen component or canonical contract, the affected task stops and records the incompatibility before proposing a change.

## 3. Release-artifact model

### 3.1 News entity

One canonical item represents one independently published official release artifact. The artifact may report many series, periods, tables, or revisions. Those internal data observations do not become separate news items.

HTML and PDF representations of the same official release normally converge to one `SourceItem`, with representations retained in provider-specific metadata. Supporting spreadsheets, text tables, charts, APIs, and datasets are references, not additional news items.

### 3.2 SourceItem lineage

The following concepts must remain distinct and must be proven per agency:

- a routine revision reported inside a later scheduled release;
- a corrected or reissued copy of the same release artifact;
- a separately scheduled estimate or edition;
- a benchmark or annual revision release;
- a dataset- or table-only correction.

There is no universal rule that preliminary, revised, second, or third estimates always form separate items. Each agency's approved rules below control its lineage.

### 3.3 Identity inputs

Identity may use only stable official artifact evidence. Headlines, retrieval time, observation order, mutable descriptions, inferred market importance, calendar position, and rotating current-page URLs cannot manufacture identity.

Where a composite fallback is allowed, every component must be explicitly resolved from official evidence. Ambiguous reference periods, unresolved editions, or collisions result in reconciliation or quarantine, not a guessed identity.

### 3.4 Time model

- `published_at` requires trustworthy official artifact-publication evidence.
- `first_seen_at` is the atomic earliest observation presented by successful contenders.
- `retrieved_at` records retrieval and never substitutes for publication time.
- `updated_at` requires explicit artifact-level update evidence.
- `effective_at` remains null unless a separately approved rule establishes genuine effectiveness semantics.
- Scheduled calendar time is `scheduled_for`, not `published_at`.
- HTTP `Last-Modified` is a transport validator, not publication evidence.

The seven-calendar-day bootstrap evaluates artifact publication evidence only. A schedule date, reference period, meeting/event date, page update date, or retrieval time cannot make an item eligible. Historical ingestion requires an explicit bounded backfill mode.

### 3.5 Provenance roles

Provider metadata must distinguish:

- ingestion owner;
- official publisher or co-publisher;
- sponsoring agency;
- contributing agency;
- discovery source and representation source.

These roles must not be collapsed. Sponsorship alone does not prove joint publication.

### 3.6 Persistence and processing outcomes

Accepted release persistence is artifact-atomic: discovery receipt, ledger state, canonical item, version, observation, entity evidence, provider metadata, representations, and relevant outcome references commit or roll back together.

Filtered, excluded, quarantined, dead-lettered, unchanged, and versioned are processing outcomes, not permanent artifact lifecycle states. The complete discovery snapshot is not one database transaction. A checkpoint advances only after every enumerable record has reached a durable outcome. Snapshot-level structural failure or dead-lettered operational failure prevents checkpoint advancement.

Governed exclusions must remain historically auditable. A latest mutable checkpoint is insufficient by itself.

## 4. BLS connector design

### 4.1 Official source map

| Surface                                                         | V1 role                                                                 | Identity authority                                                            | Retrieval boundary                                                           |
| --------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [BLS program news-release RSS feeds](https://www.bls.gov/feed/) | Primary discovery for configured release families                       | Discovery evidence only until production review proves a stable field         | RSS/XML metadata only                                                        |
| Current BLS news-release pages                                  | Reconciliation and current official metadata                            | Rotating current-page URL is not durable identity                             | Minimum official HTML metadata                                               |
| Period-specific BLS news-release archive pages                  | Durable artifact and representation evidence                            | Strong URL/period evidence after validation                                   | Minimum official HTML metadata; retain PDF link without downloading its body |
| BLS release calendar                                            | Scheduling, expected-release reconciliation, and release-window polling | Never canonical identity                                                      | Calendar metadata only                                                       |
| Official correction/erratum notices                             | Explicit lineage evidence                                               | Controls correction relationship only when official evidence is deterministic | Metadata and official references only                                        |

Exact program feed endpoints, namespaces, validators, redirects, content types, and current/archive link behavior are Stage A production evidence, not assumptions frozen by this report.

### 4.2 V1 allowlist

| Release family                         | Frequency | Why included                                 | Preferred identity evidence                         | Revision characteristics                                                           |
| -------------------------------------- | --------: | -------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Employment Situation                   |   Monthly | Official employment and unemployment release | Validated USDL number, then stable archive identity | Later monthly releases revise prior periods without rewriting the earlier artifact |
| Consumer Price Index                   |   Monthly | Official consumer-price release              | Validated USDL number, then stable archive identity | Routine revisions in later releases remain part of the later artifact              |
| Producer Price Index                   |   Monthly | Official producer-price release              | Validated USDL number, then stable archive identity | Same rule; corrections require explicit evidence                                   |
| Job Openings and Labor Turnover Survey |   Monthly | Official labor-demand release                | Validated USDL number, then stable archive identity | Routine revisions do not change prior item identity                                |
| Employment Cost Index                  | Quarterly | Official labor-cost release                  | Validated USDL number, then stable archive identity | Corrections and normal later revisions remain distinct concepts                    |
| Productivity and Costs — Preliminary   | Quarterly | Separately scheduled official edition        | USDL/archive identity plus explicit edition         | Separate artifact from the revised edition                                         |
| Productivity and Costs — Revised       | Quarterly | Separately scheduled official edition        | USDL/archive identity plus explicit edition         | Separate artifact from the preliminary edition                                     |
| U.S. Import and Export Price Indexes   |   Monthly | Official import/export price release         | Validated USDL number, then stable archive identity | Corrections require explicit relationship evidence                                 |

The Source Registry uses an exact configuration-driven allowlist. Raw series/API observations and all non-allowlisted release families receive governed outcomes rather than canonical items.

### 4.3 Identity

Identity precedence is:

1. validated official USDL number;
2. validated period-specific BLS archive identity;
3. deterministic `program + official reference period + official release edition` fallback.

RSS GUIDs remain delivery evidence unless Stage A proves stronger semantics. Current-page URLs are rotating reconciliation references, never durable identity.

The fallback is permitted only when program, reference period, and edition are all explicit. Collision, ambiguous period, unknown material edition, or multiple possible artifacts must fail closed into provenance reconciliation/quarantine. Tests must prove that title, retrieval time, current-page URL, and temporal proximity do not affect identity.

### 4.4 Publication and calendar semantics

Publication evidence precedence is:

1. explicit release-header datetime;
2. RSS `pubDate`, only after production review verifies its meaning and timezone.

The calendar supplies `scheduled_for` only. A page date without a trustworthy release-time contract remains at its evidenced precision; no time of day is invented. Retrieval time and HTTP `Last-Modified` are prohibited fallbacks.

Future calendar entries create no `SourceItem`. They may schedule release-window polling and later reconcile against a published artifact.

### 4.5 Revision and correction semantics

- A routine revision inside a later scheduled release does not rewrite the earlier `SourceItem`.
- Productivity preliminary and revised editions are separate official publication artifacts.
- A corrected or reissued copy of the same BLS release versions the same lineage only when explicit official correction/reissue evidence proves the relationship.
- A correction with a different release identifier or separate page is neither automatically the same item nor automatically a new item.
- A dataset/table-only correction is not a new news item.

Stage A must include at least one real production-shaped BLS correction/erratum example. Matching title, reference period, similar archive URL, current-page URL, or temporal proximity is insufficient lineage evidence.

### 4.6 Governed outcomes and audit boundary

Non-allowlisted BLS discoveries receive a deterministic exclusion reason with ruleset/configuration fingerprint and safe official evidence. BLS first attempts to use its bounded `bls-poll-evidence-v1` envelope in the generic append-only poll-run boundary. It must not import Fed evidence types or scheduler details.

Stage B must prove restart durability, prior-run retention after later checkpoint changes, atomic completion/checkpoint/health/lease behavior, deterministic bounds, and fail-closed overflow. If normal BLS production scope cannot fit safely, implementation stops for a separate persistence decision rather than silently enlarging the envelope.

### 4.7 BLS production evidence gaps

Before the parser can be production-ready, Stage A must capture representative official production-shaped evidence for all approved program feeds and verify:

- exact RSS structure, namespaces, title/link/description behavior;
- `pubDate` semantics, timezone, and precision;
- GUID presence and stability characteristics;
- repeated-snapshot and duplicate discovery behavior;
- release-page and archive-link behavior;
- USDL authority, normalization, uniqueness, and conflicts;
- HTML/PDF relationship;
- malformed-item versus malformed-feed boundaries;
- correction/reissue lineage;
- content types, redirects, validators, and access guidance.

Any live fixture capture requires separate BLS-specific authorization and is not production ingestion.

## 5. BEA connector design

### 5.1 Official source map

| Surface                                                                     | V1 role                                                                                  | Identity authority                                                  | Retrieval boundary                          |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------- |
| BEA general news RSS                                                        | Primary broad discovery                                                                  | GUID/taxonomy remain discovery evidence until BEA production review | RSS/XML metadata only                       |
| [BEA news release schedule](https://www.bea.gov/news/schedule/)             | Scheduling, `News`/`Data` distinction, release-window polling                            | Never canonical identity                                            | Schedule metadata only                      |
| Durable `/news/YYYY/...` release pages                                      | Primary artifact, release-number, combined-release, publication, and provenance evidence | Strongest page identity evidence after validation                   | Minimum official HTML metadata              |
| Official correction/errata notices                                          | Explicit correction relationship evidence                                                | Controls lineage when deterministic                                 | Metadata and references only                |
| [BEA API/developer resources](https://www.bea.gov/resources/for-developers) | Reference only                                                                           | Not news identity                                                   | No API observations as `SourceItem` records |

### 5.2 V1 allowlist

| Release family                                                   | Frequency | Inclusion and edition rule                                               | Revision characteristics                            |
| ---------------------------------------------------------------- | --------: | ------------------------------------------------------------------------ | --------------------------------------------------- |
| Gross Domestic Product — Advance Estimate                        | Quarterly | Separate official BEA release artifact                                   | Later Second/Third estimates are separate artifacts |
| Gross Domestic Product — Second Estimate                         | Quarterly | Separate artifact; may include Corporate Profits                         | One combined official release remains one item      |
| Gross Domestic Product — Third Estimate                          | Quarterly | Separate artifact; may include additional officially combined components | One combined official release remains one item      |
| Personal Income and Outlays                                      |   Monthly | One item per officially published monthly or combined BEA release        | Later monthly release is a new artifact             |
| U.S. International Trade in Goods and Services                   |   Monthly | BEA-owned joint release in V1                                            | One BEA lineage per monthly release                 |
| U.S. International Trade in Goods and Services — Annual Revision |    Annual | Separately published approved artifact                                   | Separate from monthly releases                      |

Independent Corporate Profits, state, industry, international-transactions, and other non-allowlisted releases remain excluded even if similar components have appeared inside an eligible combined GDP release.

### 5.3 Combined-release rule

One official combined BEA release containing an allowlisted GDP edition as its governing release family creates one canonical artifact. Otherwise-excluded sections inside that release do not split it, exclude it, or create component items. Provider metadata may retain the explicitly published component set.

A standalone excluded component does not become eligible because it appeared inside a previous combined release. Classification relies on deterministic official structure and edition evidence, not fuzzy title matching. An ambiguous combined release with no resolvable governing allowlisted edition must not proceed canonically.

### 5.4 Identity

Identity precedence is:

1. validated official BEA release number;
2. validated durable BEA release-page identity;
3. deterministic composite fallback using explicitly resolved official release family, reference period, and edition.

Stage A must prove release-number production behavior across GDP Advance, Second, and Third Estimates; PIO; monthly International Trade; and its Annual Revision. It must verify source location, dash/spacing normalization, supported-scope uniqueness, correction behavior, and disagreements among RSS, taxonomy, schedule, and durable page.

The durable official release page/header outranks discovery ordering or inferred taxonomy. Conflicting trustworthy release numbers produce provenance inconsistency/quarantine. Headline inference cannot repair the conflict.

### 5.5 Publication, schedule, and bootstrap semantics

Publication evidence precedence is:

1. explicit release-header datetime;
2. RSS publication datetime after BEA-specific production verification;
3. another separately approved explicit artifact publication field, retained at its actual precision.

The schedule's `News` versus `Data` distinction is preserved. Schedule time is `scheduled_for`, never publication time. Retrieval time and HTTP `Last-Modified` are prohibited fallbacks. The seven-day bootstrap uses actual artifact publication evidence only.

### 5.6 Estimate, revision, and correction semantics

- GDP Advance, Second, and Third Estimates are separate BEA release artifacts.
- A planned revision inside a later scheduled release creates that later release's separate item; it does not version the earlier item.
- A corrected/reissued copy of the same release versions the same lineage only when explicit BEA relationship evidence proves it.
- A dataset- or table-only correction does not create a news item.
- A correction with a changed release number is not classified from the number alone.

Stage A must capture at least one real BEA correction/errata shape. Headline, period, similar URL, release-number equality, or temporal proximity alone cannot establish lineage.

### 5.7 Joint trade-release ownership

For **U.S. International Trade in Goods and Services** only:

- `joint_release_owner_v1 = BEA`;
- BEA owns discovery, identity resolution, versioning, and canonical creation;
- BEA is an official publisher;
- U.S. Census Bureau is retained as an official joint publisher;
- BEA release identifier is retained;
- Census/CB release identifier is retained when present as provenance and reconciliation evidence;
- revisions remain in the BEA-owned lineage;
- no Census-owned duplicate item is created.

This is an ingestion-ownership rule, not a claim that Census is non-authoritative. It does not apply automatically to Advance Economic Indicators, Census-only trade releases, BEA international-transactions releases, or other joint products. Changing ownership later requires an explicit governance and migration decision.

### 5.8 Governed exclusions

BEA's broad RSS may generate recurring exclusions that exceed the bounded poll-run audit envelope or require later reconsideration. A narrowly BEA-specific governed-decision repository is approved in principle but not approved for migration.

Before proposing it, the persistence plan must prove the generic envelope is insufficient and define identity/deduplication, first/last observation, ruleset fingerprint, replay, bounded payload, safe diagnostics, checkpoint atomicity, retention, restart behavior, and repeated-discovery suppression. It must not create a universal statistical-exclusion table.

### 5.9 BEA production evidence gaps

Stage A must verify:

- RSS XML/namespaces, item structure, taxonomy/product evidence, links, GUID behavior, and repeated snapshots;
- publication datetime meaning and timezone;
- release-number behavior and collisions across the approved allowlist;
- combined-release grouping and component metadata;
- correction/errata lineage from a real example;
- `News` versus `Data` schedule behavior;
- redirects, content types, validators, and current official access guidance;
- malformed-item versus malformed-feed boundaries.

No BLS RSS, identity, or revision assumption may be inherited.

## 6. Census connector design

### 6.1 Official source map

| Surface                                                         | V1 role                                                              | Identity authority                                             | Retrieval boundary                                      |
| --------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------- |
| Census Economic Indicators RSS                                  | Primary broad discovery                                              | GUID remains discovery evidence until Census production review | RSS/XML metadata only                                   |
| Census Economic Indicators calendar                             | Scheduling and expectation grouping                                  | Event ID is never artifact identity                            | Calendar metadata only                                  |
| Current program release pages                                   | Discovery and reconciliation                                         | Rotating current path is not durable identity                  | Minimum official HTML metadata                          |
| Stable period-specific official release/archive representations | Primary release-number, period, publication, and provenance evidence | Strong identity evidence after validation                      | Metadata and official references only                   |
| XLSX/text/tables/APIs                                           | Supporting references                                                | Never separate news identity                                   | Bodies and observations excluded from V1 news ingestion |

The official high-level references are the [Census feeds catalog](https://www.census.gov/about/contact-us/feeds.html) and [Economic Indicators API documentation](https://www.census.gov/data/developers/data-sets/economic-indicators.html). Exact production endpoints and behavior remain Stage A evidence.

### 6.2 V1 allowlist

| Release family                                                                    | Frequency | Inclusion rule                                                                 | Revision characteristics                                   |
| --------------------------------------------------------------------------------- | --------: | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Advance Monthly Sales for Retail and Food Services                                |   Monthly | Exact program/edition match                                                    | Routine revisions appear in later artifacts                |
| New Residential Construction                                                      |   Monthly | Exact release-family match; provenance roles determined from official evidence | One official combined release is one item                  |
| New Residential Sales                                                             |   Monthly | Exact release-family match                                                     | Explicit Census/HUD joint-publication evidence is retained |
| Advance Report on Durable Goods Manufacturers' Shipments, Inventories, and Orders |   Monthly | Advance Durable Goods only                                                     | Full M3 is a distinct, excluded release class              |
| Value of Construction Put in Place                                                |   Monthly | Exact Construction Spending release-family match                               | Later routine revisions do not rewrite prior items         |

Full M3, non-allowlisted indicators, data-only publications, unapproved editions, and the BEA-owned joint trade release receive governed non-ingestion outcomes.

### 6.3 Calendar/event semantics

A Census calendar event groups expected publication rows; it is not a published artifact identity. Multiple reference-period rows may share one event and later converge to one official release. Final grouping comes from valid published release evidence.

Stage A must cover one- and multiple-period event groups, a corresponding published artifact, stale evidence, suspension/delay, and calendar/release period conflict. Valid published evidence outranks stale expectation grouping. Irreconcilable provenance quarantines; the connector does not force the calendar grouping onto the artifact.

Future calendar entries create no canonical items. Calendar time remains `scheduled_for` and cannot be combined with a page date to invent a publication datetime.

### 6.4 Identity

Identity precedence is:

1. validated official Census/CB release number;
2. validated stable period-specific official Census release/archive identity;
3. deterministic composite fallback using explicitly resolved release family, complete reference-period set, and edition.

Stage A must prove CB-number behavior separately for all five allowlisted families, including its HTML/PDF/text location, normalization, uniqueness, correction behavior, and disagreements among RSS, calendar, current page, and archive.

Current rotating paths and calendar event IDs never become durable identity. Trustworthy release-number conflicts quarantine rather than being repaired from title, date, or month. The fallback fails closed if periods are incomplete, edition is unresolved, or multiple artifacts may match.

### 6.5 Publication semantics

Publication evidence precedence is:

1. explicit release-header datetime;
2. verified Census RSS publication time;
3. another separately approved explicit artifact publication field, retained at its true precision.

Calendar time, retrieval time, and HTTP `Last-Modified` cannot become publication time. The seven-day bootstrap is based only on actual artifact publication evidence.

### 6.6 Revision and correction semantics

- A routine prior-period revision in a later normal release belongs to the later release artifact.
- A same-artifact correction/reissue versions the same lineage only when explicit official evidence proves it.
- A supporting-table-only correction is retained as a provider correction reference but does not automatically version or create an item.
- An API/dataset-only correction creates no news item.
- Separately published annual or benchmark revisions require explicit future allowlist approval.

Stage A must capture at least two materially different production correction shapes: one artifact-affecting/program correction and one supporting-table-only correction.

### 6.7 Publisher and sponsor provenance

Census is the V1 ingestion owner for the five approved release families unless a later explicit rule says otherwise. New Residential Sales may retain Census and HUD as joint publishers where the artifact explicitly states joint release. For New Residential Construction or another family, a `Sponsored By` element alone does not prove co-publication.

Provider metadata therefore retains ingestion owner, publisher/co-publisher, sponsor, and contributor as distinct roles. HUD evidence cannot create a second HUD-owned canonical item.

### 6.8 BEA-owned joint trade exclusion

If Census discovery encounters **U.S. International Trade in Goods and Services** through its calendar, Foreign Trade schedule, release link, or another approved surface, it records:

`excluded_joint_release_owned_by_bea`

The decision is deterministic, auditable, ruleset-versioned, and replayable where retained evidence permits. It preserves Census provenance and identifiers but creates no Census canonical item, version lineage, or duplicate publication.

### 6.9 Census access policy

Census requires a source-specific conservative automated-access policy with an identifying User-Agent and monitored contact. Approved official hostnames must be used; direct Census IP addresses are prohibited. Multiple scopes cannot bypass the one agency-wide request budget.

Stage A verifies current official guidance and production behavior before live authorization. Stage B classifies 429/403 behavior and backoff conservatively. BLS, BEA, Fed, and SEC numerical policies are not inherited.

### 6.10 Governed exclusions

Recurring Full M3, BEA-owned trade, non-allowlisted, data-only, and out-of-scope edition discoveries may require a Census-specific governed-decision repository. No migration is approved.

The persistence proposal must prove the generic poll-run envelope is insufficient and define identity, recurrence/deduplication, restart durability, bounded retention, replay, safe diagnostics, checkpoint atomicity, and cross-RSS/calendar duplicate handling. Similarity to BEA alone does not justify a shared table.

### 6.11 Census production evidence gaps

Stage A must verify:

- broad RSS and calendar production shapes, namespaces, links, GUID/event behavior, and repeated snapshots;
- CB-number authority independently across the five approved families;
- one- and multiple-period event grouping, suspension/delay, stale evidence, and period conflicts;
- official publisher versus sponsor evidence for both residential families;
- HTML/PDF/text representation agreement;
- the two required correction shapes;
- joint-trade exclusion evidence;
- publication-time meaning;
- redirects, validators, content types, and current automated-access guidance;
- malformed-item versus malformed-feed boundaries.

## 7. Cross-agency access and polling design

The following values are conservative initial design defaults, not proven production limits and not permission to approach any documented maximum.

| Agency | Global request budget | Burst |    Timeout | Total attempts | Ordinary discovery target | Release-window target | Calendar target |
| ------ | --------------------: | ----: | ---------: | -------------: | ------------------------: | --------------------: | --------------: |
| BLS    |      1 request/second |     1 | 20 seconds |              4 |                 5 minutes |            60 seconds |         6 hours |
| BEA    |   1 request/2 seconds |     1 | 20 seconds |              4 |                 5 minutes |            60 seconds |         6 hours |
| Census |   1 request/5 seconds |     1 | 30 seconds |              3 |                10 minutes |            60 seconds |         6 hours |

Page reconciliation is triggered only when required identity, publication, edition, grouping, representation, or provenance evidence is missing. Targets are not guaranteed cadences. Release-window requests remain subordinate to the one agency-wide budget; multiple scopes or hosts cannot increase concurrency.

Before any agency's live gate, Production-Shape Review must verify current official access guidance and observed behavior. A more conservative official requirement, server signal, or valid `Retry-After` always wins.

### 7.1 Retry and pause defaults

Only approved transient transport failures, timeouts, selected 5xx responses, and 429 responses are retryable under bounded attempts, exponential backoff, and full jitter. Every retry reacquires the agency-wide limiter.

Valid `Retry-After` evidence outranks configured defaults. Without valid `Retry-After`, the initial shared-budget pauses are:

- BLS: 60 seconds;
- BEA: 60 seconds;
- Census: 300 seconds.

These values and the half-open defaults below remain connector policy, not shared retry primitives.

### 7.2 Circuit defaults

An authoritative discovery or required reconciliation endpoint returning 403 in a way that indicates source-level access control may open the agency-wide circuit. Initial half-open eligibility is 30 minutes for BLS and BEA and 60 minutes for Census, with one controlled probe.

An optional PDF, spreadsheet, chart, or non-required reference returning 403 does not automatically open the entire agency circuit. Each connector classifies endpoint role and follows its source-specific reconciliation policy unless evidence demonstrates an agency-wide block.

### 7.3 Conditional requests and 304

ETag and Last-Modified validators are stored per scope when supplied and emitted as conditional request headers. A valid 304 is a successful poll outcome: it may complete the poll and checkpoint without creating release observations, versions, or new artifacts.

## 8. Cross-agency failure semantics

Each connector owns its status and failure classification. The common desired outcomes are summarized below without turning them into universal code semantics.

| Condition                                              | Required design behavior                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Malformed discovery snapshot                           | Snapshot quarantine or failure; no checkpoint advancement                                |
| Malformed item inside enumerable valid snapshot        | Durable item quarantine; other items may complete                                        |
| Missing trustworthy publication evidence               | No retrieval-time fallback; reconcile or quarantine                                      |
| Identity, edition, grouping, or revision inconsistency | Provenance reconciliation/quarantine; never guess                                        |
| Feed/calendar 404                                      | Scope/source-configuration incident according to agency policy                           |
| Required release page 404                              | Reconcile/quarantine unless every mandatory fact is already independently established    |
| Optional/reference representation 404                  | Retain incident/reference outcome; do not invalidate a sufficient artifact automatically |
| Required authoritative endpoint 403                    | May open agency-wide access circuit                                                      |
| Optional representation 403                            | Agency-specific reconciliation; no automatic global circuit                              |
| 429                                                    | Honor valid `Retry-After`, pause shared agency budget, reacquire limiter before retry    |
| Selected 5xx/timeout/transport failure                 | Bounded retry, then dead-letter current scope job                                        |
| Retry exhaustion                                       | No checkpoint advancement; future polling remains eligible unless separately paused      |
| Content-type or redirect mismatch                      | Fail closed under agency-specific host/content policy                                    |

A linked official release-page 404 permits canonical ingestion only if other independently approved official evidence establishes all mandatory facts: allowlist eligibility, stable resolved identity, publication evidence, reference period/edition, provenance, and sufficient official representation/reference evidence. RSS title and link alone are insufficient.

## 9. Persistence architecture

### 9.1 Existing tables reused

Step 4.3 reuses the current canonical item/version/observation/entity tables and the generic connector poll-run, checkpoint, rate-state, circuit, quarantine, and dead-letter boundaries. It does not alter the global `SourceItem` contract.

### 9.2 Provider-specific persistence approved in principle

Each agency may require narrowly scoped tables for:

- scope health and leases;
- stable release discovery receipts;
- release ledger/history;
- versioned provider metadata;
- official representations;
- independently justified governed decisions.

Exact schemas belong to later persistence plans. There is no approved giant government/statistical metadata table or universal exclusion table.

### 9.3 Receipt and earliest-observation invariant

Receipt uniqueness uses the resolved stable agency-specific artifact identity, not raw RSS GUID, calendar ID, current-page URL, or delivery-channel identifier:

`(source_id, resolved_release_external_key)`

Concurrent observations atomically converge on:

`stored_first_observed_at = min(existing_first_observed_at, candidate_observed_at)`

Delivery identifiers remain provider evidence.

### 9.4 Transaction boundaries

For one accepted artifact, its receipt, ledger outcome, canonical item/version/observation, entity evidence, provider metadata, representations, rights references, and safe diagnostic references are atomic.

Poll completion atomically commits:

- the immutable historical poll-run evidence envelope;
- latest resumable checkpoint state;
- relevant scope health;
- lease completion/release.

Either all complete or none complete. An entire multi-item snapshot is not one artifact transaction.

### 9.5 Historical poll-run evidence

`connector_poll_runs.response_counts` is the common append-only storage boundary, not a general-purpose provider history database. It stores an explicit envelope with:

- agency-specific `schema_version`;
- bounded outcome counts;
- bounded `audit_decisions` required for historical proof.

Agency schemas are independent:

- `bls-poll-evidence-v1`;
- `bea-poll-evidence-v1`;
- `census-poll-evidence-v1`.

Readers remain compatible with legacy `{}`. The initial hard bounds are 256 audit decisions and 128 KiB serialized `response_counts` per completed poll. Exactly-at-limit succeeds. Overflow fails closed before checkpoint advancement, never truncates, never silently drops decisions, and never dynamically increases the limit.

Normal BLS production scope must prove it fits this envelope. If BEA or Census broad discovery cannot support durable item-level governance/replay within the bound, a separate provider-specific persistence proposal is required.

### 9.6 Governed-decision retention

The initial design recommendation is to retain governed exclusion decisions for 24 months after last observation, with unresolved incidents retained longer under operations policy. No automatic purge is authorized before Architecture & Regression Gate #1 reviews real volume and replay needs.

Only safe, bounded evidence is retained: source/scope, stable decision identity, official sanitized reference, reason, ruleset/configuration fingerprint, relevant official identifiers, first/last observation where approved, and replay state. Raw response bodies, unsafe URLs, credentials, and arbitrary parser payloads are prohibited.

### 9.7 Migration discipline

The following sequence is conceptual only:

- `0003_bls_ingestion`;
- `0004_bea_ingestion`;
- `0005_census_ingestion`.

BLS may propose a concrete `0003` during Stage B only after Stage A proves identity, metadata, receipt, ledger, audit, and production-shape requirements. BEA and Census migrations require their own persistence plans, especially for unresolved provider-specific governed-decision repositories.

No empty tables may be created to reserve numbers. If actual implementation order changes numbering, committed migrations remain immutable and the sequencing change is documented.

## 10. Production-Shape Review

Every agency maintains a fixture manifest. Each fixture and behavioral assertion records one evidence class:

- directly observed production behavior;
- officially documented behavior;
- conservative implementation policy;
- fixture-only assumption.

High-risk identity, publication, correction, grouping, redirect, or content-type behavior cannot remain fixture-only before deterministic acceptance is declared production-ready. Live fixture capture, when separately authorized, is bounded evidence collection and not production ingestion.

### 10.1 Required evidence matrix

| Evidence                     | BLS                                                    | BEA                                      | Census                                              |
| ---------------------------- | ------------------------------------------------------ | ---------------------------------------- | --------------------------------------------------- |
| RSS XML shape and namespaces | Required for each approved program feed                | Required for broad feed                  | Required for broad indicator feed                   |
| GUID behavior                | Prove presence/stability; default to delivery evidence | Prove independently                      | Prove independently                                 |
| Stable identity              | USDL/archive/fallback collisions                       | Release number/page/fallback collisions  | CB number/archive/fallback collisions               |
| Publication evidence         | Header, RSS time/timezone                              | Header, RSS time/timezone                | Header, RSS time/timezone                           |
| Calendar behavior            | Future schedule and reconciliation                     | `News`/`Data`, editions                  | Event grouping, multiple periods, suspended/delayed |
| Combined/grouping behavior   | Preliminary/revised editions                           | Combined GDP components                  | Combined periods/releases                           |
| Correction behavior          | At least one official erratum/correction               | At least one official erratum/correction | At least two different correction shapes            |
| Representation convergence   | Current/archive HTML and PDF                           | Durable release representations          | HTML/PDF/text; data files stay references           |
| Access behavior              | Guidance, validators, redirects, content types         | Same, BEA-specific                       | Same plus owner-identification protections          |
| Duplicate snapshots          | Repeated program feeds                                 | Repeated broad feed                      | Repeated RSS/calendar discoveries                   |
| Malformation boundary        | Item versus feed                                       | Item versus feed                         | Item versus feed/calendar structure                 |

## 11. Implementation sequence

This design does not authorize implementation. Once separately approved, work proceeds in the following frozen order.

### 11.1 Phase 1 — BLS reference slice

**Stage A — Production shape and semantic core**

- BLS-specific internal contracts behind existing provider-neutral ports;
- approved source registry scopes and exact allowlist;
- authorized production-shape capture and manifest, if required;
- RSS, calendar, and release-metadata fixtures;
- parsers;
- identity and collision handling;
- publication-time and bootstrap policy;
- correction/reissue and edition semantics;
- deterministic offline tests.

**Stage B — Access, persistence, and orchestration**

- BLS-specific HTTP/status/access policy;
- rate/circuit/validator behavior;
- concrete provider-specific migration proposal and implementation after approval;
- receipt, ledger, metadata, representation, and bounded evidence persistence;
- scheduling, checkpoint, replay, CLI, and one production pipeline;
- atomic mixed-outcome orchestration.

**Stage C — Deterministic acceptance and Production-Shape Review**

- complete BLS contract and acceptance matrix;
- migration from zero, integrity, and foreign-key verification;
- product/scope guards;
- Production-Shape Review closure;
- complete SEC/Fed regression;
- full repository verification.

**Stage D — controlled live smoke**

- requires separate BLS-specific authorization;
- uses an isolated migrated database and exact fail-closed live opt-in;
- proves real-source compatibility, persistence, validators when available, and second-poll idempotency;
- ends with an independent FIRST-DEPLOYMENT READY decision.

BLS must complete Stage C before BEA or Census materially depends on any newly proposed shared extraction.

### 11.2 Phase 2 — independent BEA and Census adapters

After BLS Stage C, BEA and Census may proceed partially in parallel, each with its own Stages A–C, contracts, fixtures, parser, identity, time, revision, access, persistence plan, orchestration, and acceptance matrix. Neither inherits BLS provider semantics.

### 11.3 Phase 3 — sequential live gates

The required live order is:

`BLS -> BEA -> Census`

Each live gate requires separate authorization and separate FIRST-DEPLOYMENT READY approval. Deterministic readiness or another agency's live success never authorizes live access.

### 11.4 Live guards

The intended fail-closed flags are separate exact opt-ins:

- `BLS_LIVE_ENABLED=true`;
- `BEA_LIVE_ENABLED=true`;
- `CENSUS_LIVE_ENABLED=true`.

Their exact parsing and composition behavior belongs to later implementation plans. Importing modules, running normal tests, or omitting/mis-setting a flag must never enable live transport.

## 12. Deterministic acceptance expectations

Each agency's acceptance matrix must prove:

- exact Source Registry scopes and V1 allowlist;
- provider-neutral canonical separation;
- deterministic stable identity and collision failure;
- cross-surface and HTML/PDF representation convergence;
- sequential and concurrent idempotency with atomic earliest observation;
- publication precedence, precision, and no retrieval-time fallback;
- seven-day publication-based bootstrap and explicit backfill;
- agency-specific revision/correction/edition semantics;
- governed exclusion auditability and replay;
- artifact-level atomic persistence and failure rollback;
- checkpoint/recovery behavior for mixed outcomes, crashes, structural failures, dead letters, and 304;
- agency-specific rate, retry, 429, 403, 404, redirect, content-type, and circuit behavior;
- required versus optional endpoint/representation handling;
- CLI/replay/health and redacted operational observability;
- metadata-only retrieval and rights boundaries;
- absence of analysis, summarization, translation, clustering, sentiment, scoring, prediction, recommendation, advice, and unrelated-source behavior;
- complete SEC and Federal Reserve regression remaining green.

## 13. Architecture & Regression Gate #1

Gate #1 runs only after BLS, BEA, and Census are each FIRST-DEPLOYMENT READY.

### 13.1 Required evidence

- complete SEC regression and acceptance;
- complete Federal Reserve regression and acceptance;
- complete BLS, BEA, and Census regression and acceptance;
- canonical contract drift report;
- shared-infrastructure drift report;
- per-agency identity/version invariant results;
- migration-from-zero, ordering, immutability, integrity, and foreign-key results;
- poll-run audit durability, boundedness, restart, and replay evidence;
- production-fixture manifests and live-smoke evidence;
- provider-specific types or semantics leaking into shared code;
- speculative or premature abstractions;
- infrastructure behavior duplicated across providers that is now demonstrably identical and stable.

### 13.2 Gate questions

1. Has any provider-specific identity, time, correction, calendar, governance, status, or health rule leaked into neutral infrastructure?
2. Has any shared abstraction accumulated conditional provider behavior that belongs in an adapter?
3. Is duplicated behavior truly identical under production evidence, or merely superficially similar?
4. Would extraction reduce duplication without changing frozen connector behavior or migrations?
5. Do bounded poll-run envelopes still satisfy each source's actual audit and replay volume?
6. Are provider-specific governed-decision repositories still justified and correctly scoped?
7. Do migrations preserve canonical separation and provider ownership?

Duplication may remain when semantics are not proven identical. No abstraction is approved merely because code looks similar.

## 14. BLS Stage A entry criteria

BLS Stage A may begin only after a separate explicit authorization and an implementation plan approved against this frozen report. Its entry criteria are:

1. SEC and Federal Reserve reference behavior remains frozen and their tracked state is clean.
2. No BEA or Census implementation, schema, or live work is bundled into BLS Stage A.
3. The exact BLS V1 allowlist and source registry scopes match Section 4.
4. A production-shape evidence-capture plan identifies the required feed, release, archive, calendar, correction, representation, content-type, redirect, validator, and access-guidance evidence.
5. Any live fixture capture has separate bounded authorization; otherwise Stage A remains offline and records the capture as blocked evidence.
6. BLS-specific contracts do not modify canonical contracts or import Fed-specific evidence/scheduler types.
7. Identity tests cover USDL, archive, composite fallback, collisions, ambiguous periods, unknown editions, and mutable forbidden inputs.
8. Publication tests cover header/RSS precedence, timezone and precision, no schedule/retrieval/Last-Modified fallback, and seven-day boundaries.
9. Revision tests use explicit official correction/reissue evidence and distinguish preliminary/revised Productivity editions.
10. Parser tests cover every allowlisted program, repeated snapshots, duplicate discovery, malformed item, and malformed feed.
11. No concrete BLS migration is implemented until Stage A evidence supports the Stage B persistence proposal.
12. Both live flags for the frozen SEC/Fed connectors and any future statistical live flags remain disabled during normal work.

## 15. Unresolved production evidence and deferred decisions

The following are intentionally unresolved. They must be answered by agency-specific Production-Shape Review rather than by assumption.

### 15.1 BLS

- exact program-feed XML structures, namespaces, GUID stability, and `pubDate` semantics;
- exact USDL normalization, uniqueness, and conflict behavior across the allowlist;
- rotating current-page to durable archive convergence;
- real correction/reissue relationship evidence;
- redirects, content types, validators, and current access guidance;
- whether normal governed exclusions fit the approved poll evidence bounds.

### 15.2 BEA

- broad RSS shape, GUID/taxonomy behavior, publication times, validators, redirects, and content types;
- release-number authority and collision behavior across all approved editions;
- production combined-release structures and ambiguous cases;
- real correction/errata relationship evidence;
- whether recurring exclusions require a BEA-specific governed-decision repository;
- exact safe record identity, replay, retention, and atomicity if that repository is needed.

### 15.3 Census

- RSS/calendar shape, GUID/event stability, validators, redirects, and content types;
- CB-number authority and conflicts across each approved program;
- calendar grouping for multiple periods, delays, suspensions, and stale/conflicting evidence;
- exact publisher versus sponsor evidence for the residential releases;
- two materially different correction shapes;
- current owner-identifying automated-access requirements and observed access behavior;
- whether recurring exclusions require a Census-specific governed-decision repository;
- cross-RSS/calendar exclusion identity and replay if that repository is needed.

### 15.4 Cross-agency

- whether any behavior warrants neutral extraction after BLS Stage C and independent BEA/Census evidence;
- actual production volume relative to 256 decisions and 128 KiB per poll;
- final concrete migration schemas and possibly adjusted numbering;
- governed-decision retention/purge policy after real operating evidence;
- live-smoke scope and operator procedure for each agency.

## 16. Frozen decisions summary

The following decisions are frozen for implementation planning:

- release artifacts, not statistical observations, are the news entity;
- BLS is the reference slice, not an inheritance model;
- BEA and Census are independent adapters;
- canonical contracts and migrations `0001`/`0002` remain unchanged;
- no universal statistical parser, identity, revision, scheduler, orchestration, metadata, or poll-evidence framework;
- each agency owns its identity, publication, revision, calendar, access, and failure rules;
- discovery identifiers do not become receipt keys before stable identity resolution;
- `first_seen_at` converges atomically to the earliest observation;
- seven-day bootstrap is publication-based for all three agencies;
- schedule, retrieval, and HTTP metadata never manufacture publication time;
- governed exclusions are deterministic, durable, bounded, and auditable;
- poll-run envelopes are agency-specific and bounded to 256 decisions/128 KiB;
- overflow fails closed without checkpoint advancement;
- BEA owns the V1 U.S. International Trade in Goods and Services canonical lineage while BEA and Census remain official joint publishers;
- Census records `excluded_joint_release_owned_by_bea` instead of creating a duplicate;
- migration numbers `0003`–`0005` are proposals, not implementation authorization;
- no live source access is authorized by this design;
- live gates are sequential: BLS, then BEA, then Census;
- Gate #1 occurs only after all three are FIRST-DEPLOYMENT READY.

## 17. Design status

Design Sections 1–5 and the approval refinements have been consolidated here. The architecture is frozen for implementation planning. No code, migration, connector, fixture capture, or live request is authorized by this document.

The next permitted step, only after separate approval, is a formal implementation plan for:

**BLS Stage A — Production Shape, Contracts, Parser, Identity, Publication Time, and Revision Semantics.**
