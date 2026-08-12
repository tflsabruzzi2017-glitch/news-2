# News Source Architecture

## 1. Purpose

This document defines the source hierarchy, canonical source contracts, governance model, recommended V1 source inventory, integration order, rights controls, and validation requirements for the bilingual US-market daily news product.

The architecture collects approved sources continuously or on a schedule. Public delivery remains the previous-day edition defined in `PRD.md`; this document does not introduce a public real-time feed.

For V1 source selection and source-data cost, this document narrows the generic provider-neutral source strategy in `PRD.md` and `PROJECT_STRUCTURE.md`: no paid news feed, aggregation API, or premium publisher is active or required. The `$0` constraint applies to news-data/API subscriptions, not ordinary hosting or application infrastructure.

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
13. V1 news-data and news-API subscription cost must be exactly `$0`.
14. V1 must not require a paid plan, purchase, expiring trial, credit card, or later conversion to a paid source.
15. Public availability or zero price does not by itself grant automated-access, storage, translation, or display rights.
16. V1 optimizes for coverage of materially relevant events from high-quality free sources, not maximum article volume.

## 3. Operating model

### 3.1 Internal cadence versus public cadence

- **Internal ingestion:** near-real-time where a source supports it, otherwise schedule-aware polling.
- **Editorial processing:** continuous normalization, provenance validation, entity resolution, deduplication, clustering, translation, ranking, and review.
- **Public publication:** one edition at 6:00 a.m. `America/New_York` covering the previous Eastern calendar day.

`expected_latency` in this document means the operating target between the source's verified `published_at` and this system's `first_seen_at`. It is an ingestion target, not a promise made on behalf of the publisher and not the public publication delay.

### 3.2 Source hierarchy

#### Tier 1A — US Primary / Official Sources

Free authoritative evidence from US issuers, regulators, the central bank, statistical agencies, government bodies, exchanges, and other institutions.

#### Tier 1B — Global Primary / Official Sources

Free official releases from non-US central banks, international organizations, statistical agencies, regulators, trade ministries, exchanges, and other institutions selected for material relevance to US equities.

#### Tier 2 — Free Supplementary Discovery

Optional RSS, public structured feeds, and genuinely free API tiers that pass production-use, rights, provenance, stability, and cost gates. V1 has no required Tier 2 provider.

#### Future paid sources — Inactive

Paid aggregation and premium providers remain documented for future activation through the provider-adapter boundary. They are not V1 dependencies and are not purchased or required.

### 3.3 Zero-cost eligibility rule

A source is eligible for V1 only when all of the following are true at activation:

- its news data or API is available for production use at no subscription or usage charge;
- it does not require a purchase, paid account, expiring trial, credit balance funded by payment, or contractual minimum;
- its terms and access rules permit the proposed automated retrieval;
- its rights policy permits the exact metadata, excerpt, translation, retention, and display behavior configured for it;
- its interface is stable enough for governed operation; and
- it can be disabled without breaking other source ingestion, edition construction, or the canonical model.

“Free trial,” “development only,” unclear commercial-use terms, or a free tier that cannot legally support this public product is not V1-eligible. Source owners must revalidate zero-cost and rights status before activation and at least quarterly afterward. If a source becomes paid or ineligible, it is paused before the new terms take effect.

Official-webpage monitoring is not a general scraping license. It is allowed only for a specifically approved URL or narrowly bounded page family after documented review of access terms, robots directives where applicable, copyright/reuse limits, request rate, page stability, and a less intrusive feed/API alternative. If any requirement is unclear or unstable, the endpoint remains manual/editorial discovery or is excluded; the connector must fail closed.

### 3.4 Precedence rule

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
| `cost_class` | `free_official`, `free_supplementary`, or `future_paid_inactive`. |
| `cost_verified_at` | Time at which production price and eligibility were last verified. |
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
- health status and last successful retrieval;
- production price, free-tier limits, and cost-verification evidence; and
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

## 8. Tier 1A — Recommended US V1 source definitions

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

### 8.7 Office of Foreign Assets Control

- `source_name`: Office of Foreign Assets Control (OFAC)
- `source_type`: US sanctions authority within the Treasury Department
- `access_method`: official recent-actions pages, sanctions-list data files, and any approved official feeds
- `update_frequency`: event-driven checks every 2–5 minutes; scheduled reconciliation of sanctions-list files
- `expected_latency`: target 10 minutes or less for material actions
- `reliability`: `authority_type=regulator`; `verification_status=official_domain_verified`; `historical_quality=acceptable` until connector timeliness is measured; `governance_status=approved`
- `geographic_scope`: United States sanctions policy with global entities, vessels, jurisdictions, and transactions
- `categories`: sanctions, designations, removals, general licenses, enforcement, energy, finance, shipping, trade, geopolitics
- `ticker_mapping_possible`: indirect after resolving sanctioned entities, ownership relationships, countries, vessels, sectors, commodities, and affected companies
- `duplicate_risk`: very high with Treasury press releases, sanctions-list updates, joint actions, company disclosures, and publisher reports
- `copyright/storage_considerations`: retain canonical official URLs, action/list identifiers, publication and effective times, update state, and permitted metadata; apply separate rights rules to seals, attachments, and third-party material

OFAC remains a separate governed source even when Treasury republishes the same action. Exact and syndicated relationships link the records without losing provenance.

### 8.8 Office of the US Trade Representative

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

### 8.9 US Department of Commerce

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

### 8.10 Bureau of Industry and Security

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

### 8.11 Priority-universe company Investor Relations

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

### 8.12 US Energy Information Administration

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

### 8.13 Other market-relevant US regulators and agencies

- `source_name`: Configurable Additional US Official Sources
- `source_type`: US regulator, enforcement agency, banking supervisor, competition authority, housing regulator, exchange/SRO, court, or other official institution; each receives its own source record
- `access_method`: free official API, RSS, public feed, or specifically approved official webpage
- `update_frequency`: source- and schedule-specific
- `expected_latency`: target 2–15 minutes according to interface quality and material relevance
- `reliability`: `authority_type` set per institution; `verification_status=official_domain_verified`; `historical_quality=unmeasured` at onboarding; `governance_status=evaluation` until approved
- `geographic_scope`: United States with institution-specific international reach
- `categories`: derivatives, banking, competition, antitrust, consumer finance, housing finance, enforcement, market structure, systemic risk, listed markets
- `ticker_mapping_possible`: indirect after organization, action, rule, sector, instrument, country, and event normalization
- `duplicate_risk`: high with joint agency actions, Federal Register notices, company disclosures, Tier 2 feeds, and later publisher reporting
- `copyright/storage_considerations`: official status and zero price do not imply unrestricted reuse; validate automated access and field-level storage/display rights per endpoint

Priority candidates include the CFTC, FTC, DOJ Antitrust Division, FDIC, OCC, and FHFA. Each is activated only when measured coverage value, access suitability, and rights justify maintenance.

## 9. Tier 1B — Free Global Primary Sources

These sources are included selectively when their monetary, trade, economic, regulatory, commodity, or supply-chain releases have material or credible potential effects on US equities. Each institution and endpoint receives its own governed source record.

### 9.1 European Central Bank

- `source_name`: European Central Bank (ECB)
- `source_type`: supranational central bank
- `access_method`: official RSS, release calendars/pages, and free SDMX data API where relevant
- `update_frequency`: event-driven RSS checks every 1–2 minutes with schedule-aware polling
- `expected_latency`: target 5 minutes or less for configured releases
- `reliability`: `authority_type=central_bank`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: euro area with global monetary and financial impact
- `categories`: monetary policy, interest rates, press conferences, speeches, banking supervision, liquidity, exchange rates, financial stability, statistics
- `ticker_mapping_possible`: indirect after institution, policy, currency, country, sector, and event normalization
- `duplicate_risk`: high across ECB feeds, national central banks, transcripts, aggregators, and publisher reports
- `copyright/storage_considerations`: use official feed/API terms; store only rights-approved metadata, excerpts, and links; distinguish public-domain MID content from other ECB material

Official references: [ECB RSS feeds](https://www.ecb.europa.eu/home/html/rss.en.html) and [ECB data services](https://www.ecb.europa.eu/stats/accessing-our-data/html/index.en.html).

### 9.2 Bank of England

- `source_name`: Bank of England (BoE)
- `source_type`: national central bank and prudential regulator
- `access_method`: official RSS plus release calendars/pages
- `update_frequency`: event-driven RSS checks every 1–2 minutes with schedule-aware polling
- `expected_latency`: target 5 minutes or less for configured releases
- `reliability`: `authority_type=central_bank`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: United Kingdom with global monetary and financial impact
- `categories`: monetary policy, Bank Rate, MPC/FPC/PRA releases, financial stability, speeches, banking regulation, statistics
- `ticker_mapping_possible`: indirect after institution, policy, currency, country, sector, and entity normalization
- `duplicate_risk`: high across BoE categories, UK regulators, aggregators, and publisher coverage
- `copyright/storage_considerations`: apply current BoE website/feed terms; store rights-approved metadata, excerpts, and canonical links; assess publications and media assets separately

Official references: [Bank of England RSS](https://www.bankofengland.co.uk/rss) and [latest/upcoming releases](https://www.bankofengland.co.uk/news/latest-and-upcoming).

### 9.3 Bank of Japan

- `source_name`: Bank of Japan (BoJ)
- `source_type`: national central bank
- `access_method`: official general/statistics RSS plus release schedules/pages
- `update_frequency`: event-driven RSS checks every 1–2 minutes with schedule-aware polling
- `expected_latency`: target 5 minutes or less for English releases; record later translation publication separately
- `reliability`: `authority_type=central_bank`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: Japan with global monetary, currency, and financial impact
- `categories`: monetary policy, rates, market operations, speeches, financial stability, inflation, monetary and financial statistics
- `ticker_mapping_possible`: indirect after institution, policy, currency, country, sector, and entity normalization
- `duplicate_risk`: high across Japanese/English versions, general/statistics feeds, aggregators, and publisher coverage
- `copyright/storage_considerations`: preserve original-language and English-release relationships; apply current BoJ reuse terms to text, tables, PDFs, and logos separately

Official references: [BoJ website/RSS guidance](https://www.boj.or.jp/en/tips.htm) and [release schedule](https://www.boj.or.jp/en/about/calendar/index.htm).

### 9.4 International Monetary Fund

- `source_name`: International Monetary Fund (IMF)
- `source_type`: international financial institution
- `access_method`: official news pages, public feeds where currently supported, release calendars, and free official data interfaces where relevant
- `update_frequency`: approved feed checks every 5 minutes or conservative page checks every 15 minutes
- `expected_latency`: target 15 minutes or less
- `reliability`: `authority_type=international_organization`; `verification_status=official_domain_verified`; `historical_quality=acceptable` until endpoint metrics are measured; `governance_status=approved`
- `geographic_scope`: global
- `categories`: global economy, country programs, financial stability, debt, exchange rates, trade, commodities, policy statements, World Economic Outlook releases
- `ticker_mapping_possible`: indirect after country, institution, policy, commodity, sector, and event normalization
- `duplicate_risk`: high across multilingual versions, joint statements, member-government releases, and news coverage
- `copyright/storage_considerations`: free public access does not imply unrestricted reuse; activate only approved interfaces and store rights-approved metadata/excerpts/links with IMF attribution

Official reference: [IMF News](https://www.imf.org/en/news).

### 9.5 World Trade Organization

- `source_name`: World Trade Organization (WTO)
- `source_type`: international trade institution
- `access_method`: official RSS and official documents/news pages
- `update_frequency`: RSS checks every 5 minutes
- `expected_latency`: target 10 minutes or less
- `reliability`: `authority_type=international_organization`; `verification_status=official_domain_verified`; `historical_quality=strong`; `governance_status=approved`
- `geographic_scope`: global
- `categories`: trade policy, tariffs, disputes, agreements, trade statistics, supply chains, market access, ministerial decisions
- `ticker_mapping_possible`: indirect after country, product, industry, policy, commodity, and entity normalization
- `duplicate_risk`: high across joint statements, member-country sources, multilingual items, and news coverage
- `copyright/storage_considerations`: WTO encourages news dissemination with attribution but restricts logo use; apply current copyright terms and store only permitted content

Official reference: [WTO RSS feeds](https://www.wto.org/english/res_e/webcas_e/rss_e.htm).

### 9.6 Organisation for Economic Co-operation and Development

- `source_name`: Organisation for Economic Co-operation and Development (OECD)
- `source_type`: international economic-policy and statistical organization
- `access_method`: official newsroom/release calendar and free SDMX API; RSS/public feeds only when currently documented and approved
- `update_frequency`: schedule-aware checks every 5 minutes around releases and every 15 minutes otherwise
- `expected_latency`: target 15 minutes or less
- `reliability`: `authority_type=international_organization`; `verification_status=official_domain_verified`; `historical_quality=acceptable`; `governance_status=approved`
- `geographic_scope`: member economies and global comparisons
- `categories`: GDP, inflation, labor, trade, taxation, corporate policy, technology, supply chains, leading indicators, economic outlooks
- `ticker_mapping_possible`: indirect after country, indicator, policy, industry, sector, and event normalization
- `duplicate_risk`: high across national statistical agencies, revisions, joint releases, and publisher coverage
- `copyright/storage_considerations`: OECD states its data API is free subject to terms and rate limits; apply separate rights policies to data, news text, reports, and media

Official references: [OECD free data API](https://www.oecd.org/en/data/insights/data-explainers/2024/09/api.html) and [OECD news/events](https://www.oecd.org/en/news-events.html).

### 9.7 UN Trade and Development

- `source_name`: UN Trade and Development (UNCTAD)
- `source_type`: United Nations trade, investment, and development body
- `access_method`: official media/news pages and approved public feeds or data endpoints where available
- `update_frequency`: approved feed checks every 5 minutes or conservative page checks every 15 minutes
- `expected_latency`: target 15 minutes or less
- `reliability`: `authority_type=international_organization`; `verification_status=official_domain_verified`; `historical_quality=acceptable` until endpoint metrics are measured; `governance_status=approved`
- `geographic_scope`: global
- `categories`: trade, investment, shipping, supply chains, commodities, critical minerals, digital economy, debt, competition, development finance
- `ticker_mapping_possible`: indirect after country, commodity, transport route, policy, industry, sector, and entity normalization
- `duplicate_risk`: high across multilingual releases, UN bodies, joint statements, and publisher coverage
- `copyright/storage_considerations`: activate only interfaces whose access and reuse terms support the configured behavior; default to metadata, permitted excerpt, and canonical link

Official reference: [UNCTAD Media Centre](https://unctad.org/media-centre).

### 9.8 Additional global official sources

- `source_name`: Configurable Additional Global Primary Sources
- `source_type`: non-US central bank, statistical agency, regulator, trade ministry, exchange, energy/commodity body, court, or other official institution; each receives its own source record
- `access_method`: free official API, RSS, public feed, or specifically approved official webpage
- `update_frequency`: source- and schedule-specific
- `expected_latency`: target 2–15 minutes according to interface quality and material relevance
- `reliability`: `authority_type` set per institution; `verification_status=official_domain_verified`; `historical_quality=unmeasured` at onboarding; `governance_status=evaluation` until approved
- `geographic_scope`: institution-specific, regional, or global
- `categories`: monetary policy, economic statistics, securities regulation, trade, tariffs, export controls, exchanges, commodities, supply chains, sanctions, competition, industrial policy
- `ticker_mapping_possible`: indirect after entity, jurisdiction, instrument, sector, commodity, and event normalization
- `duplicate_risk`: high with domestic mirrors, translations, joint statements, aggregators, and publishers
- `copyright/storage_considerations`: source-specific automated-access and reuse review is mandatory; official status and zero price do not imply unrestricted use

Candidates are selected from measured coverage gaps and US-equity relevance. Adding one must not require a `SourceItem`, entity, event-cluster, edition, or ticker-mapping schema change.

## 10. Tier 2 — Free Supplementary Discovery

### 10.1 Optional source-family definition

- `source_name`: Approved Free Supplementary Discovery Source
- `source_type`: RSS publisher feed, public structured feed, or genuinely free production API; each source/provider receives its own source record
- `access_method`: RSS, public feed, or free API
- `update_frequency`: source-specific and within documented quotas
- `expected_latency`: measured during evaluation; target 15 minutes or less
- `reliability`: authority and verification are source-specific; `historical_quality=unmeasured` at onboarding; `governance_status=evaluation` until all gates pass
- `geographic_scope`: source-specific or global
- `categories`: V1 coverage categories only
- `ticker_mapping_possible`: source tickers are evidence only; normalize entities before security mapping
- `duplicate_risk`: very high across Tier 1, syndication, other free feeds, and future paid providers
- `copyright/storage_considerations`: activate only when production use and configured metadata, excerpt, translation, retention, display, and deletion behavior are explicitly permitted at no cost

Tier 2 is optional. Its total removal must leave Tier 1 ingestion, editorial processing, and edition publication functional. The delivery provider is never displayed as the publisher when it merely relays another publisher's item.

### 10.2 Activation gates

Every candidate must pass:

1. exact `$0` production price with no paid dependency or expiring trial;
2. automated-access and commercial/public-product eligibility;
3. underlying publisher identity, canonical URL, and original publication time;
4. explicit rights for every stored or displayed field;
5. stable IDs or deterministic identity evidence;
6. usable quotas, pagination/cursors, and correction/deletion behavior;
7. allowlisting/blocklisting or equivalent source governance;
8. measured contribution to material-event coverage rather than raw volume;
9. acceptable stability and historical quality; and
10. clean disablement without schema or publication changes.

Free publisher RSS, public institutional feeds, and genuinely free APIs may be evaluated. Named paid or trial-oriented aggregators are not V1 candidates merely because they advertise a limited free tier.

## 11. Future Paid Source Expansion

Paid aggregation and premium sources are inactive future integrations. This includes GNews, NewsAPI, Event Registry, Mediastack, Benzinga, Reuters, Bloomberg, Dow Jones / The Wall Street Journal, Financial Times, and similar services. V1 neither purchases nor requires them.

### 11.1 Activation model

A future paid source is enabled by adding or approving:

- a provider adapter that implements the existing canonical contract;
- delivery-source and endpoint records in the Source Registry;
- contract-verified governance and versioned rights policies;
- credential and entitlement references;
- provider-specific external-ID mappings;
- connector contract, replay, rights, and deletion tests;
- latency, completeness, and duplicate-quality trial metrics; and
- operational dashboards and cost/contract-expiry controls.

The adapter emits the existing `SourceItem`, `SourceItemObservation`, `SourceItemVersion`, normalized entity links, `SyndicationGroup`, and `EventCluster` relationships. Provider-specific payloads, entities, tickers, topic labels, sentiment, clusters, and identifiers remain external evidence. Sentiment is not requested, persisted, or displayed.

### 11.2 Schema compatibility guarantee

Activating a paid provider must not require changes to the main source, source-item, edition, entity, security-mapping, duplicate/syndication, or event-cluster schema. A main-schema migration indicates that the adapter boundary is leaking and blocks activation until corrected. Provider-specific entitlement or external-reference tables may be added behind the adapter without changing canonical consumers.

### 11.3 Rights and precedence

Paid access does not imply public republication, translation, archival, or redistribution rights. Contract terms control every use. The underlying publisher remains identifiable when an aggregator delivers its work, and official sources remain canonical for their own filings, releases, and decisions. Independent paid reporting remains a separate source item within the relevant event cluster.

### 11.4 Future provider evaluation

Future selection compares general global aggregators, finance-specialized feeds, and premium publishers through the same provider-neutral contract. Evaluation considers material-event coverage, source provenance, latency, correction behavior, entity evidence, bilingual rights, retention, redistribution, termination/export terms, cost, and operational reliability. No named provider is preferred or assumed in advance.

## 12. Recommended V1 implementation order

1. **Canonical source/entity/time/rights contracts**
   - Source Registry, governance profile, rights policy, endpoints, source items, observations, versions, entity model, security mapping, duplicate groups, event links, quarantine, and audit.
2. **SEC EDGAR**
   - Establish structured IDs, update/version handling, primary-source precedence, and fair-access behavior.
3. **Federal Reserve / FOMC**
   - Establish RSS, scheduled releases, policy effective times, speeches/testimony, and corrections.
4. **BLS / BEA / Census**
   - Establish scheduled statistical releases, revisions, joint releases, exact precision, and indirect entity relevance.
5. **Treasury / OFAC**
   - Establish financial policy, sanctions, entity/list relationships, and effective-time records.
6. **USTR / Commerce / BIS**
   - Establish tariff, trade, export-control, industrial-policy, and effective-time records.
7. **Priority-universe company Investor Relations**
   - Onboard configurable companies through repeatable governance and endpoint templates.
8. **EIA**
   - Establish energy release/data linkage while keeping agency forecasts distinct from product predictions.
9. **ECB / Bank of England / Bank of Japan**
   - Establish free global central-bank discovery, multilingual releases, and international monetary-policy events.
10. **IMF / WTO / OECD / UNCTAD**
   - Establish global macroeconomic, trade, investment, commodity, and supply-chain official coverage.
11. **Other high-value US and global official sources**
   - Add CFTC, FTC, DOJ Antitrust, FDIC, OCC, FHFA, exchanges, regulators, agencies, and other institutions according to evidenced coverage gaps and US-equity relevance.
12. **Approved free supplementary discovery sources**
   - Add individually optional sources only after cost, production-use, rights, provenance, stability, and material-coverage gates pass.

Paid providers are outside the V1 implementation order.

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

1. Removing every Tier 2 source leaves Tier 1 ingestion and edition publication functional.
2. Adding any future paid provider requires no main-schema change.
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
15. Every active V1 source has verified `$0` production subscription/API cost.
16. Development-only access, an expiring trial, or a payment-backed credit tier fails V1 activation.
17. Cost or terms changing from eligible to ineligible pauses the affected source without disrupting publication.

### 15.3 V1 source acceptance targets

- 100% of publishable items have a canonical source URL.
- 100% have verified original publication time or an explicit audited editorial override.
- 100% reference a valid rights-policy snapshot.
- 100% identify the editorial source; Tier 2 delivery is never misrepresented as the publisher.
- Source health and `first_seen_at - published_at` latency are measurable by endpoint.
- No malformed or failed item is silently dropped.
- 100% of active V1 sources have current evidence of zero subscription/API cost and production eligibility.
- No paid, development-only, or expiring-trial source is required for V1.
- Disabling every optional Tier 2 source does not impair Tier 1 ingestion or edition publication.
- Each Tier 2 source passes production-rights review and demonstrates material coverage contribution.
- The initial company universe is versioned, configurable, expandable, and auditable.

## 16. Source-governance review cadence

- Review new sources before activation.
- Review Tier 2 cost, production eligibility, and rights before activation and after any material terms change.
- Review future paid contracts and rights before any post-V1 activation.
- Review active source governance at least quarterly and after any material correction, rights, identity, schema, or access incident.
- Review company-universe membership on a scheduled basis and preserve effective versions.
- Automatically remind owners before rights policies, credentials, contracts, or governance approvals expire.
- Pause or revoke sources that fail verification, rights, historical-quality, or access-compliance requirements.

## 17. Decisions deliberately deferred

The following are implementation-plan decisions rather than source-model decisions:

- connector language, framework, queue, and infrastructure products;
- exact polling intervals after observed rate limits and source behavior;
- which free supplementary discovery sources, if any, pass V1 activation;
- which additional US/global official institutions enter the first expansion batch; and
- future paid-provider evaluation and activation order after V1.

These deferrals do not leave the canonical model ambiguous: all candidates must satisfy the same source, governance, rights, time, entity, duplicate, audit, and failure contracts.
