# BLS Stage D1 Controlled Live-Smoke Evidence — 2026-09-23

## Classification

**D1 BLOCKED — SOURCE ACCESS CONTROL**

The first and only authorized HTTP transmission returned HTTP 403. The frozen terminal rule stopped the smoke immediately. No retry, archive request, conditional request, or ICS request occurred.

## Environment

- Candidate commit: `f3e5668cdcf311ff7747fb7cbfaff89f011cba71`
- Pipeline: `bls_production_pipeline_v1`
- Execution mode: one process, one owner, sequential
- Request limiter: 1 request/second, burst 1
- Global smoke ceiling: 4 actual transmissions
- Exact live opt-in: process-scoped `BLS_LIVE_ENABLED=true`
- Identifying User-Agent evidence: `US Market News <redacted monitored contact>`
- SEC, Federal Reserve, BEA, and Census live flags: disabled
- Proxy variables: unset
- First limiter request: `2026-09-23T14:53:42.666Z`
- Last response received: `2026-09-23T14:53:45.397Z`
- Cleanup confirmed: `2026-09-23T14:54:18Z`

## Sanitized request evidence

Total actual HTTP transmissions: **1**.

| Attempt | Stage      | Requested/final URL                | Status | Redirect | Content-Type | ETag | Last-Modified | Retry-After |
| ------: | ---------- | ---------------------------------- | -----: | -------- | ------------ | ---- | ------------- | ----------- |
|       1 | `cpi_atom` | `https://www.bls.gov/feed/cpi.rss` |    403 | none     | `text/html`  | none | none          | none        |

Attempt 1 additional evidence:

- started: `2026-09-23T14:53:42.668Z`
- completed: `2026-09-23T14:53:45.397Z`
- limiter requested: `2026-09-23T14:53:42.666Z`
- limiter acquired: `2026-09-23T14:53:42.667Z`
- response URL and logical final URL remained the requested official URL
- response bytes: `385`
- response SHA-256: `sha256:12582204e05420f56cffb6de100f3aed4e0d979fe71b64426eb4a0f947053db3`
- safe response headers:
  - `Server: AkamaiGHost`
  - `Date: Wed, 23 Sep 2026 14:53:45 GMT`
  - `Expires: Wed, 23 Sep 2026 14:53:45 GMT`
- no response body, cookies, credentials, full contact, or unnecessary headers were retained

## Stage outcomes

- CPI Atom: `access_blocked`
- CPI parser: not invoked
- live-selected archive URL: none
- archive identity/publication: not evaluated
- feed/archive convergence: not evaluated
- conditional request: not run
- `calendarIcs`: `not_run` because the terminal 403 preceded the successful-path completion marker
- ICS transport calls: `0`
- idempotency: not evaluated because no artifact was admitted
- frozen semantic assumptions contradicted: none; semantic processing did not begin

## Persistence and cleanup

The controlled-smoke-owned database was created from committed migrations and removed by the runner after evidence extraction.

| Record family               | Baseline | Final |
| --------------------------- | -------: | ----: |
| SourceItems                 |        0 |     0 |
| SourceItemVersions          |        0 |     0 |
| SourceItemObservations      |        0 |     0 |
| BLS discovery receipts      |        0 |     0 |
| BLS release ledger          |        0 |     0 |
| BLS release metadata        |        0 |     0 |
| BLS release representations |        0 |     0 |
| BLS scope-health rows       |        0 |     2 |
| Connector checkpoints       |        0 |     0 |
| Connector poll runs         |        0 |     0 |
| Quarantine records          |        0 |     0 |
| Dead-letter jobs            |        0 |     0 |

- migrations: `0001_sec_edgar_ingestion`, `0002_federal_reserve_ingestion`, `0003_bls_ingestion`
- `PRAGMA foreign_key_check`: no rows
- `PRAGMA integrity_check`: `ok`
- held leases: `0`
- source circuit evidence: open at `2026-09-23T14:53:45.397Z`, pause-until `2026-09-23T15:23:45.397Z`
- shared rate pause: none
- configured normal database used: no
- controlled-smoke temporary database removed: yes
- full-contact configuration and owning temporary directory removed: yes
- daemon/scheduler left running: no; the one-shot process exited

## Prior access-control comparison

Fixture Capture Attempt #1 observed eight sequential HTTP 403 responses with `AkamaiGHost`. D1 observed one HTTP 403 response with `AkamaiGHost` and stopped as required. Both observations share the bounded server signature, but the evidence does not prove network-path continuity or difference.

## Deviations and remaining facts

- Code or migrations changed during D1: no
- Package-manager invocation: none
- Prohibited or additional network request: none
- URL, host, User-Agent, header, proxy, VPN, or route variation: none
- Actual request count matched the terminal-first-403 requirement: yes, exactly one
- Real Atom structure, archive behavior, validators, conditional behavior, parsing, convergence, and live idempotency remain unresolved because access was denied before those stages
- Persistent single-probe half-open ownership for a future multi-worker deployment remains an open readiness-review item; D1 did not change or exercise it

This evidence does not classify BLS as FIRST-DEPLOYMENT READY.
