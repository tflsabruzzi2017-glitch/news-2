# Federal Reserve Step 4.2 — Live-Smoke Incompatibility Record

**Date:** 2026-08-25

**Status:** Live failure #4 accepted; the narrow Press Conference official path-family correction passed deterministic offline verification. No further live retry is authorized.

**Connector commit:** `b96e9bc08a0f015e1d1727a1d69f7a80447fecfb`

**Authorized scopes:** `press_monetary`, `fomc_calendar`

## Official-source preflight

The live-gate preflight re-checked the Board's current official sources:

- RSS catalog: `https://www.federalreserve.gov/feeds/feeds.htm`
- monetary-policy RSS: `https://www.federalreserve.gov/feeds/press_monetary.xml`
- FOMC meeting calendars and materials: `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm`
- website and security policies: `https://www.federalreserve.gov/website-linking-policies.htm`

The official RSS catalog continues to advertise the Monetary Policy feed for use by RSS readers and aggregators. The official FOMC calendar continues to expose meeting-grouped statements, implementation notes, press-conference links, projection materials, and minutes with HTML/PDF representations and released-date metadata. The website policy states that traffic is monitored for security and availability. The approved connector limiter of one request per second with burst one remains conservative; no request was made during this stopped gate.

## Observed incompatibility

The frozen release-candidate composition root cannot create an approved live transport:

1. `composeFederalReserve()` unconditionally calls `assertFederalReserveLiveAccessDisabled()` before database or transport construction.
2. The guard throws whenever `FEDERAL_RESERVE_LIVE_ENABLED` is present, including the separately authorized value `true`.
3. `createFederalReserveTransportFromEnvironment()` supports only `FEDERAL_RESERVE_OFFLINE_FIXTURE`.
4. When no fixture is configured, the transport rejects every attempted request with `Live Federal Reserve transport is not available`.

The operator checklist accurately anticipated this boundary: it says Stage 7 intentionally rejects the live flag and that a reviewed live transport must exist before an approved live run. Stage 9 froze the deterministic connector without adding that transport.

The approved live instructions simultaneously require:

- committed release-candidate code unchanged;
- `FEDERAL_RESERVE_LIVE_ENABLED=true` for the isolated operator process; and
- targeted polling through `federal_reserve_production_pipeline_v1`.

Those requirements cannot all be satisfied by commit `b96e9bc08a0f015e1d1727a1d69f7a80447fecfb`.

## Impact

- Live request count: **0**.
- No Federal Reserve or SEC endpoint was contacted by the connector.
- No live flag was enabled after the incompatibility was confirmed.
- No full-contact configuration or live-staging database was created.
- No canonical item, version, observation, Fed metadata, representation, checkpoint, quarantine, or dead-letter evidence was produced.
- The deterministic Stage 9 release-candidate result remains unchanged.
- The live-smoke result is **BLOCKED / NOT RUN**, not PASS.

Running with an offline fixture, bypassing the production composition root, removing the guard only in the operator shell, or invoking `fetch` outside the committed transport port would not be valid live acceptance evidence.

## Stop-and-record checkpoint

Work stopped before `validate-config`, live enablement, database creation, or any network request because the production path is structurally incapable of live access. No runtime, product, canonical, persistence, migration, identity, publication-time, governance, HTTP-policy, or scope behavior was changed.

## Narrow resolution requiring approval

A separately approved compatibility change is required before retrying the live gate. The smallest acceptable change should:

- add a Federal Reserve live `HttpTransport` implementation only in the existing production composition boundary;
- activate it only when `FEDERAL_RESERVE_LIVE_ENABLED` is exactly `true`;
- remain fail-closed for unset, malformed, CI, and ordinary test contexts;
- preserve `FEDERAL_RESERVE_OFFLINE_FIXTURE` for deterministic tests without allowing fixture/live ambiguity;
- retain the existing Federal Reserve client, allowed-host checks, redirects, content-type validation, limiter, retry policy, circuit semantics, parsers, identity, publication evidence, governance, persistence, and checkpoint behavior unchanged;
- add deterministic guard/transport tests and rerun the complete Fed and SEC release matrices before another separately approved live retry.

No universal HTTP client, shared official-source framework, schema migration, canonical-contract change, or new source scope is justified by this incompatibility.

## Approved deterministic correction

The project owner approved the narrow composition/transport correction. The implementation adds one Node `fetch`-backed Federal Reserve transport behind the existing `HttpTransport` interface and selects it only in the existing `federal_reserve_production_pipeline_v1` composition root.

Activation is exact and fail-closed:

- only `FEDERAL_RESERVE_LIVE_ENABLED=true` enables the live transport;
- absent, empty, `false`, `0`, `1`, `yes`, `TRUE`, and other unexpected values do not enable it;
- an offline fixture remains the deterministic transport when configured without exact live opt-in; and
- simultaneous fixture and exact live activation is rejected.

The transport maps the existing request method, headers, timeout signal, response status, response headers, bytes, and receipt time. It uses manual redirect mode so the existing Fed client retains redirect validation. It contains no parser, identity, publication-time, governance, retry, rate-limit, status-classification, circuit, persistence, scheduling, checkpoint, or replay logic.

Importing the module performs no request. Without exact opt-in, composition creates only fixture or rejecting offline behavior. Deterministic tests inject the underlying fetch function and timeout signal, so implementation regression uses no live network access.

This correction changes no connector semantics, canonical contract, migration, database schema, or approved source scope. A live retry remains prohibited until the complete deterministic Fed and SEC regression is green, the focused compatibility commit is approved, and the project owner separately re-authorizes the live gate.

---

# Live retry — FOMC calendar structure incompatibility

**Observed:** 2026-09-03

**Status:** Live gate stopped; deterministic amendment required before retry

**Connector commit:** `32a21ce6ce84c0fa3d35a99a1dd4ea3c627d5901`

## Live evidence

The authorized isolated retry used the existing `federal_reserve_production_pipeline_v1`, a monitored identifying User-Agent, a new database migrated through `0001_sec_edgar_ingestion` and `0002_federal_reserve_ingestion`, and the shared Federal Reserve limiter at one request per second with burst one. Only `press_monetary` and `fomc_calendar` were invoked.

The live transport made three official requests, corroborated by `connector_rate_state.version = 3`:

1. `press_monetary` returned HTTP 200. The RSS snapshot enumerated 15 items, all outside the unchanged seven-day artifact-publication bootstrap. It produced zero accepted, unchanged, versioned, filtered, or quarantined outcomes. The scope persisted an ETag and Last-Modified validator and completed durably.
2. The identical `press_monetary` poll emitted the persisted validators and received HTTP 304. It completed as `completed_not_modified` with no artifact writes or duplicates.
3. `fomc_calendar` returned official HTML to the discovery parser, which classified the snapshot as `INVALID_CALENDAR_STRUCTURE`. The CLI returned `snapshot_quarantined` with exit code 3. No second calendar poll was made.

The database contained one available schema quarantine for `fomc_calendar`, zero dead letters, and no canonical items, versions, observations, Fed metadata, representations, receipts, or ledger rows. The RSS checkpoint advanced through the 304 poll. The calendar checkpoint did not advance. The connector circuit remained closed/allowed, both scopes reported healthy under the existing health model, and no lease remained held. Foreign-key checking returned no rows and `integrity_check` returned `ok`.

## Observed incompatibility

The Step 4.2 calendar parser recognizes a deterministic fixture-oriented contract rather than the current official Board page structure. It requires:

- a `<main id="fomc-meeting-calendars">` marker; and
- one `<article class="fomc-artifact">` per artifact, with `data-calendar-year`, `data-meeting-key`, `data-meeting-start`, `data-meeting-end`, `data-artifact-type`, representation, and related synthetic attributes.

The current official `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm` page presents year and meeting sections with ordinary Board markup and links for statements, implementation notes, press conferences, projection materials, and minutes. It does not supply the fixture-only marker and artifact data attributes. Consequently, the production parser rejects the official page before meeting or artifact enumeration.

This is a direct contradiction between representative deterministic fixtures and real Federal Reserve HTML semantics. It is not appropriate to weaken the structural guard, treat the calendar as empty, switch scopes, or infer meeting/artifact semantics ad hoc during the live gate.

## Impact and stop checkpoint

- Live RSS compatibility and conditional idempotency are proven.
- Live FOMC calendar structure, meeting keys, artifact classification, HTML/PDF convergence, publication evidence, metadata-only reconciliation, RSS/calendar convergence, and calendar idempotency are not proven.
- No PDF, video, audio, transcript, external media, or unrelated page was requested.
- No connector behavior, parser, fixture, identity rule, publication rule, persistence model, or migration was changed during the live gate.
- The live gate result is **FAIL** at this commit.

The gate stopped immediately after the first calendar snapshot quarantine. A deterministic, separately approved parser-design amendment is required before any calendar live retry.

## Approved calendar-parser correction

The project owner approved a parser-only compatibility amendment. The original implementation modeled the synthetic fixture contract directly: a special `<main>` marker, one artificial `<article>` per artifact, and precomputed `data-*` values for year, dates, meeting key, artifact type, release date, and representation roles. Those attributes are not part of the official Board page's publication semantics.

The corrected parser instead reads the official page's visible semantic hierarchy:

1. a heading whose text is exactly `<year> FOMC Meetings`;
2. an explicit meeting month or cross-month label and day/range;
3. an exact approved artifact label; and
4. official `www.federalreserve.gov` representation links associated with that label.

Meeting keys are derived deterministically from validated calendar dates. One-day, same-month, `Apr/May 30-1`, `Jan/Feb 31-1`, starred SEP, and notation-vote forms have committed coverage. The SEP asterisk is not identity evidence. Artifact classification uses an exact allowlist for Statement, Implementation Note, Press Conference, Projection Materials/Summary of Economic Projections, Minutes, and the approved longer-run strategy statement. Unknown official linked labels become `UNKNOWN_ARTIFACT_LABEL` malformed-item evidence with a safe fingerprint; type is never inferred from filenames, URLs, order, or neighboring artifacts.

Explicit HTML and PDF links are deduplicated and retained as representations of one labeled artifact, with HTML preferred as the primary metadata representation when present. PDF bodies, media, transcripts, and external hosts remain outside retrieval. The calendar supplies publication evidence only from explicit `Released <date>` text at day precision. Meeting dates, retrieval time, and DOM position never become publication evidence; the existing bounded page-metadata reconciliation path remains responsible for stronger evidence.

Official-shaped fixtures now cover January and March 2026, a starred SEP meeting, a future meeting with no artifacts, July RSS/calendar overlap, current/previous-year bounds, a 2025 cross-month block, a one-day notation vote, a year boundary, duplicate representations, explicit minutes release dates, unknown labels, missing year structure, and malformed meeting dates. RSS/calendar convergence continues through the unchanged identity resolver.

No canonical contract, database table, migration, resolved identity rule, publication precedence, bootstrap rule, mapper, persistence transaction, scheduler, checkpoint, HTTP policy, production composition, live transport, RSS parser, or Other Announcements rule changed. The deterministic correction therefore requires no canonical/schema/runtime architecture redesign. Another live request remains prohibited until this focused commit and its complete offline Fed/SEC regression evidence are approved separately.

---

# Live calendar retry — artifact-page canonical metadata incompatibility

**Observed:** 2026-09-07T12:28:48.998Z through 2026-09-07T12:29:50.229Z

**Status:** Live gate stopped after first calendar poll; no second poll authorized by the stop conditions

**Connector commit:** `c78ff9a23ee57d9817f8321b68edff16af85dd1c`

## Isolated run evidence

The separately authorized retry used `federal_reserve_production_pipeline_v1`, a new database migrated through committed migrations `0001_sec_edgar_ingestion` and `0002_federal_reserve_ingestion`, the monitored identifying User-Agent, exact process-local `FEDERAL_RESERVE_LIVE_ENABLED=true`, disabled SEC live access, and the approved source limiter of one request per second with burst one. Only `poll-once --scope fomc_calendar` was invoked.

The official calendar request returned HTTP 200 with `Last-Modified: Wed, 19 Aug 2026 18:00:38 GMT` and no ETag. The corrected semantic calendar parser established an enumerable snapshot rather than returning `INVALID_CALENDAR_STRUCTURE`. Its bounded current/previous-year discovery produced 60 in-scope artifact groups and counted 148 artifacts outside the configured discovery years.

Because the calendar itself supplied no sufficient publication evidence for those 60 artifacts, the existing bounded reconciliation path requested the official HTML metadata representation for each group. The shared rate-state version advanced to 61 over approximately 61 seconds, evidencing one calendar request plus 60 limiter-governed reconciliation attempts. Every reconciliation response reached the artifact-page metadata parser, but every item produced `MISSING_CANONICAL_URL`. The poll therefore completed durably with counts `accepted=0`, `unchanged=0`, `versioned=0`, `filtered=0`, and `quarantined=60`, returning CLI exit code 3. All 60 quarantine records have distinct safe diagnostic references and replay state `available`.

The completed checkpoint retained the calendar response fingerprint, `durableOutcomeCount=60`, `outOfBoundsCount=148`, and the 60 quarantined outcomes. `fomc_calendar` remained healthy, the connector circuit remained allowed with no circuit row, no lease remained held, and no dead-letter job was created. Canonical items, versions, observations, Fed metadata, representations, discovery receipts, and ledger records all remained at zero. Database foreign-key checking returned no rows and `integrity_check` returned `ok`.

## New incompatibility and stop decision

The production artifact-page parser requires an explicit `<link rel="canonical" href="…">` element before it will accept otherwise official page metadata. All 60 official HTML reconciliation responses lacked that exact evidence as recognized by the frozen parser and were quarantined as `MISSING_CANONICAL_URL`. The isolated run did not retain full page bodies, so this record does not infer whether the Board publishes canonical identity through another explicit page element or whether another official response form was returned. Determining that requires a separate bounded evidence/design review; the live gate cannot assume the requested artifact URL is canonical, loosen validation, or fabricate page identity.

This is distinct from the corrected FOMC calendar structure. The top-level page now enumerates rather than entering snapshot quarantine, but no artifact can complete publication-evidence reconciliation under the current page-metadata contract. Consequently, artifact-type counts, representative persisted identities, HTML/PDF persistence convergence, publication provenance, RSS/calendar persisted identity convergence, and second-poll idempotency cannot be accepted from this run.

Work stopped immediately after inspecting the first poll's durable outcomes. No second calendar poll, RSS request, code change, schema change, parser relaxation, database patch, or unrelated scope request was performed. The live result at this commit is **FAIL**. A separately approved compatibility investigation/correction is required before another live retry.

## Artifact-page metadata compatibility-gate finding

The approved intermediate gate traced `MISSING_CANONICAL_URL` to `parser-page-metadata.ts`. The parser accepted only the first `<link>` whose `rel` token included `canonical`; absence was immediately malformed. The accepted value was then reused as artifact-page discovery evidence, the primary HTML representation, canonical-URL-fallback identity evidence, and the evidence URL for page publication/update metadata. The frozen design requires a conservative validated official URL but never mandates that exact HTML element. FED-AC-03, FED-AC-04, and FED-AC-06 had passed against a universal synthetic page fixture containing that tag, so they did not expose the stricter implementation assumption.

A bounded read-only review of six real official page families—statement, implementation note, minutes, press-conference meeting page, projection materials, and longer-run strategy—found the same production pattern: HTTP 200 `text/html`, stable requested/final HTTPS URLs on `www.federalreserve.gov`, no redirects, one matching `og:url`, and no literal canonical link. Statement and strategy pages expose an article date and explicit `For release at` clock. The implementation page exposes an article date without a clock. The projection accessible page exposes a standalone release date/time/zone phrase. Minutes and the press-conference meeting page do not expose trustworthy artifact-level release metadata in the same form; the meeting page's `Released` phrases describe linked child artifacts. Every family exposes `Last Update`, which remains update evidence only.

This confirms that live failure #2 was an overly strict artifact-page canonical-tag assumption, distinct from live failure #1's fixture-only calendar DOM assumption. The detailed evidence matrix and observed/documented/policy/fixture classification are in `docs/connectors/federal-reserve-production-shape-review.md`.

## Approved narrow artifact-page correction

The page parser now receives both the requested artifact URL and the Fed client's validated final response URL. Its selected URL hierarchy is:

1. valid explicit canonical link when present and consistent;
2. validated final response URL;
3. validated requested official URL only when final-response evidence is absent.

All candidates remain subject to HTTPS, approved host/path, credential, fragment, raw/encoded traversal, and existing redirect-boundary rules. Official-page `og:url` is validated as corroborating evidence and must agree but does not outrank final-response provenance. Unsafe candidates are rejected, conflicting trustworthy evidence becomes `CONFLICTING_PAGE_URL_EVIDENCE`, and missing all trustworthy evidence becomes `MISSING_TRUSTWORTHY_PAGE_URL`. A missing literal canonical link alone is no longer corruption.

Production-shaped deterministic fixtures cover all six reviewed page families, retained canonical-tag behavior, no-canonical behavior, explicit release instants, page-date precision, calendar-only release fallback, final/requested URL fallback, approved redirect evidence, safe normalization, external/unsafe URLs, missing evidence, and conflicting evidence. `Last Update` remains update-only; minutes and meeting-page child prose cannot become artifact publication time.

The selected URL still feeds the unchanged identity resolver. FOMC identity remains meeting key plus artifact type and optional official discriminator; RSS/calendar/page and HTML/PDF convergence rules are unchanged. There is no schema, migration, canonical contract, persistence, scheduler, checkpoint, HTTP retry/rate-limit/status, live transport, RSS, calendar, governance, or product-scope change.

No Federal Reserve or SEC connector live request was made during this correction stage. Another live smoke remains unauthorized until this focused compatibility commit and complete deterministic regression are separately approved.

---

# Final live calendar retry — unsafe production Open Graph URL evidence

**Observed:** 2026-09-13T14:51:18.034Z through 2026-09-13T14:52:22.668Z

**Status:** Live gate stopped after the first calendar poll; second poll not run

**Connector commit:** `d4a3ac5f1cb90204941367c17f32c8b27d5b3beb`

## Preflight and isolation

The separately authorized final retry used the unchanged `federal_reserve_production_pipeline_v1`, a monitored identifying User-Agent recorded only in redacted form as `US Market News <redacted monitored contact>`, exact process-local `FEDERAL_RESERVE_LIVE_ENABLED=true`, disabled SEC live access, and the approved Federal Reserve limiter of one request per second with burst one. The database path did not exist before the committed migrations `0001_sec_edgar_ingestion` and `0002_federal_reserve_ingestion` were applied. Initial database integrity was `ok`.

The tracked working tree was clean apart from the pre-existing untracked `.superpowers/` directory. No production database was involved. `validate-config` completed successfully before network access. Only `poll-once --scope fomc_calendar` was run; `press_monetary` and all other scopes were not contacted.

## First-poll evidence

The official calendar endpoint was `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm`. The top-level request returned HTTP 200 with `Last-Modified: Wed, 19 Aug 2026 18:00:38 GMT` and no ETag. The semantic calendar parser produced an enumerable snapshot with:

- 60 in-scope artifact groups;
- 148 artifacts outside the configured current/previous-year discovery bounds; and
- 47 in-scope artifacts outside the unchanged seven-day artifact-publication bootstrap.

The shared `connector_rate_state.version` advanced to 61 over approximately 61 seconds, evidencing one calendar request and 60 limiter-acquired artifact-page reconciliation attempts. The current operational schema records the top-level HTTP status but not a per-page status ledger. No page-level HTTP incident, retry exhaustion, circuit event, dead letter, or reconciliation-status reason was persisted; therefore this record does not invent a per-page HTTP status distribution.

The production poll completed durably with CLI exit code 3 and counts:

- accepted: 0;
- unchanged: 0;
- versioned: 0;
- filtered: 0; and
- quarantined: 13.

The checkpoint recorded response fingerprint `sha256:08925028d880f198ab5f5cd7e7602e2264c87b30909a50fffd31fe81fb42443d`, `durableOutcomeCount=60`, `outOfBoundsCount=148`, `outsideBootstrapCount=47`, and the 13 quarantine outcomes. The scope remained healthy with zero consecutive failures, the connector circuit remained allowed, no lease remained held, and no dead-letter job was created.

## Quarantine distribution

Twelve items were quarantined under the already-approved `MISSING_PUBLICATION_EVIDENCE` rule. Each was a `press_conference` artifact with a resolved meeting identity, covering these meeting keys:

- `2025-03-18_2025-03-19`
- `2025-05-06_2025-05-07`
- `2025-06-17_2025-06-18`
- `2025-07-29_2025-07-30`
- `2025-09-16_2025-09-17`
- `2025-10-28_2025-10-29`
- `2025-12-09_2025-12-10`
- `2026-01-27_2026-01-28`
- `2026-03-17_2026-03-18`
- `2026-04-28_2026-04-29`
- `2026-06-16_2026-06-17`
- `2026-07-28_2026-07-29`

These outcomes preserve the frozen publication policy: a press-conference meeting page without trustworthy artifact-level publication evidence cannot borrow a meeting date, nested child-artifact release time, HTTP Last-Modified value, retrieval time, or page Last Update value. The 12 resolved artifacts produced 12 discovery receipts and 12 ledger records with the latest processing outcome `quarantined`, but no publishable canonical item.

One additional item was quarantined as `UNSAFE_OPEN_GRAPH_URL`. It was detected before a stable artifact identity could be retained, so `attempted_identity` is null. Its quarantine record preserves only the safe calendar raw-reference fingerprint `raw:fed:fomc_calendar:1a9ad72d5bf47e701f4431cb6fd0d318029ff54c618bd479586ad11d660acce8`, the observation time, the connector-specific reason, and replay availability.

## New production incompatibility

At least one real official artifact page supplied Open Graph URL evidence that the approved strict page-metadata validator classified as unsafe. This is a genuinely new production incompatibility after the canonical-tag correction. The live gate cannot weaken the HTTPS/host/path/traversal rules, ignore corroborating evidence, or patch the database to conceal it.

The parser-level quarantine path does not retain the requested/final page URL or a redacted diagnostic representation of the rejected `og:url`. Consequently, the isolated database cannot safely identify the exact artifact family or explain which URL-safety rule rejected the value. Resolving that diagnostic and semantic question would require a separately approved bounded evidence review; another live request was not made during this gate.

The missing-publication outcomes are explained by the existing deterministic policy. The `UNSAFE_OPEN_GRAPH_URL` outcome is not. Because the first poll produced this unexplained production mismatch and persisted zero canonical artifacts, it does not satisfy the authorized success criteria.

## Persistence and unproven acceptance evidence

After the stopped first poll, durable counts were:

- SourceItems: 0;
- SourceItemVersions: 0;
- observations: 0;
- Fed artifact metadata rows: 0;
- Fed representation rows: 0;
- discovery receipts: 12;
- Fed artifact ledger rows: 12;
- quarantine records: 13; and
- dead-letter jobs: 0.

The run proves that the corrected top-level calendar parser enumerates production artifacts and that 12 press-conference identities use stable meeting-key and artifact-type evidence. It does not prove representative canonical URL selection, SourceItem identity, HTML/PDF representation convergence, publication-provenance persistence, RSS/calendar convergence, artifact counts by type beyond the 12 quarantined press-conference artifacts, or meeting counts by year. Those values are not retained for the 47 outside-bootstrap artifacts, and the live response body was intentionally not stored.

The second calendar poll was not run because the stop condition had been reached. Therefore live second-poll idempotency and conditional `If-Modified-Since`/304 behavior are not accepted by this attempt. No RSS request was made merely for comparison convenience.

Final database verification returned no rows from `PRAGMA foreign_key_check` and `ok` from `PRAGMA integrity_check`. The connector had no held lease, no circuit-breaker row, and no dead letter.

## Stop checkpoint and result

Work stopped without modifying runtime code, parser behavior, URL validation, identity, publication-time policy, persistence, migrations, rate limiting, source configuration, or any other connector behavior. No second poll, alternate scope, SEC request, unrelated page request, or database repair was attempted.

The final live-smoke result at this commit is **FAIL**. Federal Reserve Step 4.2 cannot receive final operational approval from this run. A separately approved incompatibility investigation is required before any further live Federal Reserve request or corrective implementation. BLS, BEA, Census, and other connectors remain out of scope.

## Approved offline resolution for live failure #3

The owner approved a narrow, offline-only compatibility correction. It resolves two independent findings and does not authorize another live request.

### Finding A — Press Conference container semantics

The 12 `MISSING_PUBLICATION_EVIDENCE` outcomes were systematic safeguards, not 12 variants of the Open Graph defect. Production showed that exact calendar-labeled `Press Conference` links can be meeting/event landing pages rather than independently released news artifacts. The parser remains correct to reject meeting date, event time, child Statement/Implementation Note/Minutes/Projection release times, transcript/video time, Last Update, HTTP Last-Modified, and retrieval time as substitutes for the container's `published_at`.

The approved clarification classifies an exact `Press Conference` label on a validated official `fomcpressconfYYYYMMDD.htm[l]` page, with no independent artifact-level release evidence and no discriminator, as `filtered_nonpublishable_container`. This is an intentional durable processing decision and creates no canonical or artifact identity records. It happens before bootstrap because a container is not an artifact; seven-day eligibility still uses publication evidence only.

A separately published official press-conference material remains distinct. Exact official structure such as `Press Conference Transcript` supplies discriminator `transcript`; approved publication evidence is still mandatory. The resulting artifact identity differs from the container discovery reference. The container never mutates into, is promoted into, or shares a SourceItem with the child material.

### Finding B — Open Graph trust and safe diagnostics

The single unsafe Open Graph outcome exposed excessive authority and insufficient retained diagnosis. `og:url` is now non-authoritative corroboration. When the validated requested and final official Fed URLs are safe and mutually consistent, malformed, external, traversal-bearing, or conflicting `og:url` values are excluded from identity and create an auditable warning rather than invalidating the artifact.

Warnings and URL-related quarantines retain only a bounded `fed-url-diagnostic-v1` reference: source/scope, safely known meeting/artifact context, deterministic safe reference, exact evidence-type and validator-reason enums, rejected-value SHA-256, bounded host classification/hash, and sanitized official requested/final URLs. Unsafe raw URLs, external URL strings, credentials, queries, fragments, and page payloads are not retained.

This reduced authority applies only to Open Graph metadata. Unsafe requested/final/canonical URL evidence, missing trustworthy official URL evidence, and conflicts between trustworthy canonical and final-response evidence remain hard failures.

### Historical decision persistence prerequisite

The review confirmed that `connector_checkpoints.cursor_payload` is mutable latest state and cannot serve as an append-only audit boundary. Without a schema migration, the existing `connector_poll_runs.response_counts` field now stores a deliberately bounded `fed-poll-run-evidence-v1` summary with `outcomeCounts` and only approved `auditDecisions`.

Each `filtered_nonpublishable_container` decision retains only rule version, scope, safely resolved meeting key, exact artifact label/type, sanitized official container reference, deterministic safe discovery digest, and reason. A poll permits at most 64 audit decisions and 32,768 UTF-8 serialized bytes. Either violation fails closed without truncation or checkpoint advancement.

Poll-run evidence, checkpoint cursor, endpoint health, and lease completion remain in the existing completion transaction. They all commit or all roll back. Later checkpoints cannot rewrite prior poll-run evidence; process restart preserves it; legacy `{}` rows remain readable and are not backfilled.

### Frozen boundaries

The correction does not change the canonical SourceItem contract, schema or migrations, artifact external-key algorithm, meeting-key algorithm, canonical identity resolver, RSS/calendar convergence, publication precedence, seven-day bootstrap semantics, transport, retry/rate limit, scheduler selection/cadence, live transport, or SEC behavior. No Federal Reserve or SEC live request is permitted during this deterministic gate.

## Live failure #4 — Press Conference official path-family mismatch

The separately authorized final readiness smoke used commit `491cdd90da09c2fa8a1ada1c4345f5e4c1828b82` and stopped correctly after its first `fomc_calendar` poll. The run enumerated 60 in-bound artifacts, retained 47 outside-bootstrap outcomes, filtered one Press Conference container, and quarantined 12 `press_conference` identities for `MISSING_PUBLICATION_EVIDENCE`. No second poll was made.

The live distribution exposed a narrow predicate mismatch. The implementation and historical-evidence validator accepted only:

```text
^/monetarypolicy/fomcpressconf\d{8}\.html?$
```

The correctly filtered January 2026 container used `fomcpressconf`. Other official 2025/2026 meeting pages use `fomcpresconf`, with one `s`, and were excluded from container classification even though their exact calendar label and absence of independent publication evidence were otherwise consistent with the approved container rule.

This is an implementation coverage defect. It does not justify manufacturing publication time, changing meeting or artifact identity, weakening bootstrap, treating a container as a child material, or altering the schema.

### Approved offline path-family correction

The predicate now recognizes exactly two official families:

```text
/monetarypolicy/fomcpressconfYYYYMMDD.htm[l]
/monetarypolicy/fomcpresconfYYYYMMDD.htm[l]
```

Both require a validated HTTPS `www.federalreserve.gov` URL and a valid calendar date. Wrong hosts, schemes, directories, arbitrary suffixes, malformed/missing dates, traversal, fragments, credentials, and loose FOMC-like names remain rejected. Query parameters cannot affect the pathname match and are not retained in the safe reference.

The path family is only corroborating container-classification evidence. Exact `Press Conference` calendar context, no discriminator, and no independent publication evidence remain mandatory. The path does not enter SourceItem identity, `artifact_external_key`, meeting key, publication evidence, or a child discriminator. `Press Conference Transcript` remains a separate possible artifact under its existing exact-label, discriminator, identity, and publication rules.

For future missing-publication quarantines, the existing `safe_diagnostic_reference` now carries a bounded `fed-publication-diagnostic-v1` envelope containing source/scope, safely known meeting key and artifact type, safe discovery digest, reason, and one of the enumerated path-family values `fomcpressconf`, `fomcpresconf`, or `unknown`. It stores no raw URL, query, fragment, credential, or page payload and requires no migration.

The `fed-poll-run-evidence-v1` format and transaction boundary remain unchanged. Deterministic coverage proves one, 13, and exactly 64 container decisions succeed within the approved bound; 65 fails closed without truncation or checkpoint advancement. No live Federal Reserve or SEC access is authorized for this correction.
