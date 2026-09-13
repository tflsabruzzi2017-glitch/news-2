# Federal Reserve Step 4.2 — Live-Smoke Incompatibility Record

**Date:** 2026-08-25

**Status:** Two distinct production-shape incompatibilities recorded and corrected deterministically; no further live retry authorized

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
