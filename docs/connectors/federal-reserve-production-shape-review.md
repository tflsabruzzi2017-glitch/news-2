# Federal Reserve Artifact-Page Production-Shape Review

**Review date:** 2026-09-07

**Scope:** Federal Reserve Step 4.2 artifact-page metadata only

**Status:** Completed; narrow correction implemented and full deterministic regression green in the focused compatibility change containing this review. Another live smoke still requires separate approval.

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

| Assumption or rule                                                                                           | Classification                                                                  | Basis                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Current calendar visible hierarchy                                                                           | Directly observed in production                                                 | Official FOMC calendar response reviewed during the prior compatibility gate                                                       |
| Current monetary-policy RSS shape and validator path                                                         | Directly observed in production                                                 | Successful authorized RSS live smoke: HTTP 200, persisted validators, then 304                                                     |
| The six page families above omit `rel=canonical` and include matching `og:url`                               | Directly observed in production                                                 | Bounded official HTML review on 2026-09-07                                                                                         |
| The six reviewed requested URLs were stable, same-host, zero-redirect HTTPS responses with HTML content type | Directly observed in production                                                 | Response status, final URL, redirect count, and Content-Type inspected                                                             |
| RSS and FOMC calendar are official discovery surfaces                                                        | Officially documented                                                           | Board RSS catalog and FOMC calendar pages                                                                                          |
| A literal canonical tag is mandatory                                                                         | Rejected fixture-derived assumption                                             | Present in the original universal synthetic fixtures, absent from all reviewed production families and from the frozen design      |
| Canonical → final response → requested URL hierarchy                                                         | Conservative implementation policy                                              | Preserves explicit publisher metadata while requiring validated transport provenance and approved host/path containment            |
| `og:url` must agree when present but is not selected ahead of final-response provenance                      | Conservative implementation policy                                              | It is useful official-page corroboration, but it is social metadata rather than the frozen contract's required canonical mechanism |
| Press-release `article__time` is day-precision page publication evidence                                     | Conservative implementation policy grounded in observed Board heading structure | It is explicit artifact-header metadata; no time of day is invented                                                                |
| `Last Update` is update evidence only                                                                        | Frozen design plus conservative policy                                          | It never substitutes for release time or calendar released date                                                                    |
| Arbitrary body phrases beginning with “For release” are publication metadata                                 | Rejected fixture/content heuristic                                              | Only the press-release header structure and structurally distinct projection release paragraph are accepted                        |

No high-risk URL or publication decision remains supported solely by the original universal synthetic page. Redirect handling remains deterministically tested because no reviewed representative page redirected; that is an intentionally conservative policy/test boundary, not a claim about all future Board responses.

## Final URL-evidence hierarchy

1. A valid explicit `<link rel="canonical">`, when present and consistent with validated response evidence.
2. The validated final response URL after the existing approved redirect policy.
3. The validated requested official artifact URL only when final-response evidence is unavailable and no redirect evidence supersedes it.

Every selected URL must be HTTPS, use `www.federalreserve.gov`, have no credentials or fragment, remain in an approved artifact-page path family, and contain no raw or encoded traversal/redirect escape. A present `og:url` is independently validated and must agree with the selected trustworthy URL. An unsafe explicit URL is rejected. Conflicting trustworthy URL evidence produces `CONFLICTING_PAGE_URL_EVIDENCE`; it is never silently selected by observation order. Missing all trustworthy selected evidence produces `MISSING_TRUSTWORTHY_PAGE_URL`.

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

The correction changes only the Fed artifact-page metadata parser's URL/provenance input and production-shaped metadata extraction, plus the discovery adapter's propagation of requested and final URLs. It makes no schema, migration, canonical-contract, identity-algorithm, persistence, scheduler, checkpoint, HTTP policy, live transport, RSS parser, calendar parser, governance, or product-scope change.
