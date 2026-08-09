# News Source Architecture — Approved Design

**Date:** 2026-08-09

**Status:** Approved for source requirements documentation

**Implementation status:** Not started

## Objective

Design the source architecture for continuous internal collection supporting the bilingual previous-day US-market news edition. The design covers official US sources, one provider-neutral global aggregation API, configurable company IR sources, future premium publishers, and future non-US official institutions.

No connector, crawler, analysis, sentiment, prediction, or recommendation capability is included.

## Approved approach

Use a canonical Source Registry with isolated provider adapters. Every adapter emits the same source, item, time, rights, entity, duplicate, event, and failure contracts. Source tier affects authority classification, precedence, and integration order; it does not change the main database shape or grant content rights.

This approach was selected over tier-specific pipelines, which would duplicate storage and provenance rules, and an aggregation-provider-first model, which would create vendor lock-in and obstruct premium-source additions.

## Approved hierarchy

- Tier 1: SEC EDGAR, Federal Reserve, US official economic/policy sources, and configurable official company IR.
- Tier 2: one global aggregation API selected through provider-neutral evaluation.
- Tier 3: inactive Reuters, Bloomberg, Dow Jones / WSJ, and Financial Times definitions until licensing.
- Future Global Primary Sources: non-US central banks, statistical agencies, regulators, trade ministries, exchanges, and other official institutions.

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
3. Federal Reserve
4. Tier 2 aggregation API
5. BLS / BEA / Census
6. Treasury / USTR / Commerce / BIS
7. Priority-universe company IR
8. EIA
9. Additional global primary sources and IR sources through configuration
10. Tier 3 only after licensing

The priority company universe starts with S&P 500, Nasdaq-100, major foreign US-listed issuers, major private companies with material US-equity relevance, IPO candidates, and editor-added companies. It is versioned, configurable, expandable, and auditable. SEC EDGAR remains the broad public-company filing baseline.

## Tier 2 refinement

GNews is only the first technical-evaluation candidate. The evaluation remains provider-neutral and compares general global-news APIs with at least two viable finance-specialized providers. Provider tickers, clusters, entities, and optional sentiment are non-authoritative inputs; sentiment is neither requested nor stored.

## Documentation output

`NEWS_SOURCES.md` is the authoritative source architecture and V1 source inventory. This file records the approved decisions and alternatives. Existing `PRD.md` and `PROJECT_STRUCTURE.md` remain authoritative for the overall product and modular application architecture.
