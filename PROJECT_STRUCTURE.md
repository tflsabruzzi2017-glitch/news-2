# Project Structure and Architecture

## 1. Purpose

This document defines the target logical architecture and proposed repository structure for the bilingual US-market daily news product described in `PRD.md`. It is an architectural specification, not a generated scaffold. No implementation files or technology-specific framework choices are created by this document.

## 2. Architectural approach

The product uses a **modular application with background workers**. One codebase exposes three separately deployable runtime roles:

1. **Public web** — reader-facing editions, stories, archive, search, filters, and language switching.
2. **Editorial admin** — authenticated review, translation, ranking, source governance, correction, and publication controls.
3. **Background worker** — source collection and asynchronous processing.

The roles share domain modules and explicit contracts but have separate entry points, permissions, scaling policies, and deployment processes. This approach avoids premature microservices while allowing a high-volume or independently scaled module to be extracted later without rewriting its consumers.

## 3. Runtime topology

```text
Approved external sources
          |
          v
  Source connectors -----> Durable job queue <----- Scheduler
          |                        |
          v                        v
   Background workers ------> Domain services
                                   |
                    +--------------+--------------+
                    |              |              |
                    v              v              v
            Relational DB     Search index    Object storage
                    |              |              |
                    +--------------+--------------+
                                   |
                         Cache / read models
                              /         \
                             v           v
                      Public web    Editorial admin
```

### 3.1 System of record

The relational database is authoritative for sources, candidates, event clusters, stories, translations, editions, editorial state, automation rules, corrections, and audit events. Search and cache data are derived and can be rebuilt.

### 3.2 Asynchronous boundary

The durable job queue carries ingestion and processing work. Jobs include a stable idempotency key, attempt count, trace identifier, and bounded retry policy. A dead-letter or quarantine path preserves failed work for inspection.

### 3.3 Public delivery boundary

Published editions are immutable snapshots for ordinary reads. Corrections create versioned updates rather than mutating history invisibly. Public endpoints read published records or derived read models and cannot access draft editorial data.

## 4. Proposed repository structure

The following tree is the intended implementation layout. Directory names express ownership and dependency boundaries; the eventual framework may add conventional adapter files without changing these boundaries.

```text
/
├── apps/
│   ├── public-web/                 # Reader-facing application entry point
│   ├── editorial-admin/            # Authenticated editorial application
│   └── worker/                     # Schedulers and background job runners
├── packages/
│   ├── domain/                     # Business rules with no provider dependencies
│   │   ├── sources/
│   │   ├── candidates/
│   │   ├── clusters/
│   │   ├── stories/
│   │   ├── taxonomy/
│   │   ├── translations/
│   │   ├── ranking/
│   │   ├── editorial/
│   │   ├── editions/
│   │   ├── corrections/
│   │   ├── access-control/
│   │   └── audit/
│   ├── application/                # Use cases coordinating domain modules
│   │   ├── ingestion/
│   │   ├── processing/
│   │   ├── review/
│   │   ├── publication/
│   │   ├── discovery/
│   │   └── administration/
│   ├── contracts/                  # Versioned commands, events, DTOs, and ports
│   ├── connectors/                 # Provider-specific source adapters
│   │   ├── licensed-news/
│   │   ├── publisher-feeds/
│   │   ├── company-official/
│   │   └── government-official/
│   ├── infrastructure/             # DB, queue, search, cache, storage, and auth adapters
│   ├── ui/                         # Shared accessible UI primitives and bilingual patterns
│   ├── localization/               # Interface copy, terminology, locale, and formatting rules
│   ├── observability/               # Logs, metrics, traces, alerts, and audit helpers
│   ├── configuration/              # Validated, environment-aware configuration contracts
│   └── testing/                    # Shared fixtures, contract kits, and test utilities
├── database/
│   ├── migrations/                 # Forward database changes
│   ├── seeds/                      # Non-sensitive controlled taxonomy/reference data
│   └── policies/                   # Data access and retention policies
├── operations/
│   ├── deployment/                 # Declarative deployment definitions
│   ├── monitoring/                 # Dashboards, service objectives, and alert rules
│   ├── runbooks/                   # Publication, source, recovery, and incident procedures
│   └── security/                   # Threat model and operational security controls
├── tests/
│   ├── contract/
│   ├── integration/
│   ├── end-to-end/
│   ├── accessibility/
│   ├── performance/
│   └── recovery/
├── docs/
│   ├── architecture/               # Decisions, diagrams, module contracts
│   ├── editorial/                  # Source, translation, ranking, and correction policies
│   ├── product/                    # Product behavior and acceptance guidance
│   └── superpowers/specs/          # Approved brainstorming design records
├── PRD.md
└── PROJECT_STRUCTURE.md
```

## 5. Module responsibilities

### 5.1 Source Registry

**Purpose:** Own approved-source identity, trust review, licensing/display rights, ingestion configuration, rate limits, languages, paywall behavior, and operational state.

**Used by:** ingestion, editorial administration, provenance display, rights validation.

**Depends on:** source repository and audit port; never on a connector's internal payload model.

### 5.2 Ingestion

**Purpose:** Schedule and request content through approved connector contracts, validate transport-level metadata, and create canonical candidates.

**Used by:** worker runtime and source operations.

**Depends on:** Source Registry, connector ports, queue, candidate repository, observability.

### 5.3 Candidate Normalization

**Purpose:** Convert provider records into one canonical representation, normalize canonical URLs and timestamps, preserve raw provenance references, and reject incomplete payloads.

**Used by:** ingestion processing pipeline.

**Depends on:** canonical candidate contracts and validation policies.

### 5.4 Event Clustering and Deduplication

**Purpose:** Detect exact duplicates, identify substantially similar reports, and group related coverage without losing independent provenance.

**Used by:** ranking, editorial review, related-coverage display.

**Depends on:** candidates, sources, clusters, and similarity adapter ports.

### 5.5 Classification and Taxonomy

**Purpose:** Determine eligibility, primary section, and controlled tags for companies, tickers, private companies, IPO candidates, people, institutions, industries, policies, countries, commodities, and event types.

**Used by:** ranking, editions, search, editorial review.

**Depends on:** controlled taxonomy and entity-resolution ports.

### 5.6 Translation

**Purpose:** Prepare English and Simplified Chinese fields, preserve original text and language, enforce terminology rules, and track machine validation, editorial review, and publication-readiness states.

**Used by:** editorial workflow, publication, search indexing.

**Depends on:** translation provider port, localization terminology, translation repository.

### 5.7 Ranking

**Purpose:** Produce an explainable editorial ordering based on approved curation factors without generating investment advice, sentiment, or predicted price effects.

**Used by:** candidate queue and edition builder.

**Depends on:** candidates, clusters, sources, taxonomy, ranking policy.

### 5.8 Editorial Workflow

**Purpose:** Enforce lifecycle transitions, review-required and automatic-approval rules, role permissions, overrides, quarantine, and emergency controls.

**Used by:** editorial admin and worker automations.

**Depends on:** all processing states, access control, and audit.

### 5.9 Edition Management

**Purpose:** Build one canonical edition per Eastern publication date, assign unique stories and Top Stories, enforce bilingual/readiness rules, and record count exceptions.

**Used by:** editors, scheduler, publication.

**Depends on:** approved stories, taxonomy, editorial workflow, timezone service.

### 5.10 Publishing

**Purpose:** Atomically release complete edition snapshots, execute safe retries, version late corrections, and trigger cache refresh and search indexing.

**Used by:** scheduler and editorial emergency controls.

**Depends on:** editions, database transaction boundary, cache/search event ports, audit.

### 5.11 Search and Archive

**Purpose:** Build bilingual indexes and serve keyword, date, section, entity, topic, source, and language queries.

**Used by:** public web and editorial discovery.

**Depends on:** published stories and editions; it is not authoritative for publication state.

### 5.12 Corrections and Retractions

**Purpose:** Create visible versioned corrections, mark retractions, update derived views, and preserve the original audit chain.

**Used by:** editors, story pages, search.

**Depends on:** published story versions, access control, audit, search/cache events.

### 5.13 Authentication and Access Control

**Purpose:** Authenticate editorial users, authorize roles and actions, and provide a replaceable public-access policy boundary for future reader login.

**Used by:** all application entry points.

**Depends on:** identity-provider adapter and authorization policies; domain content does not depend on a specific identity vendor.

### 5.14 Audit and Observability

**Purpose:** Record editorial and automation actions, correlate processing jobs, expose service metrics, and alert on source or publication failures.

**Used by:** every module.

**Depends on:** append-only audit storage plus logging, metrics, and tracing ports.

## 6. Dependency rules

1. `domain` contains business rules and cannot import apps, connectors, infrastructure, or UI.
2. `application` coordinates domain behavior through interfaces defined in `contracts`.
3. `connectors` translate external source formats into canonical contracts; other modules cannot consume provider payloads directly.
4. `infrastructure` implements storage, queue, search, cache, object, identity, and external-service ports.
5. Apps compose use cases and presentation only; business rules do not live in route handlers, screens, or job runners.
6. Public web reads only published projections or public application use cases.
7. Editorial admin cannot bypass domain state-transition, rights, or audit rules.
8. Search and cache are disposable derivatives. The relational store remains authoritative.
9. Cross-module communication uses explicit calls within one process or versioned domain events through the queue; hidden shared-table coupling is prohibited.
10. A future service extraction must preserve the same contracts and ownership boundaries.

## 7. Canonical data model

### 7.1 Principal entities

| Entity | Owns |
|---|---|
| Source | identity, type, domains, trust state, rights, paywall, connector, review history |
| SourceItem | immutable provider identity, canonical URL, raw provenance reference, provider timestamps |
| Candidate | normalized headline/excerpt, language, eligibility and processing state |
| EventCluster | related candidates describing one event and their provenance relationships |
| EntityReference | company, ticker, private company, IPO candidate, person, institution, country, commodity, or policy identity |
| TaxonomyTerm | controlled section, topic, industry, event, and policy terms |
| Translation | locale-specific fields, original linkage, provider state, editor review, version |
| Story | selected canonical report, primary section, tags, provenance, editorial state |
| Edition | Eastern coverage date, publication time, state, story assignments, Top Stories, count exception |
| StoryVersion | published snapshot and later corrected or retracted version |
| AutomationRule | scoped approval behavior, eligibility conditions, owner, status, and history |
| AuditEvent | actor/rule, action, object, previous/new values, reason, timestamp, trace ID |
| EditorialUser | identity-provider subject, role assignments, active state |

### 7.2 Required invariants

- Each publication date has at most one canonical edition.
- Each story appears at most once in an edition.
- Each story has exactly one primary section when assigned to an edition.
- A published story has an approved source, valid rights state, canonical link, publication-ready English and Chinese versions, and provenance metadata. Publication readiness comes from editorial approval or a currently authorized automatic translation-quality rule.
- Published content cannot transition silently back to draft.
- Corrections and retractions create a new visible version and audit event.
- Automatic approval is valid only when a currently active rule matches an active approved source and all universal checks pass.
- Provider timestamps and system timestamps retain their timezone or UTC offset.

## 8. Processing pipeline

```text
schedule connector
  → fetch from approved source
  → validate and persist source item
  → normalize candidate
  → exact-deduplicate
  → cluster related coverage
  → classify eligibility, section, and entities
  → prepare English and Chinese versions
  → rank candidate
  → apply review-required or automatic-approval policy
  → assign eligible approved story to edition workspace
  → editorial changes and final readiness checks
  → atomically publish at 6:00 a.m. ET
  → refresh cache and index archive
  → monitor, correct, or retract
```

Every arrow represents a retryable, observable state transition. Processing can resume from the last completed stage without repeating irreversible actions.

## 9. Job and event design

### 9.1 Job categories

- connector scheduling and retrieval;
- candidate normalization;
- duplicate detection and clustering;
- classification and entity resolution;
- translation preparation;
- ranking refresh;
- automatic-rule evaluation;
- edition readiness validation;
- scheduled publication;
- cache refresh;
- search indexing or full reindexing;
- correction/retraction propagation; and
- source health and rights-review reminders.

### 9.2 Delivery guarantees

The queue may deliver a job more than once. Every consumer must therefore be idempotent. Stable natural or generated keys prevent duplicate source items, stories, editions, translations, and audit effects.

### 9.3 Failure routing

Transient failures retry with bounded exponential backoff. Permanent validation or policy failures enter quarantine with a machine-readable reason. Exhausted infrastructure failures enter a dead-letter workflow and alert operators. Editors can retry recoverable quarantined work after correction.

## 10. Public and editorial interface boundaries

### 10.1 Public web

Public web may request only:

- current and historical published editions;
- published story versions and provenance;
- related published coverage;
- public taxonomy and source profiles;
- bilingual search and filters; and
- public methodology, correction, privacy, and rights pages.

It cannot query draft candidates, internal rankings, automation rules, or private audit details.

### 10.2 Editorial admin

Editorial admin exposes role-authorized use cases for:

- candidate and cluster review;
- metadata and translation correction;
- ranking and section overrides;
- approval, rejection, quarantine, and edition assignment;
- source and rights governance;
- automation-rule configuration;
- correction and retraction publication;
- scheduler pause and emergency publication control; and
- operational and audit review.

## 11. Source connector contract

Every connector must:

1. accept only a validated active source configuration;
2. respect rate, usage, and licensing restrictions;
3. return canonical transport fields or explicit absence reasons;
4. preserve provider identifiers and canonical URLs;
5. report pagination or cursor state safely;
6. classify errors as retryable, terminal, authentication, rate-limit, rights, or schema errors;
7. expose health and last-success status; and
8. pass shared contract tests before activation.

Connector code cannot decide editorial eligibility, ranking, translation, or publication.

## 12. Storage responsibilities

- **Relational database:** authoritative transactional state and audit references.
- **Search index:** bilingual published discovery and editorial candidate discovery where authorized.
- **Cache:** public edition, story, taxonomy, and source-profile acceleration.
- **Object storage:** permitted publisher/source logos, licensed assets, export artifacts, and encrypted operational backups where appropriate.
- **Queue:** durable background job delivery and failure routing.

Raw external content retention must match source rights and retention policy. Storing a raw provider response does not grant public-display rights.

## 13. Security architecture

- Public, editorial, worker, and administrative roles use separate runtime identities.
- Editorial authorization follows least privilege and supports multifactor authentication through the identity provider.
- Administrative source, rights, automation, and publication-stop actions require elevated roles and audit entries.
- Secrets come from a managed secret store and are never committed.
- External payloads, URLs, excerpts, logos, and search input are untrusted and validated or sanitized at their boundaries.
- Public delivery cannot address private draft identifiers directly.
- Logs exclude source credentials, authentication tokens, and full licensed payloads unless an approved secure diagnostic policy permits them.

## 14. Observability and operations

### 14.1 Required metrics

- connector success, latency, rate limit, and freshness;
- candidate volume by source and processing state;
- duplicate and cluster rate;
- translation success and editor correction rate;
- review queue age and approval volume;
- edition readiness count and section distribution;
- scheduled publication success and lateness;
- cache hit rate and public latency;
- search latency, indexing lag, and zero-result rate; and
- correction, retraction, rights incident, and source suspension counts.

### 14.2 Required alerts

- scheduled edition not ready or not published by threshold;
- repeated connector authentication, schema, or rights failure;
- abnormal source volume or duplicate surge;
- translation backlog threatening edition readiness;
- database, queue, cache, object storage, or search degradation;
- failed correction/retraction propagation; and
- unauthorized or anomalous administrative activity.

### 14.3 Required runbooks

- failed or late edition;
- source outage or compromised source;
- incorrect automatic approval;
- translation-quality incident;
- duplicate or cluster failure;
- rights complaint or takedown;
- correction or retraction;
- search reindex;
- backup restore; and
- credential rotation.

## 15. Environment model

- **Local:** isolated developer services or safe substitutes; no production credentials or unrestricted licensed feeds.
- **Test:** automated unit and contract execution with deterministic fixtures.
- **Staging:** production-like topology, representative licensed test data, scheduled edition rehearsals, and access restricted to the team.
- **Production:** separately authorized identities, managed secrets, monitored backups, and change-controlled source and automation configuration.

Configuration is validated at startup. Missing or contradictory rights, timezone, source, or publication settings cause the affected capability to fail closed.

## 16. Testing structure

- Domain unit tests sit with their owning module.
- Connector contract tests use a shared compliance kit and provider fixtures.
- Integration tests validate real database, queue, search, cache, storage, and identity adapters in an isolated environment.
- End-to-end tests exercise reader and editor journeys across both locales.
- Accessibility tests cover both automated rules and manual assistive-technology workflows.
- Performance tests reproduce ingestion bursts, publication reads, and archive search.
- Recovery tests prove publication rollback, database restore, queue recovery, and index reconstruction.

No module is considered complete until its public contract, failure behavior, observability, and tests are defined.

## 17. Deployment and scaling path

Public web, editorial admin, and workers deploy independently from the same versioned codebase. Workers can scale by job category; public web can scale by request load; editorial admin can remain tightly access-controlled and low-volume.

If later scale requires service extraction, the preferred order is:

1. source ingestion/connectors;
2. search indexing and query;
3. translation processing; and
4. event clustering.

Edition, editorial, rights, and audit transactions should remain together until measured contention demonstrates a need to separate them.

## 18. Technology selection constraints

Specific languages, frameworks, cloud services, databases, queue products, search engines, and translation providers are deliberately deferred to the implementation plan. Selection must satisfy the contracts and quality requirements in this document and `PRD.md`, including:

- timezone-safe scheduling;
- transactional and idempotent publication;
- durable retryable jobs;
- bilingual full-text search;
- provider-neutral connectors;
- replaceable translation and identity adapters;
- WCAG 2.2 AA-capable interfaces;
- auditable role-based editorial controls; and
- local, staging, and recovery testing.

Deferring vendor choice prevents the product specification from being coupled to a service before cost, licensing, regional availability, and operational fit are evaluated.
