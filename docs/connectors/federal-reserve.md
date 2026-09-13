# Federal Reserve Board / FOMC Connector — Step 4.2

Status: deterministic release candidate complete. Live access remains disabled by default and requires a separately approved, exact operator opt-in.

## Product and retrieval boundary

This connector ingests official news and independently published FOMC artifacts only. It does not analyze, summarize, translate, cluster, rank, score, predict, recommend, or provide investment advice. Retrieval is metadata-only: RSS/XML and the minimum official HTML needed for identity, publication evidence, representations, and meeting metadata. It never downloads PDF bodies, video, audio, transcripts, filing content, or external-host media.

Only `www.federalreserve.gov` is allowed. Stored material is limited to source metadata, factual navigation labels, provenance, official URLs, compact safe raw references, and operational evidence. Full page or feed bodies are not retained as publishable content. Rights are governed by the configured `rightsPolicySnapshotId` and Source Registry references.

## Official scopes

The configured official scopes are:

- `press_monetary`: `https://www.federalreserve.gov/feeds/press_monetary.xml`
- `press_bcreg`: `https://www.federalreserve.gov/feeds/press_bcreg.xml`
- `press_other`: `https://www.federalreserve.gov/feeds/press_other.xml`
- `speeches`: `https://www.federalreserve.gov/feeds/speeches.xml`
- `testimony`: `https://www.federalreserve.gov/feeds/testimony.xml`
- `fomc_calendar`: `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm`

The connector does not ingest the overlapping all-press-release feed, enforcement-action feeds, routine application orders, standalone time-series data, research publications, or the Beige Book in Step 4.2.

Each scope owns its lease, health, conditional validators, checkpoint, and target cadence. All scopes share the source-level request budget and connector-wide access circuit. The 60-second setting is a target, never a guaranteed per-scope cadence. Failure of optional `press_other` does not block the required scopes.

## Identity and representations

Every independently published official FOMC artifact is one canonical item. The normal identity is `meeting_key + artifact_type`, with an official discriminator only when Federal Reserve structure proves multiple same-type artifacts. Non-FOMC items prefer a proven stable publisher identifier and otherwise use a conservatively normalized official canonical URL.

RSS GUIDs, calendar links, and page delivery identifiers remain discovery evidence until identity resolution. RSS, calendar, and page discoveries converge to one resolved `artifact_external_key` before receipt persistence. HTML and PDF forms of one artifact are stored as official representations on that item; filename-extension guesses never define convergence. The calendar covers the configured current and immediately preceding years for bounded discovery only. Historical ingestion requires explicit future backfill mode.

Artifact-page URL evidence is resolved independently of identity. A valid literal canonical link is strongest when it agrees with response provenance; otherwise the parser uses the validated final response URL, then the validated requested official artifact URL only when final-response evidence is unavailable. A present `og:url` is validated as corroborating self-URL metadata and must agree, but is not promoted ahead of transport provenance. Unsafe, unapproved-path, external, missing, or conflicting evidence is quarantined. The selected URL then enters the existing identity/reconciliation rules; it is not a new identity algorithm. See the [production-shape review](./federal-reserve-production-shape-review.md).

The FOMC calendar parser follows the Board page's visible semantic hierarchy: `year heading → meeting month/date → explicit artifact label → official link`. It derives each meeting key from the heading year and validated start/end dates, including one-day, same-month, cross-month, starred SEP, and notation-vote forms. CSS classes, container nesting, DOM order, and synthetic `data-*` attributes are not identity evidence. Artifact types come from a narrow exact-label allowlist; an unknown linked label is retained as a malformed discovery with a safe diagnostic fingerprint and is never guessed from its URL or position. Duplicate links are removed, and explicit HTML/PDF links remain representations of one artifact. The parser never retrieves those links itself.

## Publication time and bootstrap

Artifact publication evidence has this exact precedence:

1. explicit artifact/page release datetime;
2. RSS `pubDate`;
3. explicit calendar released date, at day precision.

Retrieval time, meeting date, event date, and speech-delivery date are never substitutes. The seven-day bootstrap uses artifact publication evidence alone, so newly published minutes may qualify even when the meeting was weeks earlier. Stronger later official evidence versions the same item and preserves its earliest `first_seen_at`. Same-precedence irreconcilable evidence is quarantined. `effective_at` remains null in Step 4.2.

Calendar discovery contributes publication evidence only when the page explicitly says `Released <date>` for that artifact, at day precision. A meeting date, an artifact's position in the meeting block, and the calendar retrieval time do not become publication time. Artifacts without sufficient calendar evidence continue through the existing bounded official HTML metadata reconciliation path.

Page reconciliation recognizes explicit Board artifact-header evidence: press-release page date plus an explicit `For release at` clock, a press-release page date alone at day precision, and the structurally distinct projection page release phrase. A visible `Last Update` is update evidence only. Nested child-artifact release phrases on a meeting page, HTTP `Last-Modified`, meeting dates, body prose, and retrieval time never become artifact publication evidence.

## Other Announcements governance

`press_other` is default-deny. Only versioned Source Registry rules based on approved official release series, categories, exact titles, anchored title patterns, or source paths may include an item. There is no fuzzy, AI, embedding, sentiment, importance, or materiality decision. Unmatched items are durably recorded as `filtered_other_announcement` with the resolved identity, official URL, publication evidence, filter reason, ruleset version/fingerprint, configuration fingerprint, and safe raw reference. A changed ruleset may replay the retained item through the same production poll, governance, mapper, and persistence path.

## HTTP and failure behavior

Defaults are one request per second, burst one, 20-second timeout, four total attempts, one-second exponential-backoff base, 30-second cap, and full jitter. The shared limiter is reacquired before every attempt. ETag and Last-Modified validators are scoped and emitted as `If-None-Match` and `If-Modified-Since`; a valid 304 completes the poll without artifact writes.

Fed-specific meanings are:

- 429 pauses the shared Fed request budget; retry reacquires it.
- 403 opens the connector-wide Fed access circuit and is not artifact quarantine.
- feed/calendar 404 is a scope endpoint/configuration incident.
- linked artifact-page 404 is a reconciliation incident; sufficient RSS evidence remains eligible.
- exhausted transient attempts dead-letter the scope job but do not permanently disable future polling.

## CLI and replay

Run commands with `pnpm federal-reserve <command> --config <path>`:

- `validate-config`
- `poll-once`
- `poll-once --scope <scope-key>`
- `run`
- `replay-filtered <record-id>`
- `replay-quarantine <record-id>`
- `replay-dead-letter <job-id>`
- `health`

Targeted and untargeted polling use `federal_reserve_production_pipeline_v1`. A targeted scope must be enabled. Replay reacquires the affected scope and uses the same HTTP, parser, identity, publication, governance, mapper, persistence, and checkpoint path. Receipts retain the atomic earliest observation, and replay never invents publication evidence. Graceful shutdown releases leases. Health omits User-Agent contacts, credentials, and database paths.

Exit codes are: `0` success, `2` configuration/validation failure, `3` partial/filter/quarantine or blocked replay, `4` connector-wide access circuit, and `5` operational failure.

Operational events contain request, poll, parse, identity-convergence, processing-count, replay, checkpoint, health, circuit, retry, and rate-limit data only. They cannot contain scoring, market-impact interpretation, sentiment, predictions, recommendations, advice, or editorial ranking.

## Network safety

Normal composition is offline and fail-closed. `FEDERAL_RESERVE_OFFLINE_FIXTURE` selects a deterministic response manifest for tests. Live transport is selected only when `FEDERAL_RESERVE_LIVE_ENABLED` is exactly lowercase `true`; absent, empty, false-like, case-variant, and malformed values never enable it. Fixture and exact live activation together are rejected as ambiguous. Importing CLI/runtime modules performs no request, normal Vitest setup blocks network APIs, and no normal package or CI script enables the live flag. The live procedure is documented separately and always requires explicit approval.
