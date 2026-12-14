# Three-Source U.S. Equity News Product Implementation Plan

**Status:** Draft for approval  
**Date:** 2026-10-14  
**Current sources:** Reuters, Bloomberg, 财联社  
**Default product language:** Simplified Chinese (`zh-CN`)

## 1. Objective and boundaries

Build the smallest rights-safe product that collects and presents high-value
Reuters, Bloomberg, and 财联社 reporting relevant to U.S. equities. The product
may classify relevance, importance, related companies, IPO status, and explicit
competitor relationships. It must not produce sentiment, predicted price
direction, target prices, recommendations, or investment advice.

This plan does not authorize source access, scraping, production ingestion, a
live request, or implementation. Source activation requires separately verified
access and rights.

The following remain frozen:

- SEC EDGAR, Federal Reserve, BLS, and BEA connectors and semantics;
- existing migrations `0001`, `0002`, and `0003` and the shared migration
  runner;
- existing worker CLIs and production composition roots;
- Census and BEA Stage B work;
- the BLS live-access blocker and all official-source live flags;
- the canonical `SourceItem` contract; and
- `.superpowers/`.

No source other than Reuters, Bloomberg, or 财联社 is admitted to the current
product.

## 2. Recommended architecture

Use an isolated application lane under `apps/three-source-news/`. Keep its
product model, source adapters, SQLite schema, and orchestration local to that
application. Import only proven neutral infrastructure where it is a direct
fit. Evolve `mvp-experiment/` into the Chinese-first static presentation layer
only after the normalized contract is accepted.

```text
Approved licensed feed/API/partner export
                 |
        source-specific adapter
                 |
      rights and identity validation
                 |
     product-local PublisherArticle
                 |
 relevance -> company -> competitor -> IPO
                 |
       bilingual factual localization
                 |
          exact/event deduplication
                 |
     product-local SQLite + static export
                 |
    mvp-experiment/public/data/news.json
                 |
      Chinese-first static frontend
```

There is no universal publisher framework, generic NLP platform, knowledge
graph, full ticker master, backend API, or new shared canonical schema.

### 2.1 Existing infrastructure to reuse directly

| Existing component                                                     | Reuse decision                                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Node 24, pnpm, strict TypeScript, ESLint, Prettier, Vitest             | Reuse unchanged.                                                                                               |
| `HttpTransport`, `Clock`, timestamp primitives                         | Reuse only when an approved source interface is ordinary HTTP. Do not widen the port speculatively.            |
| Pure exponential backoff, jitter, `Retry-After`, and attempt helpers   | Reuse unchanged. Source-specific status and entitlement behavior stays in each adapter.                        |
| `SqliteDatabase` and `inTransaction`                                   | Reuse as the private database adapter for a separate three-source database.                                    |
| `SqliteSourceRateLimiter`                                              | Reuse only for polling interfaces whose contract permits polling and whose quota maps cleanly to this limiter. |
| No-network test guard and injected transport/clock patterns            | Reuse unchanged for normal CI.                                                                                 |
| Failure/quarantine/replay design patterns                              | Reuse the behavior, not official-source tables or provider reason codes.                                       |
| `mvp-experiment` static build, responsive CSS, filters, and smoke test | Reuse as the presentation base in Phase 9.                                                                     |

### 2.2 Components that remain frozen and are not reused by inheritance

Do not import or extend government-source parsers, identity resolvers,
schedulers, ingestion stores, source-specific tables, or CLIs. Do not edit:

- `packages/connectors/government-official/**`;
- `apps/worker/src/sec-edgar-*`, `federal-reserve-*`, or `bls-*`;
- `packages/infrastructure/src/sqlite/migrations/0001_*`, `0002_*`, or
  `0003_*`;
- `packages/infrastructure/src/sqlite/migrate.ts`;
- `packages/contracts/src/source-item.ts`; or
- official-source fixtures, acceptance manifests, and frozen documentation.

The new product may copy no provider semantics from those connectors. Shared
infrastructure changes require a concrete incompatibility report and complete
SEC/Fed/BLS regression before approval.

## 3. Source access and rights feasibility

Phase 1 is a hard activation gate. No adapter is enabled until the project has
an approved access record and rights matrix for that publisher.

### 3.1 Reuters

**Proposed method:** a contract-authorized Reuters/LSEG machine-readable news
feed or API supplied through an organizational entitlement. A permitted partner
export may be used if it supplies stable article identity, canonical Reuters
URL, publication/update time, language, correction/deletion behavior, and
documented quotas.

**Not permitted:** scraping `reuters.com`, bypassing consent or access controls,
replaying authenticated browser traffic, or assuming a consumer subscription
grants automated ingestion, translation, retention, or redistribution rights.

**Activation evidence required:** entitlement owner, exact interface, approved
credential storage, machine-access terms, headline and excerpt rights, transient
processing rights, Chinese translation/derivative-summary rights, public display
rights, retention/deletion terms, quotas, stable identity behavior, and a
rights-approved sample payload.

### 3.2 Bloomberg

**Proposed method:** a contract-authorized Bloomberg enterprise news feed/API
available under the project's existing or newly approved institutional
entitlement. The adapter must use the interface explicitly licensed for
automated news use and public-product output.

**Not permitted:** scraping `bloomberg.com`, bypassing its paywall, automating a
consumer login or Terminal UI, replaying session traffic, or assuming Terminal
or data access includes public redistribution and translation rights.

**Activation evidence required:** the same rights and technical evidence as
Reuters, plus explicit confirmation that the selected Bloomberg entitlement
permits this public bilingual use. If the only entitlement is personal or
display-only, Bloomberg stays disabled.

### 3.3 财联社

**Proposed method:** an official licensed API, RSS/feed, content-partnership
delivery, or partner export expressly permitted for automated ingestion. Use
`cls.cn` only as the canonical original link unless written terms authorize a
specific automated page family.

**Not permitted:** unapproved page scraping, access-control evasion, anti-bot
workarounds, aggressive polling, or assuming public readability grants English
translation and redistribution rights.

**Activation evidence required:** interface and quota documentation, stable
article identity, publication/update semantics, permitted Chinese headline and
summary use, English translation/derivative rights, retention/deletion terms,
and a rights-approved authentic payload.

### 3.4 Rights matrix and fail-closed behavior

Create one reviewed record per source containing:

- access method and contract/permission reference;
- credential/entitlement reference, never the secret;
- allowed automated actions and quotas;
- original headline storage/display permission;
- raw text transient-processing and retention limits;
- summary and translation/derivative-text permission;
- public redistribution, territory, and attribution rules;
- correction, deletion, and takedown obligations;
- activation status: `evaluation`, `approved`, `paused`, or `revoked`; and
- reviewer, effective date, and next review date.

An adapter is disabled unless all rights needed for the proposed output are
explicitly approved. Unclear rights are a blocking result, not implied consent.

### 3.5 Safe storage and public display

Subject to each approved rights record, the internal system may retain stable
source IDs, source URLs, publication/update times, original language, permitted
headline, rights-compliant evidence references, fingerprints, processing
decisions, and bilingual summaries. Raw source text is minimized, processed
transiently when permitted, and deleted within the source-specific retention
window. It never becomes the public canonical article body.

The public export contains only:

- publisher attribution;
- original publication time;
- localized headline where permitted;
- one concise factual summary in each approved language;
- related companies/tickers;
- category, IPO status, and explicit competitor relationship when applicable;
- original publisher URL; and
- grouped-source attribution for matched events.

It contains no copied full body or full translated reproduction.

## 4. Product-local data contracts

Do not change the frozen global `SourceItem`. Add a narrow product-local model.

```ts
type Publisher = "Reuters" | "Bloomberg" | "财联社";

type NewsCategory =
  | "US_MARKET_IMPACT"
  | "US_LISTED_COMPANY"
  | "US_IPO"
  | "COMPETITOR_RELEVANT";

type IpoStatus = "filed" | "announced" | "reported_preparation" | "rumored";

interface CompanyRef {
  companyName: string;
  ticker: string;
  exchange: string | null;
  relationship: "primary" | "related";
  mappingSource: "manual_registry";
}

interface CompetitorRelationship {
  relatedUsTicker: string;
  competitorName: string;
  relationshipType: "direct_competitor";
  mappingSource: string;
  manualStatus: "approved";
}

interface NewsItem {
  id: string;
  source: Publisher;
  sourceArticleId: string;
  sourceUrl: string;
  originalLanguage: "en" | "zh-CN";
  originalTitle: string;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  publishedAt: string;
  updatedAt: string | null;
  retrievedAt: string;
  category: NewsCategory;
  usMarketRelevanceScore: number;
  importanceScore: number;
  reasonCodes: string[];
  primaryCompany: CompanyRef | null;
  relatedCompanies: CompanyRef[];
  ipoStatus: IpoStatus | null;
  competitorRelationship: CompetitorRelationship | null;
  eventGroupId: string | null;
  contentFingerprint: string;
  rightsPolicyId: string;
  translationStatus: "pending" | "ready" | "review_required";
}
```

Rules:

- `id` derives only from publisher namespace plus stable source article
  identity; headline, score, retrieval time, and ticker never affect identity.
- Each `NewsItem` has exactly one publisher. Event grouping never erases it.
- Related ticker lists in public JSON are derived from `CompanyRef`; a second
  independent ticker field is unnecessary.
- Scores remain internal. The public UI may show `Important`, category, and
  factual reason labels, not numeric investment-looking scores.
- Arrays are ordered deterministically before hashing or storage.
- Missing fields are `null`, never invented.
- `NewsItem` is created only for a retained article. `classified_out`,
  `quarantined`, and operational-failure decisions remain durable on the
  internal `publisher_items` record and are never exported as news.

## 5. Relevance and importance classification

Start deterministic and conservative. Do not add embeddings or a generic model
pipeline in the first implementation.

### 5.1 Retention sequence

1. Identify exact source and rights profile.
2. Match explicit companies, policy institutions, event terms, and IPO evidence.
3. Select one primary category from the four allowed values.
4. Emit factual reason codes.
5. Compute `usMarketRelevanceScore` from versioned rules.
6. Retain only when score is at least `70` or a deterministic high-priority rule
   matches.
7. Compute `importanceScore` only for retained items.

When multiple categories match, choose the primary category deterministically:
`US_IPO`, then `US_LISTED_COMPANY`, then `COMPETITOR_RELEVANT`, then
`US_MARKET_IMPACT`. Other matching facts remain reason codes; they do not create
duplicate items. Both scores are integers from 0 through 100.

### 5.2 Relevance rules

Initial high-priority rules include direct material events for mapped
U.S.-listed companies; confirmed U.S. IPO milestones; Federal Reserve, U.S.
inflation/employment/fiscal/trade/export-control/sanctions actions; major energy,
commodity, geopolitical, systemic-financial, antitrust, market-infrastructure,
AI-regulation, and semiconductor-restriction events; and approved material
competitor events.

The first controlled reason-code set is:

- `DIRECT_US_LISTED_COMPANY`;
- `MAJOR_EARNINGS`;
- `US_IPO`;
- `COMPETITOR_EVENT`;
- `FED_POLICY`;
- `TRADE_POLICY`;
- `SEMICONDUCTOR_EXPORT_CONTROL`;
- `MAJOR_MA`;
- `SYSTEMIC_FINANCIAL_EVENT`;
- `MAJOR_PRODUCT_LAUNCH`;
- `MATERIAL_REGULATORY_ACTION`; and
- `GEOPOLITICAL_MARKET_EVENT`.

Negative rules exclude generic world news, routine company mentions, ordinary
competitor activity, market commentary without a qualifying event, and vague IPO
speculation without attributable evidence.

### 5.3 Importance rules

Importance is an editorial-priority score, not predicted market direction. It
uses only factual inputs such as event class, directness to a mapped issuer,
approved company-universe tier, scale explicitly reported by the source,
official confirmation, source update status, and corroborating publisher count.

The `Important` view initially includes items with `importanceScore >= 80` or a
versioned high-priority reason rule. Neither score is publicly displayed.

Every rule has an ID, version, explanation, fixture examples, and deterministic
output. No rule emits bullish/bearish language.

## 6. U.S.-listed company matching

Create `config/three-source-news/companies.json` as a small manually reviewed
registry. Each entry contains company name, ticker, exchange when known, exact
aliases, optional Chinese aliases, and an active flag.

Matching order:

1. explicit ticker with nearby verified company name;
2. exact normalized legal/company name;
3. approved alias;
4. ambiguous alias results in review/quarantine, not a guess.

The initial universe should be deliberately small: the companies needed by the
approved fixture corpus and a bounded set of high-coverage U.S.-listed issuers.
No full ticker master, fuzzy entity platform, or inferred subsidiary graph is
added.

## 7. Competitor registry

Create `config/three-source-news/competitors.json`. Entries are directional,
versioned, editable, and manually approved. Each relation retains:

- U.S. ticker and company;
- competitor name and approved aliases;
- relationship type;
- evidence/reference for the manual mapping;
- approval status and date; and
- active flag.

A competitor article is retained only when both an approved relationship and a
material competitor-event rule match. Article text can identify an approved
competitor but cannot create a new relationship. The first registry should cover
only relationships exercised by approved tests and near-term editorial needs.

## 8. IPO classification

Classify only explicit attributable evidence:

| Status                 | Required evidence                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| `filed`                | A stated filing/submission for a U.S. listing.                                              |
| `announced`            | A company or authorized representative publicly announces a U.S. listing plan.              |
| `reported_preparation` | A publisher attributes credible preparation toward a U.S. listing.                          |
| `rumored`              | Clearly labeled speculation or unnamed-source reporting that does not meet stronger states. |

The classifier preserves the source's uncertainty language. It cannot promote
`reported_preparation` or `rumored` based on repeated publication. Exchange,
proposed ticker, and filing status are displayed only when explicitly supplied.

## 9. Translation and factual-summary layer

Implement one narrow `LocalizationService` boundary after source rights and
classification. It accepts only rights-permitted text and returns a validated
structured result.

- Reuters/Bloomberg: preserve the permitted original English title for English
  mode; produce faithful Chinese title and concise Chinese summary; produce a
  concise factual English summary.
- 财联社: preserve the permitted Chinese title for Chinese mode; produce a
  concise Chinese summary and faithful English title/summary.
- Preserve names, companies, numbers, units, currencies, dates, percentages,
  quotations, negation, and uncertainty terms.
- Do not strengthen `may`, `considering`, `reportedly`, `could`, or rumor status.
- Summaries are one or two short factual sentences and never reconstruct the
  full article.
- Run deterministic token checks for numeric values, currencies, percentages,
  named companies, and uncertainty markers.
- A validation mismatch sets `translationStatus = review_required` and blocks
  public export.

A single model/provider adapter may be added later after data-processing rights
and privacy review. Until then, use approved offline fixtures/manual outputs.
Do not build a generic NLP platform.

## 10. Exact duplicate and cross-source event grouping

### 10.1 Exact duplicate

Uniqueness is `(source, sourceArticleId)`. Repeated observations with the same
fingerprint are unchanged. A changed fingerprint creates a new item version, not
a second item. Stable provider ID is preferred; a rights-approved durable URL
identity is the fallback. Headline alone is never identity.

### 10.2 Cross-source event match

Keep every publisher item. Create a lightweight `EventGroup` only when a
deterministic candidate rule is high confidence:

- overlapping approved companies/tickers or the same macro-policy entity;
- compatible category and reason/event code;
- bounded publication-time window appropriate to the event class; and
- no conflict in key identity facts such as company, transaction parties, or
  IPO state.

Numbers, dates, and named parties are used as corroborating evidence. Do not add
embeddings initially. Ambiguous items remain separate.

The group stores member item IDs, a display-primary item ID, matched evidence,
confidence band, and conflict flag. Primary selection affects ordering only. It
does not create a merged article. If important facts differ, display source-
specific summaries and links rather than silently reconciling them.

## 11. Minimum persistence

Use a separate SQLite database and an application-local migration runner. Do not
append `0004` to the frozen official-source migration series.

Minimum tables:

1. `publisher_items` — source identity, URL, times, permitted original metadata,
   fingerprints, rights policy, observation/update state, and processing status.
2. `news_item_versions` — bilingual normalized output and classification for
   retained versions.
3. `event_groups` — lightweight event identity, primary item, and conflict state.
4. `event_group_members` — publisher items and match evidence.
5. `source_cursors` — one disabled/enabled source cursor and validator record per
   approved access scope.
6. `ingestion_runs` — bounded counts, checkpoint outcome, and failure reference.
7. `pipeline_failures` — rights, parse, identity, translation, and operational
   failures with deterministic replay status.

Company and competitor registries remain version-controlled JSON, not database
entity tables. Reason codes and company arrays may use validated bounded JSON in
the product-local schema. Raw article bodies are not a table.

Artifact-level persistence is atomic. A source cursor advances only after every
enumerated item reaches a durable retained, classified-out, or failure outcome.

## 12. Minimum polling model

Do not build a scheduler service. Add a small CLI with:

- `validate-config`;
- `poll-once --source <reuters|bloomberg|cls>`;
- `poll-enabled` for sequential polling of enabled sources;
- `export-static` to atomically replace the rights-safe public JSON; and
- `replay-failure <id>`.

An external cron/job runner invokes `poll-enabled` at a contract-approved
interval. Each source has independent credentials, access status, cursor,
validators, quota/rate policy, and failure state. One source failure does not
block another. Bounded retries apply only to approved transient conditions;
authentication, entitlement, paywall, and access-control responses fail closed
without evasion.

No adapter is live-capable by default. Exact environment opt-in and a separately
approved controlled smoke are required for each publisher.

## 13. Chinese-first frontend

Modify the existing dependency-free `mvp-experiment` only in Phase 9.

- Default language is Chinese.
- Top-level `中文 | EN` control persists only the locale in `localStorage`.
- Provide `重要` and `最新` views on the same page; no router is needed.
- Filters: `全部`, `重要`, `大盘 / Macro`, `公司`, `IPO`, `竞争对手`.
- Each card shows publication time, exact publisher, localized headline,
  concise factual summary, company/ticker chips, category, IPO status or
  competitor relation when applicable, and original source link.
- Grouped events show all available publisher labels and links while preserving
  source-specific facts.
- Do not expose raw bodies, internal numeric scores, sentiment, market direction,
  or advice.
- Continue using a generated static `public/data/news.json`; no backend API is
  required for the first production slice.

The static exporter produces both Important and Latest ordering from the same
rights-safe records. The prototype indicator remains until controlled production
ingestion is accepted.

## 14. Test strategy

All normal tests remain offline and use rights-approved, redacted, or synthetic
fixtures with provenance manifests.

### 14.1 Unit tests

- per-source parsing/identity/update behavior;
- NewsItem validation and deterministic fingerprints;
- positive/negative relevance and importance tables;
- company aliases, ticker collisions, and ambiguous-name failure;
- competitor allowlist and material-event gating;
- all four IPO states and non-promotion of rumor;
- bilingual name/number/currency/date/percentage/uncertainty preservation;
- exact duplicate and event-group/conflict vectors; and
- rights-policy and public-export field allowlists.

### 14.2 Integration tests

- application-local migration from a nonexistent SQLite database;
- artifact-level transaction rollback and cursor completion;
- retries/quotas only through injected transports;
- source failure isolation and deterministic replay;
- static export atomicity and no raw-body leakage; and
- repeated polling/version idempotency.

### 14.3 Contract and acceptance tests

- exactly three publisher labels and no other source;
- one publisher per NewsItem;
- source attribution survives event grouping;
- only four allowed categories;
- score range and threshold behavior;
- prohibited analysis/advice/sentiment/prediction fields and language absent;
- no public full text or full translated reproduction;
- Chinese default, persistent language toggle, Important/Latest, filters, links,
  grouping, IPO labels, responsive desktop/mobile, and no overflow;
- live access disabled in CI; and
- frozen SEC/Fed/BLS/BEA files and migrations unchanged.

### 14.4 Live gates

No live request belongs in normal CI. After deterministic acceptance, request a
separate source-specific smoke authorization in order: first the source with the
clearest approved entitlement and fixture evidence, then the others. A passing
smoke for one publisher does not authorize another.

## 15. Fastest implementation sequence

### Phase 1 — Access feasibility and rights-safe adapter design

1. Create the three-source rights/access matrix and source configs, all disabled.
2. Obtain contract-authorized sample payloads without scraping.
3. Prove stable identity, time, update, correction/deletion, quota, and rights
   semantics for each available interface.
4. Approve or block each source independently.

**Gate:** no active adapter without approved machine access plus translation,
summary, retention, attribution, and public-display rights.

### Phase 2 — Normalized NewsItem and minimum persistence

1. Add exact product-local types and validators.
2. Add the separate SQLite migration/runner and repository.
3. Add fixture manifests and exact-id/version tests.
4. Keep source adapters as inactive fixture adapters until their Phase 1 gate.

### Phase 3 — Relevance and importance classifier

1. Add versioned deterministic rules and reason codes.
2. Add retain/exclude golden cases and threshold tests.
3. Add the Important eligibility projection without exposing scores.

### Phase 4 — U.S.-listed company mapper

1. Add the small company registry.
2. Implement exact/approved-alias matching and ambiguity failures.
3. Add company/ticker/exchange output tests.

### Phase 5 — Competitor registry

1. Add the small manual directional registry.
2. Require registry match plus material-event rule.
3. Add false-positive and no-inference tests.

### Phase 6 — IPO classifier

1. Implement the four evidence states.
2. Preserve uncertainty and block state promotion.
3. Add status-label fixtures in both languages.

### Phase 7 — Translation and factual summaries

1. Add the narrow localization contract and fixture implementation.
2. Add conservation validators and review-required outcome.
3. Activate a model/provider only after processing-rights approval.

### Phase 8 — Cross-source event deduplication

1. Add exact duplicate/version behavior.
2. Add deterministic event candidate matching and conflict preservation.
3. Persist groups without changing member provenance.

### Phase 9 — Chinese-first frontend

1. Replace the current fixture schema with the accepted static export schema.
2. Add language persistence, Important/Latest, category filters, grouped-source
   display, IPO labels, and competitor chips.
3. Keep the current dependency-free build and responsive visual language.

### Phase 10 — Controlled ingestion and deployment

1. Implement only the source adapters whose Phase 1 gates passed.
2. Add the minimal CLI and external-job schedule.
3. Run deterministic release acceptance.
4. Request publisher-specific controlled live smokes.
5. Deploy the static export only after rights and live evidence are approved.

Phases 2–9 can progress offline using approved fixtures while commercial/access
work continues, but no fixture result is represented as live production.

## 16. Expected files and modules

```text
apps/three-source-news/
├── package.json
├── migrations/
│   └── 0001_three_source_news.sql
├── src/
│   ├── cli.ts
│   ├── config.ts
│   ├── model.ts
│   ├── rights.ts
│   ├── persistence.ts
│   ├── pipeline.ts
│   ├── export-static.ts
│   ├── relevance.ts
│   ├── company-mapper.ts
│   ├── competitor.ts
│   ├── ipo.ts
│   ├── localization.ts
│   ├── deduplication.ts
│   └── sources/
│       ├── reuters.ts
│       ├── bloomberg.ts
│       └── cls.ts
└── test/

config/three-source-news/
├── source-access.example.json
├── rights-policies.example.json
├── classification-rules.json
├── companies.json
├── competitors.json
└── localization-glossary.json

test/fixtures/three-source-news/
├── manifest.json
├── reuters/
├── bloomberg/
└── cls/

test/integration/
├── three-source-persistence.test.ts
├── three-source-pipeline.test.ts
└── three-source-static-export.test.ts

test/contract/
└── three-source-product.contract.test.ts

test/acceptance/
└── three-source-product.acceptance.test.ts

docs/product/
├── three-source-access-rights-matrix.md
└── three-source-operations.md

mvp-experiment/
├── index.html
├── app.mjs
├── styles.css
├── public/data/news.json
└── tests/smoke.mjs
```

Files are added only when their phase begins. Do not pre-create empty source
adapters or migrations before their contracts and access evidence are approved.

## 17. Phase verification checkpoints

Each phase follows RED -> minimum GREEN -> focused regression. Representative
commands after implementation are:

```sh
pnpm exec vitest run apps/three-source-news/test
pnpm exec vitest run test/integration/three-source-*.test.ts
pnpm exec vitest run test/contract/three-source-product.contract.test.ts
pnpm exec vitest run test/acceptance/three-source-product.acceptance.test.ts
node mvp-experiment/tests/smoke.mjs
node mvp-experiment/scripts/build.mjs
pnpm format:check
pnpm lint
pnpm typecheck
git diff --check
```

Before release, run `pnpm verify` and the existing SEC/Fed/BLS/BEA acceptance
suites once to prove the frozen platform remains green. Earlier phases need only
the focused frozen regression relevant to any neutral module actually imported;
do not repeat the old connector stage process mechanically.

## 18. Product acceptance criteria

1. Only Reuters, Bloomberg, and 财联社 can enter the product.
2. Every active source has verified access, rights, and an approved fixture.
3. No adapter scrapes or bypasses source controls.
4. Every retained item has one source, stable identity, URL, and publication
   time.
5. Only the four approved categories can be retained.
6. Relevance is at least 70 or an explicit high-priority rule matches.
7. Scores and reasons are deterministic, auditable, and non-predictive.
8. Company mappings come only from the small approved registry.
9. Competitor relationships come only from the manual approved registry.
10. IPO evidence state is explicit and uncertainty is preserved.
11. Chinese is the default; English toggle persists locally.
12. Names, figures, dates, currency, percentages, and uncertainty survive
    localization.
13. Exact duplicates do not create new items; changed items version cleanly.
14. Cross-source groups preserve each publisher item and disagreement.
15. Important and Latest views work without exposing investment analysis.
16. Public output contains no full source body or full translated reproduction.
17. Normal CI has no live source access.
18. Minimum SQLite state survives restart and replay without duplicate items.
19. Static export and responsive frontend pass deterministic acceptance.
20. Frozen official-source code, migrations, semantics, and acceptance remain
    unchanged.

## 19. Dependencies and stop conditions

Implementation can begin offline once this plan is approved, but a source cannot
move from fixtures to production without its Phase 1 evidence. Stop the affected
source and request a decision if:

- stable identity or publication time cannot be established;
- access requires scraping, paywall bypass, browser-session replay, or an
  unapproved workaround;
- translation, summary, storage, or public-display rights are unclear;
- the interface cannot preserve corrections/deletions and publisher attribution;
- implementation would require changing a frozen official-source contract or
  migration; or
- a licensed payload contradicts the accepted source-specific assumptions.

The other approved sources and offline product layers may continue independently.

## 20. Traceability to the requested planning questions

| Requested question                          | Plan section |
| ------------------------------------------- | ------------ |
| 1. Existing production infrastructure reuse | 2.1          |
| 2. Frozen previous architecture             | 1, 2.2       |
| 3. Reuters access                           | 3.1          |
| 4. Bloomberg access                         | 3.2          |
| 5. 财联社 access                            | 3.3          |
| 6. Rights/access constraints                | 3.4          |
| 7. Safe storage/display                     | 3.5          |
| 8. Normalized NewsItem                      | 4            |
| 9. Relevance/importance                     | 5            |
| 10. Company matching                        | 6            |
| 11. Competitor registry                     | 7            |
| 12. IPO classification                      | 8            |
| 13. Translation/localization                | 9            |
| 14. Event deduplication                     | 10           |
| 15. Chinese/English frontend                | 13           |
| 16. Minimum persistence                     | 11           |
| 17. Minimum polling                         | 12           |
| 18. Test strategy                           | 14, 17       |
| 19. Fastest sequence                        | 15           |
| 20. Files/modules                           | 16           |
| 21. Frozen components                       | 1, 2.2       |

## 21. Approval boundary

Approval of this plan authorizes only the next explicitly approved
implementation phase. It does not authorize live source access, scraping,
credential use, source-contract assumptions, or production deployment.
