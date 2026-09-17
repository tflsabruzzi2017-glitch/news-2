# BLS Stage A production-shape capture evidence

## Status

**BLOCKED BY SOURCE ACCESS CONTROL**

BLS Stage A is paused at the production-evidence gate. No further BLS network access is authorized from the current environment. The preferred recovery path is externally supplied authentic files obtained directly from official BLS URLs through an ordinary authorized browser or network environment.

Candidate commit: `b8fc3ace83b24d8b3978c339dba156448ffc8bcb`

## Authorized capture attempt

| Field                  | Evidence                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------- |
| UTC capture window     | 2026-09-17 14:53:23–14:53:46 UTC                                                       |
| Purpose                | Bounded Stage A production-shape fixture capture only                                  |
| Identifying User-Agent | `US Market News <redacted monitored contact>`                                          |
| Request budget         | Sequential, maximum 1 request/second, burst 1; no parallel scopes or hostname sharding |
| Request count          | 8                                                                                      |
| HTTP outcomes          | 8 × HTTP 403                                                                           |
| Server                 | `AkamaiGHost`                                                                          |
| Content type           | `text/html` for every response                                                         |
| Redirects              | None                                                                                   |
| ETag                   | Not supplied                                                                           |
| Last-Modified          | Not supplied                                                                           |
| Retry-After            | Not supplied                                                                           |
| Result body            | BLS/Akamai Access Denied page; not retained                                            |
| Production ingestion   | None                                                                                   |
| Production persistence | None                                                                                   |

### Requested endpoints

1. `https://www.bls.gov/robots.txt`
2. `https://www.bls.gov/feed/empsit.rss`
3. `https://www.bls.gov/feed/cpi.rss`
4. `https://www.bls.gov/feed/ppi.rss`
5. `https://www.bls.gov/feed/jolts.rss`
6. `https://www.bls.gov/feed/eci.rss`
7. `https://www.bls.gov/feed/prod2.rss`
8. `https://www.bls.gov/feed/ximpim.rss`

No release-page, archive, calendar, correction, representation, PDF, conditional, or unrelated request was made.

## Procedural deviation

The authorized endpoints were submitted as one bounded sequential batch. The first required RSS endpoint, `empsit.rss`, returned HTTP 403, but the remaining six already-scheduled RSS requests continued sequentially because the batch did not treat an HTTP error status as a command failure. No request occurred after the bounded batch completed, and no workaround or alternate access path was attempted.

Any future separately authorized capture or live workflow must enforce:

```text
required endpoint 403
    -> cancel remaining pending requests in that capture/job
    -> open or record the applicable source-access incident
    -> perform no automatic workaround
```

This requirement records an operational capture safeguard. It does not authorize a production-runtime change during paused Stage A.

## Cleanup and frozen boundaries

- `BLS_LIVE_ENABLED=true` existed only in the isolated capture process and is no longer set.
- SEC EDGAR, Federal Reserve, BEA, and Census live flags remained disabled or unset.
- Temporary response bodies, headers, capture state, and full monitored-contact configuration were removed.
- Access Denied bodies were not retained or committed as parser fixtures.
- No `SourceItem`, version, observation, provider metadata, receipt, ledger, governed decision, checkpoint, health, or rate-state record was written.
- No connector, parser, canonical contract, migration, or runtime behavior changed.
- Migration `0003_bls_ingestion` was not created.
- SEC and Federal Reserve runtime behavior remains unchanged.

## Approved external evidence path

Only authentic files obtained directly from official BLS URLs through an ordinary authorized user/browser/network environment are acceptable as production-shape evidence. Third-party mirrors, search caches, reconstructed XML, proxy/bypass services, scraped copies, and AI-generated or synthetic files presented as authentic are prohibited.

Synthetic malformed fixtures may later support negative tests only when explicitly labeled synthetic.

### Preferred minimum fixture package

RSS snapshots:

- `empsit.rss`
- `cpi.rss`
- `ppi.rss`
- `jolts.rss`
- `eci.rss`
- `prod2.rss`
- `ximpim.rss`

Representative official HTML/source files:

- one current Employment Situation release;
- one stable Employment Situation archive release;
- one current CPI release;
- one stable CPI archive release;
- one representative PPI release;
- one JOLTS release;
- one ECI release;
- one Productivity and Costs preliminary release;
- the corresponding revised release for the same quarter;
- one U.S. Import and Export Price Indexes release;
- one representative BLS release schedule page;
- `bls.ics`, if directly downloadable from BLS;
- at least one official BLS correction/errata page tied to an allowlisted release where possible.

HTML pages containing official PDF links are sufficient for initial representation evidence. PDF bodies are not required unless later evidence proves parser-visible PDF metadata is necessary. Broad archives and raw statistical datasets remain out of scope.

### Required provenance for every supplied file

- agency: BLS;
- original official URL;
- retrieval UTC timestamp;
- retrieval method, such as ordinary browser/manual download;
- expected release or feed family;
- original filename, when available;
- content type, when known;
- SHA-256 of the supplied file;
- redirect observation, when known;
- whether the file is byte-original or manually saved/rendered;
- every transformation performed after retrieval.

Externally supplied official content can prove parser-visible production shape. It must not be described as connector-observed transport behavior and cannot prove connector HTTP status, ETag, Last-Modified, redirect, conditional-request, or Akamai behavior.

## Authenticity intake gate

Before supplied files may make Stage A parser tests GREEN:

1. Compute and record SHA-256.
2. Validate the recorded source against approved official BLS HTTPS hosts and paths.
3. Inspect content for the expected BLS structure and release/feed family.
4. Verify RSS/XML well-formedness where applicable.
5. Verify release pages expose expected official BLS structure.
6. Cross-check release identifiers, dates, titles, edition labels, and archive relationships against official documentation or other authentic supplied evidence where possible.
7. Preserve a provenance manifest next to every fixture.
8. Identify manually saved/rendered HTML and any difference from raw response source.
9. Reject ambiguous authenticity or provenance for high-risk identity, publication, correction, or grouping evidence.

## Unresolved production evidence

Until authentic fixtures arrive, Stage A cannot implement or accept production parser behavior for RSS shape, USDL authority, current/archive convergence, publication time, calendar semantics, Productivity edition separation, correction lineage, or representation convergence.

Even after external files are accepted, these connector-observed transport properties remain unresolved until a separately authorized network environment can verify them:

- live connector accessibility;
- HTTP status and content-type behavior;
- ETag and Last-Modified behavior;
- conditional requests and 304 behavior;
- redirect behavior;
- BLS/Akamai behavior from the intended runtime environment.

## Resume condition

BLS Stage A remains paused. It may resume offline only after the minimum authentic official fixture package and provenance records have been supplied and accepted through the authenticity intake gate. Stage B, migration `0003`, BEA, and Census remain unauthorized.
