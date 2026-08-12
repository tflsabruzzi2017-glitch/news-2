# News Source Architecture — Approved Design

**Date:** 2026-08-09

**Revised:** 2026-08-12 — V1 zero-cost source strategy

**Status:** Approved for source requirements documentation

**Implementation status:** Not started

## Objective

Design the source architecture for continuous internal collection supporting the bilingual previous-day US-market news edition. The design covers free official US and global sources, configurable company IR sources, optional free supplementary discovery, and future paid integrations.

No connector, crawler, analysis, sentiment, prediction, or recommendation capability is included.

## Approved approach

Use a canonical Source Registry with isolated provider adapters. Every adapter emits the same source, item, time, rights, entity, duplicate, event, and failure contracts. Source tier affects authority classification, precedence, and integration order; it does not change the main database shape or grant content rights.

This approach was selected over tier-specific pipelines, which would duplicate storage and provenance rules, and an aggregation-provider-first model, which would create vendor lock-in and obstruct premium-source additions.

## Approved hierarchy

- Tier 1A: free US official sources, including SEC EDGAR, Federal Reserve/FOMC, economic agencies, Treasury/OFAC, trade/export authorities, EIA, additional relevant regulators, and configurable company IR.
- Tier 1B: free global official sources selected for US-equity relevance, beginning with the ECB, Bank of England, Bank of Japan, IMF, WTO, OECD, and UNCTAD.
- Tier 2: optional free RSS, public feeds, and genuinely free production APIs that pass cost, rights, provenance, stability, and material-coverage gates.
- Future paid sources: inactive aggregation and premium providers activated only after V1 through the same provider-adapter boundary.

Primary sources are canonical for their own filings, releases, statements, and decisions. Independent reporting remains separately attributable and linked as related coverage.

## Governance refinement

A generic reliability score is prohibited. Governance records authority type, verification status, evidence-based historical quality, and governance status. Rights are independently versioned and control headline, excerpt, text, media, translation, retention, redistribution, territory, and deletion behavior.

## Identity and relationship refinement

An exact duplicate is another observation of the same publisher item. A syndicated duplicate is materially identical publisher content distributed through other channels and linked through a syndication group. Independent reports about the same event remain separate source items connected by an event cluster.

Every event-cluster link retains linkage method, confidence, shared entities/identifiers, relevant time window, rule/model or editor identity, and link history.

Entities—including public/private companies, institutions, people, countries, sectors, commodities, policies, and events—are normalized before optional versioned many-to-many mappings to US securities.

## Time refinement

Source items retain `published_at`, `updated_at`, optional `effective_at`, `first_seen_at`, and `retrieved_at`, including timezone and precision provenance. Verified original publication time is the default publication requirement.

An authorized editor may explicitly override an absent or untrustworthy machine timestamp using source evidence, a reason, explicit precision/timezone, and an audit record. Retrieval time is never silently substituted.

## Failure refinement

Content, provenance, timestamp, schema, and rights failures enter quarantine. Exhausted job failures enter a dead-letter queue. Both paths retain safe diagnostics and provide idempotent audited replay. No failed item may be silently discarded.

## Approved V1 order

1. Canonical source/entity/time/rights contracts
2. SEC EDGAR
3. Federal Reserve / FOMC
4. BLS / BEA / Census
5. Treasury / OFAC
6. USTR / Commerce / BIS
7. Priority-universe company IR
8. EIA
9. ECB / Bank of England / Bank of Japan
10. IMF / WTO / OECD / UNCTAD
11. Other high-value US/global official sources
12. Optional approved free supplementary discovery

The priority company universe starts with S&P 500, Nasdaq-100, major foreign US-listed issuers, major private companies with material US-equity relevance, IPO candidates, and editor-added companies. It is versioned, configurable, expandable, and auditable. SEC EDGAR remains the broad public-company filing baseline.

## Zero-cost V1 refinement

V1 has an exact `$0` news-data/API subscription budget. A source requiring payment, purchase, an expiring trial, development-only access, payment-backed credits, or later conversion is ineligible. Free access does not itself grant automated-access or reuse rights, so every source still requires endpoint and field-level rights approval.

Official webpage monitoring is allowed only for specifically approved, narrowly bounded endpoints after terms, robots/access rules, rights, rate, stability, and alternative-interface review. Ambiguous or unsuitable webpages remain manual discovery or are excluded.

Tier 2 is optional and cannot be an availability dependency. Removing every Tier 2 source must leave official-source ingestion, editorial processing, and edition publication functional. The objective is material-event coverage from high-quality free sources, not maximum article volume.

## Future paid expansion refinement

GNews, NewsAPI, Event Registry, Mediastack, Benzinga, Reuters, Bloomberg, Dow Jones / WSJ, Financial Times, and similar services remain inactive future candidates. A paid source is activated through a new adapter, Source Registry endpoints, governance/rights policies, entitlements, external-ID mappings, contract tests, and monitoring. It emits the existing canonical source items, versions, normalized entities, syndication groups, and event-cluster links, requiring no change to the main schema. Provider sentiment is neither requested nor stored.

## Documentation output

`NEWS_SOURCES.md` is the authoritative source architecture and V1 source inventory. This file records the approved decisions and alternatives. Existing `PRD.md` and `PROJECT_STRUCTURE.md` remain authoritative for the overall product and modular application architecture.
