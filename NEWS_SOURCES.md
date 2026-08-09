# News Source Architecture

## 1. Purpose

This document defines the source hierarchy, canonical source contracts, governance model, recommended V1 source inventory, integration order, rights controls, and validation requirements for the bilingual US-market daily news product.

The architecture collects approved sources continuously or on a schedule. Public delivery remains the previous-day edition defined in `PRD.md`; this document does not introduce a public real-time feed.

No crawler, source connector, or other implementation is included.

## 2. Scope and non-negotiable constraints

1. V1 publishes news only.
2. The source pipeline must not generate analysis.
3. The source pipeline must not generate or expose sentiment.
4. The source pipeline must not generate predictions.
5. The source pipeline must not generate investment recommendations or advice.
6. Every publishable item must retain its canonical source URL and verified original publication time.
7. Primary sources are preferred for the action, filing, release, or statement they author.
8. Independent reporting remains separately attributable and is not erased by primary-source precedence.
9. Premium sources must be addable without changing the main source or source-item database model.
10. Entities are normalized before any entity-to-US-ticker mapping occurs.
11. Exact duplicates, syndicated duplicates, and independent reports about the same event are different relationships.
12. Failed or malformed records must be quarantined or dead-lettered with replay capability; they must never disappear silently.

## 3. Operating model

### 3.1 Internal cadence versus public cadence

- **Internal ingestion:** near-real-time where a source supports it, otherwise schedule-aware polling.
- **Editorial processing:** continuous normalization, provenance validation, entity resolution, deduplication, clustering, translation, ranking, and review.
- **Public publication:** one edition at 6:00 a.m. `America/New_York` covering the previous Eastern calendar day.

`expected_latency` in this document means the operating target between the source's verified `published_at` and this system's `first_seen_at`. It is an ingestion target, not a promise made on behalf of the publisher and not the public publication delay.

### 3.2 Source hierarchy

#### Tier 1 — Primary / Official Sources

Authoritative evidence of what an issuer, regulator, central bank, statistical agency, government body, exchange, or other institution filed, released, announced, decided, or scheduled.

#### Tier 2 — News Aggregation API

Broad global discovery delivered through one provider-neutral V1 API slot. The aggregator is a delivery source; the underlying publisher remains the editorial source.

#### Tier 3 — Future Premium Sources

Licensed reporting from Reuters, Bloomberg, Dow Jones / WSJ, and the Financial Times. These definitions remain inactive until commercial rights are executed and encoded.

#### Future category — Global Primary Sources

Non-US central banks, statistical agencies, securities regulators, trade ministries, exchanges, energy bodies, and other market-relevant official institutions. V1 does not attempt comprehensive global coverage, but these sources use the same registry and adapter contracts.

### 3.3 Precedence rule

When an official item and secondary reports describe the same filing, statement, or policy action, the official item is the canonical primary reference for that action. Independent reporting may remain linked because it can provide separately reported facts and context.

Primary-source precedence does not imply that an issuer press release is independent confirmation, that an official source cannot be corrected, or that lower-tier items should be deleted. Tier affects authority classification, curation priority, and duplicate selection; rights and factual verification remain separate controls.

## 4. Canonical source architecture

```text
Source Registry
    → Access Endpoint and Schedule
    → Provider Adapter
    → Retrieval Observation
    → Validation and Rights Gate
    → Canonical SourceItem and Version
    → Entity Normalization
    → Exact/Syndication Resolution
    → Event Clustering
    → Optional Entity-to-Security Mapping
    → Existing Editorial Pipeline
```

Each adapter has one responsibility: translate an approved external delivery format into canonical contracts. It cannot decide investment relevance, predict market effects, calculate sentiment, recommend securities, or publish an edition.

## 5. Canonical records

### 5.1 Source

A `Source` represents the editorial origin: SEC EDGAR, the Federal Reserve, a specific company IR channel, an underlying news publisher, or a premium publisher.

Required fields:

| Field | Meaning |
|---|---|
| `source_id` | Stable internal identifier independent of URL or provider. |
| `source_name` | Display and governance name. |
| `tier` | `tier_1`, `tier_2`, `tier_3`, or `global_primary_future`. |
| `source_type` | Controlled authority/publisher class. |
| `canonical_domains` | Verified official or publisher domains. |
| `languages` | Known original publication languages. |
| `geographic_scope` | Countries, regions, or `global`. |
| `categories` | Controlled coverage categories. |
| `active_governance_profile_id` | Current verification and quality decision. |
| `active_rights_policy_id` | Current storage and display permissions. |
| `governance_status` | `evaluation`, `approved`, `paused`, `revoked`, or `planned_inactive`. |

### 5.2 SourceAccessEndpoint

An editorial source may have multiple delivery endpoints, and one aggregation endpoint may deliver many underlying publishers.

Required fields include:

- `endpoint_id` and `source_id`;
- `access_method`: `api`, `rss`, or `official_webpage`;
- endpoint URL or provider route identifier;
- connector type and version;
- credential reference, never the credential value;
- `update_frequency` policy;
- `expected_latency` target;
- rate-limit and fair-access policy;
- schedule and timezone when known;
- cursor/checkpoint state reference;
- health status and last successful retrieval; and
- active/paused state.

### 5.3 SourceGovernanceProfile

A single generic reliability score is prohibited. Governance is decomposed into:

| Attribute | Values and use |
|---|---|
| `authority_type` | Regulator, issuer, central bank, statistical agency, executive-policy body, trade authority, energy agency, independent publisher, newswire, aggregator, exchange, or other controlled value. |
| `verification_status` | `official_domain_verified`, `contract_verified`, `publisher_identity_verified`, `under_review`, or `failed`. |
| `historical_quality` | Evidence-based record of timeliness, completeness, corrections, metadata stability, and observed incidents; summarized as `unmeasured`, `acceptable`, `strong`, or `restricted`. |
| `governance_status` | `evaluation`, `approved`, `paused`, `revoked`, or `planned_inactive`. |

The profile also records reviewer, evidence links, review date, review reason, observed incidents, and next review date. Authority type describes a source's relationship to the information; it is not a universal truth score.

### 5.4 SourceRightsPolicy

Required rights dimensions:

- headline storage and public display;
- excerpt storage, length, and public display;
- full-text ingestion, retention, internal use, and public display;
- image/logo storage and display;
- translation and derivative-text permission;
- redistribution and territory restrictions;
- paywall handling;
- raw payload retention period;
- deletion/takedown requirements;
- required attribution; and
- policy origin, effective dates, approver, and version.

The policy active at retrieval is snapshotted on the item. A source's tier does not grant rights.

### 5.5 SourceItem

`SourceItem` is the canonical identity of one publisher item, regardless of how many times or through how many delivery channels it is observed.

Required fields:

- `source_item_id`;
- editorial `source_id` and one or more delivery-source references;
- provider item identifiers and canonical external identifier when available;
- canonical `source_url`;
- `published_at` plus timezone and timestamp precision;
- `updated_at` when the publisher identifies an update;
- optional `effective_at` for filings, policies, sanctions, or decisions;
- `first_seen_at`;
- latest `retrieved_at`;
- original language;
- permitted original headline and excerpt;
- author/byline when available;
- correction, update, or retraction state;
- rights-policy snapshot ID;
- content fingerprint and canonical-URL fingerprint;
- processing and quarantine state; and
- current version ID.

Provider-specific fields stay in versioned external-reference records or an access-observation payload permitted by the rights policy. Core edition, clustering, and editorial tables do not depend on a provider schema.

### 5.6 SourceItemObservation and SourceItemVersion

Every retrieval creates an observation containing delivery endpoint, provider ID, retrieved time, HTTP/provider status, content fingerprint, and rights-compliant diagnostic metadata.

A publisher update creates a new `SourceItemVersion`. Earlier versions remain auditable and follow their retention policy. Repeated identical observations do not create new editorial items.

### 5.7 Time provenance and editorial override

Verified original `published_at` is the default publication requirement. `retrieved_at` and `first_seen_at` must never be copied silently into `published_at`.

An authorized editor may override an absent or untrustworthy machine-readable publication time only when the item is important and the source itself provides sufficient evidence. The override must record:

- chosen timestamp and precision;
- source timezone or explicit timezone assumption;
- evidence URL or source text;
- reason;
- editor identity and decision time;
- original missing/invalid value; and
- `publication_time_origin = editorial_override`.

Date-only evidence remains date-precision; the system must not invent an exact time.

### 5.8 Entity and security model

Normalize these entities before ticker mapping:

- public and private companies;
- government and international organizations;
- people and public officials;
- countries and regions;
- sectors and industries;
- commodities;
- policies, sanctions, tariffs, and regulations;
- exchanges; and
- events.

`EntitySecurityMapping` is a versioned many-to-many relation between an entity and a security identifier. It may include relationship type, direct/indirect status, valid time, mapping evidence, and reviewer. A source item can be relevant to many US-listed securities without using ticker symbols as its primary identity.

## 6. Duplicate and event relationships

### 6.1 Exact duplicate

The same publisher item retrieved repeatedly or through multiple delivery endpoints. Match evidence may include publisher stable ID, canonical URL, and exact content fingerprint. Keep one `SourceItem`, multiple observations, and version history.

### 6.2 Syndicated duplicate

Materially identical publisher content distributed across different publisher/channel URLs. Keep distinct provenance records where needed, link them through a `SyndicationGroup`, identify the original publisher where verified, and choose one display representative according to origin and rights.

### 6.3 Event cluster

Independent reports or official items about the same real-world event remain separate `SourceItem` records linked to one `EventCluster`. Event clustering never makes sources duplicates and never counts repeated syndication as independent confirmation.

Every event-cluster link retains:

- `linkage_method`: deterministic rule, similarity model, provider assertion, or editorial;
- `linkage_confidence` and its scale/version;
- shared entities and external identifiers;
- relevant event time window;
- evidence features permitted for audit;
- rule/model version or editor identity;
- creation time; and
- later unlink/relink history.

## 7. Required source attributes

Every source definition below explicitly provides:

- `source_name`;
- `source_type`;
- `access_method`;
- `update_frequency`;
- `expected_latency`;
- `reliability`, represented by the four-part governance profile;
- `geographic_scope`;
- `categories`;
- `ticker_mapping_possible`, always after entity normalization;
- `duplicate_risk`; and
- `copyright/storage_considerations`.

Latency targets assume the connector is healthy and the publisher exposes a usable update signal.

## 8. Tier 1 — Recommended V1 source definitions

### 8.1 SEC EDGAR

- `source_name`: SEC EDGAR
- `source_type`: US securities regulator / official filing system
- `access_method`: API plus official filing archives; narrowly scoped RSS where useful
- `update_frequency`: continuous during dissemination; priority connector target every 30–60 seconds while respecting SEC fair-access rules
- `expected_latency`: target 60 seconds or less for submissions; SEC documentation reports typical API processing below one second for submissions and below one minute for XBRL, with possible peak delays
- `reliability`: `authority_type=regulator`; `verification_status=official_domain_verified`; `historical_quality=strong`, subject to measured connector completeness; `governance_status=approved`
- `geographic_scope`: United States, including domestic and foreign SEC filers
- `categories`: company filings, material events, earnings filings, ownership, securities offerings, mergers, governance, regulatory disclosure
- `ticker_mapping_possible`: yes, after resolving CIK/legal entity; use exchange/ticker metadata as mappings rather than item identity
- `duplicate_risk`: high across EDGAR RSS/API/archive observations and high against company IR or press-distribution copies
- `copyright/storage_considerations`: retain accession number, canonical filing URL, form type, timestamps, and permitted filing metadata; do not assume every filing exhibit or third-party attachment is unrestricted; respect SEC fair access, declared user agent, and current usage policy

Official references: [EDGAR APIs](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) and [SEC developer resources](https://www.sec.gov/about/developer-resources).

### 8.2 Federal Reserve Board and FOMC

- `source_name`: Federal Reserve Board and FOMC
- `source_type`: US central bank / monetary-policy authority
- `access_method`: RSS plus official webpages and release calendars
- `update_frequency`: event-driven; RSS polling target every 30–60 seconds, with schedule-aware checks around FOMC releases
- `expected_latency`: target 2 minutes or less from official publication
- `reliability`: `authority_type=central_bank`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: United States with global monetary and financial impact
- `categories`: monetary policy, interest rates, FOMC statements/minutes, speeches, testimony, banking regulation, liquidity, balance sheet, financial stability
- `ticker_mapping_possible`: indirect only after resolving institutions, policy, sectors, rates, and events
- `duplicate_risk`: high across Fed RSS categories, official pages, transcripts, aggregators, and later news coverage
- `copyright/storage_considerations`: store official URL, title, permitted excerpt, release time, update state, and relevant metadata; apply page-specific rights and do not treat third-party attachments or media as automatically reusable

Official reference: [Federal Reserve RSS feeds](https://www.federalreserve.gov/feeds/feeds.htm).

### 8.3 US Bureau of Labor Statistics

- `source_name`: US Bureau of Labor Statistics (BLS)
- `source_type`: US official statistical agency
- `access_method`: RSS for news releases; API or official release pages for metadata/data verification
- `update_frequency`: schedule-aware; check every 30 seconds during configured release windows and every 5 minutes otherwise
- `expected_latency`: target 2 minutes or less for configured releases
- `reliability`: `authority_type=statistical_agency`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: United States, national and regional labor/price data
- `categories`: CPI, PPI, Employment Situation, JOLTS, Employment Cost Index, productivity, wages, employment, unemployment
- `ticker_mapping_possible`: indirect after normalizing economic release, sectors, industries, and regions
- `duplicate_risk`: high across topical BLS feeds and news aggregation; medium between preliminary and revised releases
- `copyright/storage_considerations`: retain official URL, release label, reference period, publication time, revision state, and permitted excerpt/data; preserve published precision and attribution

Official reference: [BLS news-release RSS feeds](https://www.bls.gov/feed/).

### 8.4 US Bureau of Economic Analysis

- `source_name`: US Bureau of Economic Analysis (BEA)
- `source_type`: US official statistical agency
- `access_method`: news-release RSS, official release schedule/pages, and data API
- `update_frequency`: schedule-aware; check every 30 seconds during release windows and every 5 minutes otherwise
- `expected_latency`: target 2 minutes or less for configured releases
- `reliability`: `authority_type=statistical_agency`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: United States with international trade/investment coverage
- `categories`: GDP, PCE, personal income/outlays, corporate profits, international trade, international investment, industry and regional accounts
- `ticker_mapping_possible`: indirect after entity, sector, country, and release normalization
- `duplicate_risk`: high with Census joint releases, aggregators, revisions, and later publisher coverage
- `copyright/storage_considerations`: retain official URL, release name, reference period, scheduled/actual time, revision label, and permitted excerpt/data; distinguish advance, second, third, annual, and benchmark revisions

Official references: [BEA developer resources](https://www.bea.gov/resources/for-developers) and [BEA release schedule](https://www.bea.gov/news/schedule/).

### 8.5 US Census Bureau Economic Indicators

- `source_name`: US Census Bureau Economic Indicators
- `source_type`: US official statistical agency
- `access_method`: economic-indicator RSS, official release pages, and API
- `update_frequency`: schedule-aware; check every 30 seconds during release windows and every 5 minutes otherwise
- `expected_latency`: target 2 minutes or less for configured releases
- `reliability`: `authority_type=statistical_agency`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: United States with international trade measures
- `categories`: retail sales, durable goods, manufacturing, inventories, construction, housing, wholesale trade, international trade, business formation
- `ticker_mapping_possible`: indirect after resolving release, industries, countries, commodities, and regions
- `duplicate_risk`: high across indicator feeds, joint BEA releases, revisions, aggregators, and publisher reports
- `copyright/storage_considerations`: retain official URL, exact reported precision, release/reference periods, revision state, and required Census attribution; do not alter official numeric precision

Official references: [Census RSS feeds](https://www.census.gov/about/contact-us/feeds.html) and [Economic Indicators API](https://www.census.gov/data/developers/data-sets/economic-indicators.html).

### 8.6 US Department of the Treasury

- `source_name`: US Department of the Treasury
- `source_type`: US executive financial-policy authority
- `access_method`: official webpage and any current officially published subscription/RSS endpoint approved during connector validation
- `update_frequency`: event-driven webpage/feed checks every 2–5 minutes, subject to access policy
- `expected_latency`: target 10 minutes or less; target 2 minutes where a reliable official feed exists
- `reliability`: `authority_type=executive_policy_body`; `verification_status=official_domain_verified`; `historical_quality=acceptable` until connector timeliness is measured; `governance_status=approved`
- `geographic_scope`: United States and global financial-policy relationships
- `categories`: Treasury policy, debt and financing announcements, sanctions, foreign exchange policy, financial regulation, international finance, statements and speeches
- `ticker_mapping_possible`: indirect after normalizing policy, countries, sanctioned entities, sectors, institutions, and companies
- `duplicate_risk`: high across Treasury categories, OFAC-related publications, aggregators, and government/publisher restatements
- `copyright/storage_considerations`: store canonical official URL, title, verified or editorially overridden publication time, permitted excerpt, and update state; separately govern attachments, seals/logos, and third-party material

Official reference: [Treasury press releases](https://home.treasury.gov/news/press-releases).

### 8.7 Office of the US Trade Representative

- `source_name`: Office of the United States Trade Representative (USTR)
- `source_type`: US trade-policy authority
- `access_method`: official webpage; official RSS/API only if validated and documented
- `update_frequency`: event-driven checks every 2–5 minutes, with schedule-aware checks for announced actions
- `expected_latency`: target 10 minutes or less
- `reliability`: `authority_type=trade_authority`; `verification_status=official_domain_verified`; `historical_quality=unmeasured` until connector observation; `governance_status=approved`
- `geographic_scope`: United States and global trade partners
- `categories`: tariffs, trade agreements, investigations, disputes, market access, supply chains, industrial and digital trade policy
- `ticker_mapping_possible`: indirect after normalizing policy, product categories, countries, sectors, companies, and commodities
- `duplicate_risk`: high with White House, Commerce, Treasury, Federal Register, and publisher coverage
- `copyright/storage_considerations`: metadata/excerpt/link by default; preserve official action identifiers and effective dates; validate attachments and third-party rights separately

### 8.8 US Department of Commerce

- `source_name`: US Department of Commerce
- `source_type`: US economic and industrial-policy authority
- `access_method`: official webpage and approved agency feeds
- `update_frequency`: event-driven checks every 2–5 minutes
- `expected_latency`: target 10 minutes or less
- `reliability`: `authority_type=executive_policy_body`; `verification_status=official_domain_verified`; `historical_quality=unmeasured` until connector observation; `governance_status=approved`
- `geographic_scope`: United States with global trade, technology, and industry reach
- `categories`: industrial policy, trade, semiconductors, technology, supply chains, investment, export promotion, economic releases
- `ticker_mapping_possible`: indirect after entity, program, industry, country, and policy normalization
- `duplicate_risk`: high with BIS, Census, USTR, White House, company announcements, and aggregators
- `copyright/storage_considerations`: metadata/excerpt/link by default; retain responsible sub-agency and official program identifiers; apply asset-specific rights

### 8.9 Bureau of Industry and Security

- `source_name`: Bureau of Industry and Security (BIS)
- `source_type`: US export-control and industrial-security regulator
- `access_method`: official webpage and approved official feeds
- `update_frequency`: event-driven checks every 2–5 minutes
- `expected_latency`: target 10 minutes or less
- `reliability`: `authority_type=regulator`; `verification_status=official_domain_verified`; `historical_quality=unmeasured` until connector observation; `governance_status=approved`
- `geographic_scope`: United States with global entity, country, and technology controls
- `categories`: export controls, entity restrictions, semiconductors, AI technology, enforcement, supply chains, national-security trade policy
- `ticker_mapping_possible`: indirect after resolving controlled entities, technologies, countries, sectors, and affected companies
- `duplicate_risk`: high with Commerce, Federal Register, company disclosures, foreign official responses, and aggregators
- `copyright/storage_considerations`: metadata/excerpt/link by default; store rule/action identifiers, publication and effective times, and correction state; link official legal text rather than paraphrasing it as analysis

### 8.10 Priority-universe company Investor Relations

- `source_name`: Configurable Priority Company IR Universe
- `source_type`: issuer official communications; each company/channel is a separate `Source` record
- `access_method`: official API or RSS where available, otherwise specifically approved official webpage monitoring
- `update_frequency`: event-driven; target 1–5 minute feed checks or 5–15 minute webpage checks according to source policy
- `expected_latency`: target 5 minutes for feeds and 15 minutes for webpages
- `reliability`: `authority_type=issuer`; `verification_status=official_domain_verified`; `historical_quality` measured per company/channel; `governance_status=approved` only after per-source onboarding
- `geographic_scope`: issuer-specific and global operations
- `categories`: earnings releases, corporate announcements, executive changes, M&A, products, financing, guidance as reported by the issuer, investor events, IPO communications
- `ticker_mapping_possible`: yes after legal-entity normalization; private companies and IPO candidates may have no current ticker
- `duplicate_risk`: very high with SEC 8-K/6-K filings, press-distribution services, aggregators, mirrored regional sites, and updated releases
- `copyright/storage_considerations`: issuer copyright and terms apply; store metadata, permitted excerpt, canonical link, and official assets only when allowed; do not infer republication rights from public accessibility

The initial configurable universe prioritizes:

1. S&P 500 constituents;
2. Nasdaq-100 constituents;
3. major foreign US-listed issuers;
4. major private companies with material US-equity relevance;
5. IPO candidates; and
6. editor-added companies.

Index membership is a universe-selection input, not an entity identity. Universe versions, inclusion reason, effective dates, and editor overrides are auditable.

### 8.11 US Energy Information Administration

- `source_name`: US Energy Information Administration (EIA)
- `source_type`: US official energy statistical and analysis agency
- `access_method`: RSS for press releases and What's New; API for release metadata and official data references
- `update_frequency`: RSS checks every 2 minutes; schedule-aware checks for configured weekly/monthly releases
- `expected_latency`: target 5 minutes or less
- `reliability`: `authority_type=energy_agency`; `verification_status=official_domain_verified`; `historical_quality=strong` for structured releases, subject to connector measurement; `governance_status=approved`
- `geographic_scope`: United States plus global energy markets
- `categories`: oil, refined products, natural gas, electricity, coal, inventories, production, consumption, trade, forecasts, energy supply chains
- `ticker_mapping_possible`: indirect after commodity, geography, infrastructure, company, and sector normalization
- `duplicate_risk`: high across EIA feeds/data releases, aggregators, commodity reporting, and revision cycles
- `copyright/storage_considerations`: follow EIA API terms and reuse policy; preserve series/release identifiers, units, frequency, revisions, and attribution; do not convert official forecasts into this product's predictions

Official references: [EIA RSS feeds](https://www.eia.gov/tools/rssfeeds/) and [EIA API documentation](https://www.eia.gov/opendata/documentation.php).

## 9. Tier 2 — Provider-neutral aggregation API

### 9.1 Canonical source definition

- `source_name`: V1 Global News Aggregation Provider Slot
- `source_type`: aggregation and delivery intermediary; underlying publisher required
- `access_method`: API
- `update_frequency`: continuous cursor/poll operation according to contract and quota; target checks every 1–2 minutes
- `expected_latency`: acceptance target 5 minutes or less for eligible global business and financial news
- `reliability`: `authority_type=aggregator`; `verification_status=contract_verified` before production; `historical_quality=unmeasured` until trial metrics pass; `governance_status=evaluation`, then `approved` for the selected provider
- `geographic_scope`: global
- `categories`: companies, markets, semiconductors, AI, macroeconomics, central banks, rates, politics/policy, geopolitics, supply chains, commodities, IPO/private-company news
- `ticker_mapping_possible`: provider tickers may be retained only as evidence; canonical entities are resolved first and mapped separately
- `duplicate_risk`: very high across publishers, syndication, repeated provider results, Tier 1 sources, and later premium feeds
- `copyright/storage_considerations`: contract controls storage, excerpts, translation, retention, public display, deletion, and redistribution; default to minimal metadata, permitted excerpt, underlying publisher attribution, and canonical URL

The aggregation provider never becomes the displayed publisher when it merely delivers another publisher's article. Store both `delivery_source_id` and editorial `source_id`.

### 9.2 Mandatory selection gates

The selected provider must demonstrate:

1. global financial and business coverage, including material non-US events;
2. usable English and Chinese discovery or language metadata;
3. canonical underlying publisher identity and URL;
4. original publication timestamps and update behavior;
5. stable provider IDs or sufficient deterministic identity fields;
6. measured latency meeting the V1 target;
7. production licensing compatible with the public product;
8. explicit headline, excerpt, translation, retention, and deletion rights;
9. source allowlisting and blocklisting;
10. reliable cursor/pagination and quota behavior;
11. correction/deletion signaling or an operational reconciliation method; and
12. export/termination provisions that do not trap canonical product data in a provider schema.

### 9.3 Evaluation candidates

| Candidate | Evaluation role | Current documented capabilities to verify | Architecture position |
|---|---|---|---|
| GNews API | First technical-evaluation candidate only | Global sources, real-time/historical search, language/country filters, business and technology categories | No GNews-specific field may enter the main model. |
| NewsAPI | General global-news comparison | Keyword/domain/language/date search and live article metadata | Terms, production rights, retention, and competing-database restrictions require explicit review. |
| Event Registry | Event-oriented global comparison | Global discovery, event grouping, entities, and publisher data | Provider clusters/entities are evidence only; internal clustering remains authoritative. Sentiment features are not requested or stored. |
| Mediastack | General global-news comparison | Country/language/category/source filters and publication timestamps | Must pass provenance, rights, correction, and measured finance-coverage gates. |
| Finance-specialized providers | Required comparison category during implementation planning | Company/security identifiers, financial-news coverage, filings/corporate actions, and lower-latency finance discovery | At least two viable providers must be evaluated through the same canonical contract; provider tickers remain non-authoritative evidence. |

GNews is not preferred, assumed, or preselected. The evaluation result may choose a general provider, a finance-specialized provider, or reject all candidates until licensing and quality requirements are satisfied.

Official candidate references: [GNews documentation](https://docs.gnews.io/), [NewsAPI documentation](https://newsapi.org/docs), [NewsAPI terms](https://newsapi.org/terms), [Event Registry](https://www.eventregistry.org/), and [Mediastack documentation](https://mediastack.com/documentation).

## 10. Tier 3 — Future premium source definitions

All Tier 3 entries have `governance_status=planned_inactive`. Activation requires contract verification, rights-policy approval, connector contract tests, trial quality metrics, and editorial acceptance.

### 10.1 Reuters

- `source_name`: Reuters
- `source_type`: premium independent newswire/publisher
- `access_method`: licensed Reuters Connect API or contract-approved enterprise feed
- `update_frequency`: continuous/push or contract-defined polling
- `expected_latency`: contract-defined; architecture acceptance target 60 seconds where breaking-news delivery is licensed, otherwise 5 minutes
- `reliability`: `authority_type=newswire`; `verification_status=under_review` until a contract is verified; `historical_quality=unmeasured` until trial metrics pass; `governance_status=planned_inactive`
- `geographic_scope`: global
- `categories`: companies, markets, macroeconomics, central banks, politics/policy, geopolitics, technology, commodities, supply chains
- `ticker_mapping_possible`: after entity normalization; retain Reuters identifiers as external evidence
- `duplicate_risk`: very high through syndication, Tier 2 discovery, publisher partners, and official-source overlap
- `copyright/storage_considerations`: contract controls text, media, archive, translation, excerpt, redistribution, territories, entitlements, metering, deletion, and attribution; no ingestion before policy approval

Official reference: [Reuters Connect](https://reutersagency.com/content-delivery-platforms/reuters-connect/).

### 10.2 Bloomberg

- `source_name`: Bloomberg
- `source_type`: premium financial publisher/data provider
- `access_method`: contract-approved Data License REST/SFTP/cloud delivery, Server API, or licensed news feed
- `update_frequency`: continuous, scheduled, or contract-defined by product
- `expected_latency`: contract-defined; architecture acceptance target 60 seconds for licensed real-time news or 5 minutes for scheduled API delivery
- `reliability`: `authority_type=premium_publisher`; `verification_status=under_review` until a contract is verified; `historical_quality=unmeasured` until trial metrics pass; `governance_status=planned_inactive`
- `geographic_scope`: global
- `categories`: companies, markets, macroeconomics, central banks, policy, technology, commodities, supply chains, reference-linked financial news
- `ticker_mapping_possible`: after entity normalization; Bloomberg identifiers remain external mappings
- `duplicate_risk`: high with official sources, Tier 2 discovery, and other premium reporting
- `copyright/storage_considerations`: product-specific entitlements and contract govern storage, display, translation, redistribution, derived data, usage monitoring, and off-platform access

Official references: [Bloomberg Data License](https://professional.bloomberg.com/products/data/data-management/data-license/) and [Bloomberg Server API](https://professional.bloomberg.com/products/data/data-connectivity/server-api/).

### 10.3 Dow Jones / The Wall Street Journal

- `source_name`: Dow Jones / The Wall Street Journal
- `source_type`: premium publisher/newswire/content service
- `access_method`: licensed Dow Jones/Factiva/Newswires API or contract-approved feed
- `update_frequency`: continuous or contract-defined
- `expected_latency`: contract-defined; architecture acceptance target 5 minutes or less
- `reliability`: `authority_type=premium_publisher`; `verification_status=under_review` until a contract is verified; `historical_quality=unmeasured` until trial metrics pass; `governance_status=planned_inactive`
- `geographic_scope`: global with strong US business/market coverage
- `categories`: companies, markets, economy, policy, technology, commodities, supply chains, geopolitics
- `ticker_mapping_possible`: after entity normalization; provider identifiers remain external mappings
- `duplicate_risk`: high across Dow Jones products, syndication, Tier 2 results, official releases, and other premium reporting
- `copyright/storage_considerations`: exact licensed product and contract determine article, metadata, excerpt, archive, translation, redistribution, paywall, entitlement, and deletion behavior

### 10.4 Financial Times

- `source_name`: Financial Times
- `source_type`: premium financial publisher
- `access_method`: licensed enterprise/syndication API or contract-approved feed
- `update_frequency`: continuous or contract-defined
- `expected_latency`: contract-defined; architecture acceptance target 5 minutes or less
- `reliability`: `authority_type=premium_publisher`; `verification_status=under_review` until a contract is verified; `historical_quality=unmeasured` until trial metrics pass; `governance_status=planned_inactive`
- `geographic_scope`: global
- `categories`: companies, markets, macroeconomics, central banks, politics/policy, geopolitics, technology, commodities, trade, supply chains
- `ticker_mapping_possible`: after entity normalization; provider identifiers remain external mappings
- `duplicate_risk`: high with Tier 2 discovery, official sources, and other premium reporting
- `copyright/storage_considerations`: contract controls article access, excerpts, archive, translation, public display, redistribution, paywall/entitlements, territories, and termination handling

## 11. Future Global Primary Sources

### 11.1 Source-family definition

- `source_name`: Configurable Global Primary Sources
- `source_type`: non-US central bank, statistical agency, regulator, trade ministry, exchange, energy/commodity body, court, or other official institution; each institution/endpoint receives its own `Source` record
- `access_method`: official API, RSS, or specifically approved official webpage
- `update_frequency`: source- and schedule-specific; release-calendar-aware where available
- `expected_latency`: target 2–15 minutes according to interface quality and market relevance
- `reliability`: `authority_type` set to the institution's controlled class; `verification_status=official_domain_verified`; `historical_quality=unmeasured` at onboarding; `governance_status=evaluation` until approved
- `geographic_scope`: institution-specific, including regional and global bodies
- `categories`: monetary policy, economic statistics, securities regulation, trade, tariffs, export controls, exchanges, commodities, supply chains, sanctions, competition, and industrial policy
- `ticker_mapping_possible`: indirect after entity, jurisdiction, instrument, sector, commodity, and event normalization
- `duplicate_risk`: high with domestic mirrors, multilingual releases, joint statements, exchanges, aggregators, and premium reporting
- `copyright/storage_considerations`: source-specific law, terms, attribution, language, translation, logo, retention, and redistribution rules; “official” does not mean unrestricted

Adding a global official institution requires configuration and an adapter compatible with existing contracts. It must not require a `SourceItem`, entity, event-cluster, edition, or ticker-mapping schema change.

## 12. Recommended V1 implementation order

1. **Canonical source/entity/time/rights contracts**
   - Source Registry, governance profile, rights policy, endpoints, source items, observations, versions, entity model, security mapping, duplicate groups, event links, quarantine, and audit.
2. **SEC EDGAR**
   - Establish structured IDs, update/version handling, primary-source precedence, and fair-access behavior.
3. **Federal Reserve**
   - Establish RSS, scheduled releases, policy effective times, speeches/testimony, and corrections.
4. **Tier 2 aggregation API**
   - Establish global discovery early; evaluate provider-neutral general and finance-specialized candidates.
5. **BLS / BEA / Census**
   - Establish scheduled statistical releases, revisions, joint releases, exact precision, and indirect entity relevance.
6. **Treasury / USTR / Commerce / BIS**
   - Establish policy, tariff, sanctions, trade, export-control, and effective-time records.
7. **Priority-universe company IR**
   - Onboard configurable companies through repeatable governance and endpoint templates.
8. **EIA**
   - Establish energy release/data linkage while keeping agency forecasts distinct from product predictions.
9. **Additional global primary sources and IR sources through configuration**
   - Expand only after source onboarding, rights, and operational metrics are repeatable.
10. **Tier 3 only after licensing**
   - Activate premium adapters without changing the canonical model.

## 13. Quarantine, dead-letter, and replay workflow

### 13.1 Quarantine

Content or policy failures enter quarantine, including:

- unknown or unapproved source;
- canonical URL missing or invalid;
- publication time missing/untrustworthy without an approved override;
- malformed payload or unsupported schema;
- rights policy missing, expired, or contradictory;
- publisher identity unresolved;
- original language unresolved;
- entity or duplicate ambiguity requiring review; and
- suspicious timestamp, update, or content behavior.

A quarantine record retains item/observation identity, safe diagnostic snapshot, reason codes, connector/rule versions, attempts, timestamps, and operator actions. Rights policy controls any raw payload retained for debugging.

### 13.2 Dead letter

Exhausted delivery or processing jobs enter a dead-letter queue, including repeated authentication, network, quota, parser, storage, or downstream-service failures. The dead-letter record references the source, endpoint, job type, checkpoint, attempts, last error classification, and trace ID.

### 13.3 Replay

Authorized operators can replay quarantined items or dead-letter jobs after correcting source configuration, schema mapping, rights, timestamp evidence, or infrastructure. Replay uses the original idempotency key, produces a new audited attempt, and cannot create a duplicate `SourceItem` or skip current rights/governance validation.

No connector may catch and discard a failed record without an observable terminal state.

## 14. Connector failure and health policy

- Respect official access rules, quotas, robots directives where applicable, credentials, and publisher terms.
- Use bounded exponential backoff with jitter for transient failures.
- Honor explicit provider retry windows and rate-limit responses.
- Isolate connector failures so they do not block other sources or edition publication.
- Detect schema drift before mapping corrupted content into canonical records.
- Distinguish a legitimately quiet source from a stale connector using schedules, historical cadence, and endpoint health.
- Alert on authentication failure, rights-policy expiry, abnormal volume, timestamp regression, duplicate surge, stale scheduled release, and replay backlog.
- Pause automatically when repeated failures threaten source integrity or access compliance.
- Preserve checkpoints so recovery does not require a destructive full re-fetch.

## 15. Validation and acceptance

### 15.1 Shared contract tests

Every connector must demonstrate that it:

- accepts only active approved source/endpoint configuration;
- emits canonical fields without provider leakage;
- retains source URL and time provenance;
- applies the active rights-policy snapshot;
- classifies errors as retryable, quarantine, rights, authentication, rate-limit, schema, or terminal;
- preserves stable identity across replay;
- emits health and latency metrics; and
- passes duplicate, update, correction, and deletion fixtures.

### 15.2 Required architecture tests

1. Replacing the Tier 2 vendor requires no main-schema change.
2. Adding a Tier 3 provider requires no main-schema change.
3. Adding a non-US official source requires no main-schema change.
4. Independent reports remain separate source items inside an event cluster.
5. Exact repeat observations do not create duplicate source items.
6. Syndicated copies retain provenance and do not count as independent confirmation.
7. Every event link retains method, confidence, evidence entities/identifiers, time window, and audit history.
8. Entity normalization occurs before optional many-to-many security mapping.
9. A global event can map to multiple US securities without changing source identity.
10. Missing publication time fails closed unless an explicit audited editorial override exists.
11. Retrieval time is never silently used as original publication time.
12. Malformed and exhausted items are replayable from quarantine/dead letter.
13. Rights rules prevent unauthorized text, image, translation, retention, or redistribution.
14. No source or canonical item contract contains analysis, sentiment, prediction, recommendation, advice, or predicted-price fields.

### 15.3 V1 source acceptance targets

- 100% of publishable items have a canonical source URL.
- 100% have verified original publication time or an explicit audited editorial override.
- 100% reference a valid rights-policy snapshot.
- 100% identify the editorial source; Tier 2 delivery is never misrepresented as the publisher.
- Source health and `first_seen_at - published_at` latency are measurable by endpoint.
- No malformed or failed item is silently dropped.
- The Tier 2 provider passes production-rights review and a representative global finance-coverage trial.
- The initial company universe is versioned, configurable, expandable, and auditable.

## 16. Source-governance review cadence

- Review new sources before activation.
- Review Tier 2 and Tier 3 contracts and rights before every activation or material contract change.
- Review active source governance at least quarterly and after any material correction, rights, identity, schema, or access incident.
- Review company-universe membership on a scheduled basis and preserve effective versions.
- Automatically remind owners before rights policies, credentials, contracts, or governance approvals expire.
- Pause or revoke sources that fail verification, rights, historical-quality, or access-compliance requirements.

## 17. Decisions deliberately deferred

The following are implementation-plan decisions rather than source-model decisions:

- the selected Tier 2 vendor;
- specific finance-specialized candidates included in the commercial evaluation;
- connector language, framework, queue, and infrastructure products;
- exact polling intervals after observed rate limits and source behavior;
- paid premium activation order; and
- which global official institutions enter the first post-core expansion batch.

These deferrals do not leave the canonical model ambiguous: all candidates must satisfy the same source, governance, rights, time, entity, duplicate, audit, and failure contracts.
