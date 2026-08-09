# Bilingual US-Market Daily News — Approved Design

**Date:** 2026-08-09

**Status:** Approved for requirements and architecture documentation

**Implementation status:** Not started

## Context

The project began as a concept for a global real-time financial-news site serving US-stock investors. Discovery changed the public delivery model: sources are collected continuously, but readers receive a newspaper-like edition of the prior US Eastern calendar day's news at 6:00 a.m. ET.

The product is bilingual in English and Simplified Chinese, worldwide in source coverage, and focused on material or credible potential impact on US financial markets. Coverage is not limited to publicly traded companies. Relevant private companies, IPO candidates, government bodies, political decisions, policy announcements, macroeconomics, geopolitics, commodities, and supply chains are eligible.

## Approved product design

- Publish one previous-day edition at 6:00 a.m. `America/New_York` each day.
- Target 40–50 unique stories on a normal day, with quality-based editorial exceptions.
- Highlight 8–10 Top Stories without duplicating them across sections.
- Use five flexible sections: Companies & Markets; Technology; Economy, Politics & Policy; Global & Geopolitics; Commodities & Supply Chains.
- Collect from a provider-neutral mix of licensed APIs and approved official or publisher feeds.
- Require formal source trust, rights, provenance, correction, and operational metadata.
- Combine automatic collection, normalization, deduplication, clustering, classification, translation, and ranking with human editorial control.
- Make review-required the default while allowing scoped automatic approval for trusted source/category rules.
- Publish approved content only; leave unreviewed review-required stories out at the deadline.
- Pre-generate English and Chinese versions before publication. Review-required stories need editorial translation approval; a scoped automatic workflow may use administrator-approved translation-quality validation, sampling, and audit rules.
- Require no reader account in v1, but preserve a replaceable access-control boundary for later optional or required login.
- Exclude analysis, investment advice, recommendations, sentiment scores, predictions, watchlists, alerts, and reader accounts from v1.

## Source-transparent story design

Readers need confidence in provenance and a path to deeper reporting. The approved hybrid attribution pattern therefore places compact attribution directly beneath the headline and expanded provenance at the end of the story page.

The upper attribution includes publisher, author when available, original time with timezone, and original language. The main action links directly to the canonical publisher article. The lower provenance panel includes publisher name and logo, source type, author, canonical URL, publication and retrieval times, original language, translation status, and correction/retraction state. The written source name always accompanies the logo.

Full text appears only when explicit licensing or the rights status of official public material permits republication. Otherwise the product shows a permitted headline and excerpt, complete attribution, and a canonical link. Related reliable coverage may be grouped by event, while each source retains independent attribution.

## Architecture alternatives considered

### Selected: modular application with background workers

One codebase provides separate public-web, editorial-admin, and worker runtimes. Strict domain, application, connector, infrastructure, UI, and contract boundaries keep responsibilities isolated. This offers the lowest reasonable v1 operational complexity and retains a path to later service extraction.

### Rejected for v1: serverless event pipeline

This approach would scale bursty ingestion efficiently, but distributed tracing, local testing, vendor limits, and many separately deployed functions would add complexity before workload characteristics are known.

### Rejected for v1: independent microservices

Microservices provide strong deployment and scaling isolation but impose unnecessary network, schema, deployment, and operational overhead for one initial product and team.

## Approved system design

Three runtime roles share explicit domain contracts:

- public web serves only published edition and archive data;
- editorial admin manages review, translations, sources, rules, corrections, and publication controls; and
- workers execute scheduled and asynchronous collection and processing.

The relational database is authoritative. A durable queue handles retryable jobs; the search index is a rebuildable bilingual projection; object storage contains only permitted assets and operational artifacts; and a cache accelerates public reads.

The processing sequence is:

`approved source → ingest → normalize → deduplicate/cluster → classify/tag → translate → rank → review or automatic-rule approval → assign edition → atomic publication → cache/index/archive`

Provider-specific connectors cannot own editorial decisions. Search and cache cannot own publication state. Public interfaces cannot read drafts. Editorial actions and automated transitions are auditable.

## Failure and safety design

- Retry transient source and infrastructure failures with bounded backoff.
- Quarantine malformed, unknown, unverifiable, duplicate, rights-conflicted, or incomplete candidates.
- Isolate failures so one source cannot block an edition.
- Require idempotency for jobs and publication.
- Publish atomically so readers see a complete new edition or the previous valid edition.
- Retry and alert on publication failure without generating duplicate editions.
- Preserve corrections and retractions as visible versions with audit history.
- Allow authorized operators to pause sources, rules, stories, sections, or scheduled publication.
- Fail closed when attribution, rights, bilingual readiness, or authorization is incomplete.

## Validation design

Validation includes domain unit tests, source connector contract tests, infrastructure integration tests, bilingual end-to-end workflows, accessibility testing, security testing, performance/load testing, and backup/recovery exercises. Staging must publish seven consecutive representative scheduled editions before launch.

Initial success targets are 99% of editions by 6:05 a.m. ET, 100% visible attribution and canonical links, fewer than 2% avoidable duplicates reaching review, fewer than 1% post-publication metadata or translation corrections, and no confirmed unlicensed full-text republication.

## Documentation outputs

- `PRD.md` is the authoritative product requirements document.
- `PROJECT_STRUCTURE.md` is the authoritative logical architecture and target repository structure.
- This file records the approved brainstorming decisions and alternatives.

No code, application scaffold, implementation dependency, or vendor selection is part of this design step.
