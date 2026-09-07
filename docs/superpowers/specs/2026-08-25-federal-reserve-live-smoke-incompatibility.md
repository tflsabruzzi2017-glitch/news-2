# Federal Reserve Step 4.2 — Live-Smoke Incompatibility Record

**Date:** 2026-08-25

**Status:** Deterministic calendar compatibility correction implemented; live retry not authorized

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
