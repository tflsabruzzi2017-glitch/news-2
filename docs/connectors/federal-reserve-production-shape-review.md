# Federal Reserve Artifact-Page Production-Shape Review

**Review date:** 2026-09-07

**Scope:** Federal Reserve Step 4.2 artifact-page metadata only

**Status:** Extended through live failure #4; both known Press Conference official path families now have deterministic offline coverage. Another live smoke still requires separate approval.

This review followed the second FOMC calendar live-smoke stop. It used a bounded, read-only inspection of official `www.federalreserve.gov` HTML responses and response headers. It was not a connector poll, did not use the production ingestion pipeline, and did not download PDF, video, audio, transcript, or external-media bodies. Minimal committed fixtures retain only the metadata structures necessary for deterministic tests; full production page bodies are not stored.

## Frozen-contract finding

The frozen design requires a conservative, validated official Federal Reserve URL and explicit cross-discovery relationships. It does **not** require a literal HTML `<link rel="canonical">` element. The previous parser converted a fixture-only markup assumption into a hard `MISSING_CANONICAL_URL` failure, then reused that tag for page discovery evidence, the primary HTML representation, URL-fallback identity evidence, and publication/update provenance. That implementation was stricter than Sections 4.2, 4.3, and 5 of the frozen design and FED-AC-03, FED-AC-04, and FED-AC-06.

The URL remains evidence supplied to the existing resolver. This correction does not redefine `artifact_external_key`, SourceItem identity, meeting key, artifact discriminator, or RSS/calendar convergence.

## Production page-family matrix

| Official page family                 | Representative official URL                                                      | `rel=canonical` |            `og:url` | Title | Artifact release evidence                                                                        | Page date | Last Update | Redirect / type          |
| ------------------------------------ | -------------------------------------------------------------------------------- | --------------: | ------------------: | ----: | ------------------------------------------------------------------------------------------------ | --------: | ----------: | ------------------------ |
| FOMC statement                       | `https://www.federalreserve.gov/newsevents/pressreleases/monetary20260128a.htm`  |              No | Yes, exact self URL |   Yes | `For release at 2:00 p.m. EST`                                                                   |       Yes |         Yes | 0 redirects; `text/html` |
| Implementation Note                  | `https://www.federalreserve.gov/newsevents/pressreleases/monetary20260128a1.htm` |              No | Yes, exact self URL |   Yes | Heading says “issued”; no release clock                                                          |       Yes |         Yes | 0 redirects; `text/html` |
| Minutes                              | `https://www.federalreserve.gov/monetarypolicy/fomcminutes20260128.htm`          |              No | Yes, exact self URL |   Yes | No artifact-level release clock observed; calendar supplies explicit released date               |        No |         Yes | 0 redirects; `text/html` |
| Press-conference meeting page        | `https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260128.htm`        |              No | Yes, exact self URL |   Yes | Child statement/minutes rows have `Released …`; they are not the meeting page's publication time |        No |         Yes | 0 redirects; `text/html` |
| Projection Materials accessible page | `https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20260318.htm`         |              No | Yes, exact self URL |   Yes | `For release at 2:00 p.m., EDT, March 18, 2026`                                                  |        No |         Yes | 0 redirects; `text/html` |
| Longer-Run Strategy release          | `https://www.federalreserve.gov/newsevents/pressreleases/monetary20260128b.htm`  |              No | Yes, exact self URL |   Yes | `For release at 2:00 p.m. EST`                                                                   |       Yes |         Yes | 0 redirects; `text/html` |

All six responses remained on the requested HTTPS `www.federalreserve.gov` URL. `og:url` was directly observed in each official response and matched the requested/final URL. No reviewed page supplied a literal canonical link. HTTP `Last-Modified` was also present, but it is response-resource metadata and is not promoted to artifact publication evidence by the page parser.

## Evidence classification

| Assumption or rule                                                                                           | Classification                                                                  | Basis                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Current calendar visible hierarchy                                                                           | Directly observed in production                                                 | Official FOMC calendar response reviewed during the prior compatibility gate                                                  |
| Current monetary-policy RSS shape and validator path                                                         | Directly observed in production                                                 | Successful authorized RSS live smoke: HTTP 200, persisted validators, then 304                                                |
| The six page families above omit `rel=canonical` and include matching `og:url`                               | Directly observed in production                                                 | Bounded official HTML review on 2026-09-07                                                                                    |
| The six reviewed requested URLs were stable, same-host, zero-redirect HTTPS responses with HTML content type | Directly observed in production                                                 | Response status, final URL, redirect count, and Content-Type inspected                                                        |
| RSS and FOMC calendar are official discovery surfaces                                                        | Officially documented                                                           | Board RSS catalog and FOMC calendar pages                                                                                     |
| A literal canonical tag is mandatory                                                                         | Rejected fixture-derived assumption                                             | Present in the original universal synthetic fixtures, absent from all reviewed production families and from the frozen design |
| Canonical → final response → requested URL hierarchy                                                         | Conservative implementation policy                                              | Preserves explicit publisher metadata while requiring validated transport provenance and approved host/path containment       |
| `og:url` is non-authoritative corroboration and cannot invalidate consistent authoritative URL evidence      | Conservative implementation policy                                              | Malformed, unsafe, external, or conflicting social metadata is ignored for identity and retained only as a safe warning       |
| Press-release `article__time` is day-precision page publication evidence                                     | Conservative implementation policy grounded in observed Board heading structure | It is explicit artifact-header metadata; no time of day is invented                                                           |
| `Last Update` is update evidence only                                                                        | Frozen design plus conservative policy                                          | It never substitutes for release time or calendar released date                                                               |
| Arbitrary body phrases beginning with “For release” are publication metadata                                 | Rejected fixture/content heuristic                                              | Only the press-release header structure and structurally distinct projection release paragraph are accepted                   |

No high-risk URL or publication decision remains supported solely by the original universal synthetic page. Redirect handling remains deterministically tested because no reviewed representative page redirected; that is an intentionally conservative policy/test boundary, not a claim about all future Board responses.

## Final URL-evidence hierarchy

1. A valid explicit `<link rel="canonical">`, when present and consistent with validated response evidence.
2. The validated final response URL after the existing approved redirect policy.
3. The validated requested official artifact URL only when final-response evidence is unavailable and no redirect evidence supersedes it.

Every selected URL must be HTTPS, use `www.federalreserve.gov`, have no credentials or fragment, remain in an approved artifact-page path family, and contain no raw or encoded traversal/redirect escape. A present `og:url` is independently validated as non-authoritative corroboration. If requested and final official Fed URLs are safe and consistent, malformed, external, traversal-bearing, or conflicting Open Graph metadata is ignored for identity and emits a safe auditable warning instead of quarantining the artifact. The unsafe raw value is never retained. Unsafe requested, final-response, or canonical-link evidence remains a hard failure. Conflicting trustworthy canonical/final-response evidence produces `CONFLICTING_PAGE_URL_EVIDENCE`; it is never silently selected by observation order. Missing all trustworthy selected evidence produces `MISSING_TRUSTWORTHY_PAGE_URL`.

The final/requested URL comes from the already-approved Fed HTTP layer, which retains host and redirect enforcement. The page parser neither performs requests nor reclassifies HTTP status, retry, circuit, or rate-limit behavior.

## Publication and update evidence

The frozen artifact-level order remains:

1. explicit artifact/page release datetime or explicit artifact-header page date;
2. RSS `pubDate`;
3. explicit calendar `Released <date>` at day precision.

The parser accepts the previously supported explicit structured datetime metadata and the directly observed Board structures:

- press-release `article__time` plus `releaseTime`, preserving EST/EDT and converting the explicit instant to UTC;
- press-release `article__time` alone at day precision, with no invented time;
- the structurally distinct projection page's standalone `For release at <time>, <zone>, <date>` phrase.

Minutes and press-conference meeting pages do not inherit publication time from meeting dates, nested child-artifact release phrases, retrieval time, HTTP `Last-Modified`, or `Last Update`. Their calendar or RSS evidence remains independently eligible under the frozen precedence. `Last Update` is retained only as explicit update evidence, at the supplied precision.

## Regression boundary

The original correction changed only the Fed artifact-page metadata parser's URL/provenance input and production-shaped metadata extraction, plus the discovery adapter's propagation of requested and final URLs. The live-failure-#3 correction remains inside Fed parsing, discovery outcomes, existing Fed poll completion persistence, and safe diagnostics. It makes no schema, migration, canonical-contract, identity-algorithm, checkpoint-rule, HTTP policy, live transport, retry/rate-limit, or SEC behavior change.

## Live failure #3 — two distinct findings

The 2026-09-13 calendar live run produced 13 quarantines, but they were not one failure class.

### A. Press Conference container semantic mismatch

Twelve exact calendar labels named `Press Conference` resolved to validated official meeting/landing pages but had no independent artifact publication evidence. Refusing to manufacture `published_at` was the expected semantic protection: meeting date, event time, nested Statement/Implementation Note/Minutes/Projection release times, transcript/video timestamps, Last Update, HTTP Last-Modified, and retrieval time remain prohibited substitutes.

The calendar-labeled landing page is classified as a non-publishable event/container only when the exact label, one of the two explicitly approved official `fomcpressconfYYYYMMDD.htm[l]` or `fomcpresconfYYYYMMDD.htm[l]` paths, absent independent artifact-level publication evidence, and null discriminator all agree. Its result is `filtered_nonpublishable_container`; it creates no SourceItem, version, observation, Fed artifact metadata, representation, discovery receipt, or artifact-ledger identity. The decision occurs before seven-day artifact bootstrap because the discovered object is not an artifact. This does not make meeting date an eligibility input.

Separately published official press-conference material remains covered. An exact official label such as `Press Conference Transcript`, with its own approved publication evidence, receives discriminator `transcript` and its own stable artifact identity. The container can never be promoted or mutated into that child identity; filenames, URL substrings, DOM order, nearby media, and prose do not infer a child artifact. Retrieval remains metadata-only.

### B. Open Graph compatibility and diagnostic deficiency

One real page's Open Graph URL caused `UNSAFE_OPEN_GRAPH_URL`. That was a genuine compatibility and diagnostic deficiency: non-authoritative social metadata had excessive failure authority, and the quarantine record did not retain enough safe context to identify the evidence class or validator reason.

Open Graph URL evidence is corroborating only. With safe, consistent requested and final Fed transport provenance, an unusable `og:url` produces a bounded warning containing the evidence type, exact validator-reason enum, SHA-256 rejected-value digest, bounded host classification/hash, and sanitized official requested/final URLs. It cannot affect identity, and the raw value is not stored. In contrast, unsafe requested/final/canonical evidence, missing trustworthy URL evidence, and conflicts among trustworthy authoritative evidence remain quarantine outcomes. Their diagnostic references use the same safe envelope and contain no page payload, unsafe external URL, credential, query, or fragment.

## Historical filtered-decision durability

`connector_checkpoints.cursor_payload` remains the latest mutable resumable state. Historical filtered-container decisions use the append-only `connector_poll_runs.response_counts` boundary with this explicit envelope:

```json
{
  "schemaVersion": "fed-poll-run-evidence-v1",
  "outcomeCounts": {
    "accepted": 0,
    "unchanged": 0,
    "versioned": 0,
    "filtered": 1,
    "quarantined": 0
  },
  "auditDecisions": [
    {
      "kind": "filtered_nonpublishable_container",
      "ruleVersion": "fed-press-conference-container-v1",
      "scopeKey": "fomc_calendar",
      "meetingKey": "2026-09-08_2026-09-09",
      "artifactLabel": "Press Conference",
      "artifactType": "press_conference",
      "safeOfficialPageReference": "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260909.htm",
      "safeDiscoveryReference": "sha256:<digest>",
      "reason": "filtered_nonpublishable_container"
    }
  ]
}
```

The hard limit is 64 audit decisions and 32,768 serialized UTF-8 bytes per poll. Validation occurs before successful completion. Exceeding either limit fails closed, stores no partial history, and does not advance the checkpoint; evidence is never truncated. The poll-run envelope, latest checkpoint, endpoint health, and lease completion/release share the existing SQLite completion transaction. A later poll cannot overwrite an earlier poll's `response_counts`, and legacy historical `{}` values remain readable without migration or backfill.

## Live failure #4 — Press Conference official path-family mismatch

The final readiness smoke at `491cdd90da09c2fa8a1ada1c4345f5e4c1828b82` confirmed that publication-time protections and identity behavior remained intact, but the container predicate covered only one of two official Board path spellings:

- `/monetarypolicy/fomcpressconfYYYYMMDD.htm[l]`
- `/monetarypolicy/fomcpresconfYYYYMMDD.htm[l]`

The previous implementation used only `^/monetarypolicy/fomcpressconf\d{8}\.html?$`. January 2026 used that family and was filtered correctly. The remaining production Press Conference pages used the second, single-`s` `fomcpresconf` family and therefore continued to reach `MISSING_PUBLICATION_EVIDENCE`. This was an explicit path-family coverage defect, not a publication-time, canonical-identity, meeting-key, bootstrap, or schema defect.

The container predicate now uses an exact two-entry Fed-specific allowlist. It requires HTTPS `www.federalreserve.gov`, no credentials/non-default port/fragment, the `/monetarypolicy/` directory, one approved literal basename, a real eight-digit calendar date, and `.htm` or `.html`. It does not use a fuzzy `fomc.*conf` expression or accept arbitrary monetary-policy paths. A query cannot influence matching and is removed from the safe retained reference.

Path family remains classification evidence only. Exact calendar label `Press Conference`, null child discriminator, and absent independent publication evidence are still required. A matching URL under another label, a `Press Conference Transcript`, or a page with genuine artifact release evidence does not become a filtered container. Child artifacts keep their separate identity and publication requirements.

Missing-publication quarantines now retain a bounded `fed-publication-diagnostic-v1` safe reference with source/scope, meeting key, artifact type, safe discovery digest, reason, and `pagePathFamily` equal to `fomcpressconf`, `fomcpresconf`, or `unknown`. It retains no raw URL, query, fragment, credentials, or page body. Known containers remain represented by the existing bounded historical poll-run audit decision rather than quarantine diagnostics.

Production-shaped deterministic coverage includes January 2026 `fomcpressconf`, four 2026 `fomcpresconf` pages, and eight 2025 `fomcpresconf` pages in one 13-container poll. It also rejects wrong hosts/schemes/directories, suffixes, missing or invalid date tokens, fragments, credentials, and unrelated FOMC-looking names. Exactly 64 historical decisions remain valid; more than 64 still fails closed without truncation.
