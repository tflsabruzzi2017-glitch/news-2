# BLS Stage C Production-Shape Review

## Decision

**STAGE C PASS — ELIGIBLE FOR SEPARATELY AUTHORIZED CONTROLLED LIVE SMOKE**

This is an offline deterministic decision. It is not a
FIRST-DEPLOYMENT READY decision and authorizes no network access. Stage A is
frozen at `f90877f173130e5909d439482b2e0efe71c098eb`; Stage B is frozen at
`81f36a27f0bc59dd180e793d329ea2211c2749c8`.

Stage C changed tests, traceability evidence, network guards, and this review
only. It changed no runtime behavior, canonical contract, migration, registry,
parser, identity, publication, revision, access, persistence, scheduler,
checkpoint, or replay implementation.

## Authentic fixture inventory and boundaries

The external intake manifest contains 21 byte-preserved official-source
captures and four derived parser candidates:

| Evidence family      |                                                                   Inventory | Consuming path                                   |
| -------------------- | --------------------------------------------------------------------------: | ------------------------------------------------ |
| Program feeds        |                                           7 Atom 1.0 feeds, 12 entries each | `parseBlsAtomSnapshot`                           |
| Release pages        | 4 View Source wrappers, 4 directly saved archives, 2 rotating current pages | `parseBlsReleasePage` and release reconciliation |
| Schedules            |                  monthly release page, Productivity schedule, 313-event ICS | the three BLS calendar parsers                   |
| Corrections          |                                                    one official errata page | `parseBlsErrataPage` and `resolveBlsRevision`    |
| Derived parser pages |                                                                           4 | release-page parser tests only                   |

Every manifest hash and byte count remains valid. All seven feed roots use the
Atom namespace `http://www.w3.org/2005/Atom`; none is treated as RSS 2.0.
Feed order and Atom `<id>` values are discovery evidence only. Stable archive
links can contribute identity evidence. Rotating `*.nr0.htm` pages have
`identityAuthority=false`. ICS UID and all schedule times are scheduling
evidence only and cannot become artifact identity or `published_at`.

The four Chrome View Source wrappers are not passed to the production parser.
The test-only derivation extracts each `td.line-content` text sequence, performs
one browser-equivalent entity-decoding pass, normalizes wrapper-only whitespace,
and joins lines with LF. Stage C recomputed all four files byte-for-byte and
matched their recorded SHA-256 values. Browser-saved HTML transformations are
content fixtures; they provide no evidence about status, headers, redirects,
or transport behavior.

HTML and PDF links are representation evidence. PDF links use
`reference_only`; no PDF body is retrieved. No fixture simplification was found
that is necessary for a parser result but contradicted by the preserved
original.

## Identity evidence matrix

| Route or conflict                                       | Deterministic result                    |
| ------------------------------------------------------- | --------------------------------------- |
| Validated USDL                                          | `bls:usdl:<normalized>`                 |
| No USDL, validated period-specific archive URL          | `bls:archive:<program>:<MMDDYYYY>`      |
| No USDL/archive, complete program + period + edition    | explicit composite key                  |
| Same program, different period                          | distinct keys                           |
| Productivity same quarter, preliminary/revised          | distinct keys with BLS lineage evidence |
| Different USDLs                                         | quarantine; never collapse              |
| Same identity with contradictory program/period         | quarantine                              |
| Archive/USDL identity disagreement                      | quarantine                              |
| Ambiguous or incomplete composite                       | quarantine                              |
| Changed title, Atom ID, retrieval time, or rotating URL | no identity change                      |
| Calendar UID                                            | never enters identity                   |

Authentic current/archive CPI and Employment Situation pages converge through
their stable official evidence. Atom discovery feeds the same downstream
release resolver but never supplies the receipt key directly. Receipt
uniqueness is `(source_id, release_external_key)`, the key is immutable, and
the database trigger plus atomic `min(existing, candidate)` update ensure that
`first_observed_at` can move earlier but never later, including inverted
worker commit order.

## Publication-time and bootstrap matrix

The verified precedence is:

1. explicit BLS release-header datetime;
2. verified Atom `<published>`;
3. explicit official page publication date retained at day precision.

Authentic fixtures cover 08:30 ET releases and the 10:00 ET JOLTS release.
Synthetic boundary cases verify explicit ET conversion across EST and EDT.
Atom offsets remain explicit. A higher-authority header wins over a differing
Atom time; irreconcilable evidence at the same precedence quarantines. Missing
Atom publication evidence is an item failure and does not borrow retrieval
time.

The publication resolver accepts none of retrieval time, HTTP Last-Modified,
calendar time, reference period, or data-effective time as input. Day-precision
evidence invents no time of day. Seven-day eligibility is calculated only from
resolved artifact publication evidence, including exact-boundary tests.

## Revision and correction matrix

The authentic errata page contains independently recognized examples of:

- a whole-news-release reissue;
- a PDF-only representation correction;
- a database-only correction; and
- other correction notices.

A same-release reissue may produce a new version only with explicit official
relationship evidence. Headline similarity, reference period, archive URL
similarity, and temporal proximity are insufficient. A PDF-only correction is
representation evidence and does not mutate the canonical artifact. A
database-only correction creates no news artifact. A routine prior-period data
revision inside a later news release does not rewrite the earlier artifact.
Productivity preliminary and revised editions for the same quarter are
separate BLS artifacts. There is no generic revision engine.

## Allowlist and governed exclusions

The configuration-driven V1 allowlist is exactly Employment Situation, CPI,
PPI, JOLTS, ECI, Productivity and Costs, and Import/Export Price Index. An
explicit neighboring or unknown official family produces
`NON_ALLOWLISTED_FAMILY` governed exclusion. A feed/program provenance
conflict, malformed item, or contradictory identity/time evidence is a
quarantine rather than an exclusion.

Historical governed outcomes use the append-only
`connector_poll_runs.response_counts` boundary with the BLS-only
`bls-poll-evidence-v1` envelope. They do not depend solely on the latest
checkpoint.

## Access and failure matrix

| Condition                       | Verified offline behavior                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| BLS budget                      | persisted one request/second, burst one, shared by source ID                              |
| Retry                           | every attempt reacquires the limiter; four attempts maximum; deterministic full jitter    |
| 429                             | valid Retry-After pauses the shared BLS budget; sibling scope waits behind it             |
| Required 403                    | opens BLS access control and immediately stops later required requests in the batch       |
| Optional representation 403/404 | isolated incident                                                                         |
| Required discovery 404          | source/configuration incident                                                             |
| Release-page 404                | only independently sufficient evidence may survive; Atom title/link alone is insufficient |
| Unsafe redirect or content type | terminal fail-closed outcome                                                              |
| Timeout/selected 5xx exhaustion | current job dead-letter; later scheduling remains eligible                                |
| Malformed snapshot              | snapshot quarantine, no checkpoint                                                        |
| Malformed item                  | durable item quarantine; valid siblings can complete                                      |
| Missing publication evidence    | item quarantine, never retrieval-time substitution                                        |

The multi-entry integration test reproduces Fixture Capture Attempt #1: after
the first release-page 403, the fake transport contains another queued success,
but it is never requested and no checkpoint is written.

## Conditional HTTP review

The orchestration test proves a first 200 stores ETag and Last-Modified on the
scope. The next production-path poll emits `If-None-Match` and
`If-Modified-Since`. A valid 304 completes the poll without invoking semantic
parsing or adding/changing SourceItems, versions, observations, provider
metadata, representations, or publication evidence. Missing transport
validators simply remain absent; transport Last-Modified is never semantic
publication evidence.

## Persistence and migration review

Migration `0003_bls_ingestion` is provider-specific and adds no statistical
framework:

| Table                         | Concrete requirement                                               |
| ----------------------------- | ------------------------------------------------------------------ |
| `bls_scope_health`            | per-scope cadence, validator, health, failure, and lease state     |
| `bls_discovery_receipts`      | immutable resolved identity and earliest system observation        |
| `bls_release_ledger`          | latest provider processing projection and canonical link           |
| `bls_release_metadata`        | version-specific BLS identity/publication/provenance evidence      |
| `bls_release_representations` | version-specific official HTML/PDF references and retrieval policy |

The migration's foreign keys, uniqueness, checks, two immutability/monotonicity
triggers, and three access indexes were inspected and asserted exactly. No
meeting, ticker, event-cluster, generic statistical release, or universal
provider metadata table was introduced.

Artifact persistence is one transaction across receipt, canonical item,
version, observation, entity evidence, BLS metadata, representations, and
ledger. Failure injection proves rollback at intermediate steps. Poll
completion separately commits poll-run evidence, latest checkpoint, health,
circuit close where applicable, and lease release atomically; evidence
overflow or injected completion failure leaves the checkpoint unchanged.

Fresh migration applies `0001 → 0002 → 0003`. Separate upgrade tests establish
an SEC-only `0001` database and a Fed `0001 + 0002` database from committed SQL,
then run the normal migration runner to `0003`. Repeated execution is
idempotent. Foreign-key checks return no rows and integrity checks return
`ok`.

Migration hashes:

- `0001_sec_edgar_ingestion.sql`:
  `d0fab0dd490e54d7c87dabb6f0296bc237e9bffeec9cefdba218930b4cb8c80f`
- `0002_federal_reserve_ingestion.sql`:
  `d4aea3e5e515b86ae007182292b06dc68aa0fb23b75c237c193efb1265998612`
- `0003_bls_ingestion.sql`:
  `6ff8c651564addb262817c7cf3a45cb16ea4dcdac7cb63e0c88b6ff97da89915`

The Stage C diff does not modify any migration.

## Ledger historical safety

`bls_release_ledger` is a latest-state projection, not historical truth. Stage C
persists an accepted artifact, a corrected version, a later quarantine, a dead
letter, and poll-level governed evidence; it then closes and reopens the
database. Although the ledger's latest outcome becomes `quarantined`, history
remains independently reconstructable from:

- `source_items`, `source_item_versions`, and `source_item_observations`;
- versioned BLS metadata and representations;
- the monotonic discovery receipt;
- append-only quarantine and dead-letter rows; and
- append-only poll-run audit evidence.

Restart preserved one item, two versions, two observations, two BLS metadata
rows, the quarantine, the dead letter, the poll evidence, and the earliest
observation.

## Scheduler, restart, replay, and idempotency

Leases prevent concurrent ownership and permit recovery after expiry. Startup
configuration preserves a valid future `next_due_at` instead of making every
scope immediately due. Ordinary, release-window, and calendar targets remain
approximately five minutes, 60 seconds, and six hours; they are not guarantees
and cannot bypass the shared source limiter.

A persisted 403 pause survives database restart. After expiry, access recovers
without self-blocking a valid multi-request poll. Independent limiter instances
using the same database/source key remain one serialized capacity pool.

Repeated snapshots create neither a duplicate item nor version. Current,
archive, and Atom discovery converge before receipt persistence. A crash after
artifact commit but before poll completion replays to one item/version and then
completes the checkpoint. Quarantine and dead-letter replay state transitions
are idempotent and a handler failure restores availability.

## Evidence-envelope measurements

Hard limits remain 256 audit decisions and 128 KiB serialized UTF-8. Exact and
over-limit tests prove no truncation, omission, or dynamic expansion; overflow
rolls back poll completion and leaves the checkpoint unchanged. A 300-decision
backfill can be explicitly divided into bounded 256/44 batches.

Measured with the authentic schedule fixtures and the production serializer:

| Scope              | Enumerated events | Audit decisions | Malformed | Serialized bytes |
| ------------------ | ----------------: | --------------: | --------: | ---------------: |
| `calendar:ics`     |               313 |             166 |         0 |           67,601 |
| `calendar:release` |                14 |               5 |         3 |            2,197 |
| `calendar:prod2`   |                10 |               0 |         0 |              148 |

The largest representative snapshot uses about 51.6% of the byte limit and
64.8% of the decision limit. An ordinary program feed has only 12 entries and
fits comfortably.

## Network and cross-connector regression boundary

All Vitest projects load the fail-closed network guard, which blocks global
`fetch`, Node HTTP/HTTPS, raw sockets, and TLS. Normal scripts and workflows do
not enable SEC, Fed, BLS, BEA, or Census live flags. BLS composition contains no
live transport or live flag, and importing it cannot perform network activity.

The complete SEC Step 4.1 and Federal Reserve Step 4.2 acceptance suites remain
part of the Stage C release gate. Static contract tests confirm BLS did not
change the canonical SourceItem contract, SEC identity/checkpoint/rate
semantics, Fed artifact/poll-evidence/scheduler semantics, or introduce BEA or
Census implementation.

Final deterministic results are 444 unit, 174 integration, 22 contract, and 52
acceptance tests: 84 files and 692 tests total. The BLS-specific slice contains
87 unit, 28 integration, 3 connector-contract, and 20 BLS acceptance tests.
SEC acceptance is 16/16 and Federal Reserve acceptance is 16/16. Overall V8
coverage is 85.49% statements, 77.02% branches, 91.69% functions, and 87.44%
lines; the BLS source package is 85.14%, 75.49%, 97.84%, and 87.12%
respectively. Formatting, ESLint, TypeScript, the full offline verification
script, migration checks, and `git diff --check` are green.

One tooling deviation occurred during Stage C: an initial `pnpm exec` command
encountered a local pnpm/Node wrapper mismatch, attempted a registry metadata
check, and failed before running tests. It installed nothing and changed no
lockfile or package state. All subsequent checks use already-installed local
binaries or frozen/offline package-manager operation. No BLS, SEC, Fed, BEA,
or Census endpoint was contacted.

## Unresolved production facts

Only separately authorized live evidence can establish:

- successful BLS access from the intended runtime/environment;
- actual production Content-Type;
- redirect behavior;
- ETag and Last-Modified behavior;
- real conditional 304 behavior; and
- actual Akamai/access-control behavior in the deployment environment.

These are live-gate questions, not facts inferred from user-supplied fixture
content.

## Architecture debt and blockers

There is no Stage C blocker to a separately authorized controlled live smoke.

One access-state nuance remains explicit for final deployment review. The
Step 4.3 design describes a single controlled half-open probe after the
30-minute BLS pause. The accepted frozen Stage B implementation persists the
pause but atomically transitions the circuit to `closed` when the pause expires;
it does not persist separate half-open probe ownership. The source-wide
database limiter still serializes all subsequent requests at one request per
second, and deterministic tests prove there is no parallel capacity shard.
Stage C did not alter the accepted Stage B behavior. The controlled live smoke
should observe recovery behavior, and the final FIRST-DEPLOYMENT review should
either accept this operational interpretation or authorize a focused change.

No BEA or Census work was performed. The pre-existing untracked
`.superpowers/` directory was not read, edited, staged, or committed.
