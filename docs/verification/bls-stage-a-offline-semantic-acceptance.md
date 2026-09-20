# BLS Stage A offline semantic acceptance

**Status:** PASS — offline production-shape and semantic core only

**Base commit:** `f9bf2847a919ec2975ecdfefa375e62ce94445a5`

**Network access:** none during fixture intake or implementation

**Evidence class:** authentic official BLS content supplied externally; not connector-observed transport

## Fixture intake

The supplied archive SHA-256 was
`24704b569db1b44bf82af1afb0e5464e241d159a0d7e2f03de8704321ddf6ed7`.
All 25 manifest records matched both their declared byte size and SHA-256.
Every recorded source uses HTTPS on `www.bls.gov`. The seven supplied feeds are
well-formed Atom documents in the `http://www.w3.org/2005/Atom` namespace and
contain 12 entries each. The supplied ICS file is VCALENDAR 2.0, declares
`US-Eastern`, and contains 313 events.

The original browser-saved HTML, Chrome View Source wrappers, RSS XML, ICS,
and errata/calendar files remain byte-for-byte unchanged under
`test/fixtures/bls/original`. The four parser candidates under
`test/fixtures/bls/derived` were independently reproduced byte-for-byte by:

1. decoding each wrapper as UTF-8 with replacement;
2. parsing HTML entities;
3. selecting `td.line-content` nodes;
4. normalizing whitespace-only HTML text nodes to one space; and
5. joining the resulting line text with LF.

The machine-readable intake result is retained in
`test/fixtures/bls/intake-verification.json`; the supplier manifest and README
are retained unchanged.

## Production-shape findings

- Each approved program feed is Atom rather than RSS 2.0. Entries expose an
  Atom `id`, title, archive-page link, `published` timestamp with a numeric
  Eastern offset, and content. Atom IDs encode mutable-looking delivery time
  detail and remain non-authoritative discovery evidence.
- Feed links point to period-specific archive pages. A feed item from the
  wrong program is a provenance inconsistency, while one malformed entry does
  not invalidate valid siblings. Malformed feed structure is snapshot-level
  corruption.
- Visible USDL values occur in hyphenated and space-separated forms. The raw
  presentation is retained and the deterministic normalized form is
  `YY-NNNN`.
- Employment Situation and CPI rotating current pages converge with their
  stable archive pages only after official identity and release semantics
  agree. The current `*.nr0.htm` URL never becomes identity. The current page
  may contribute a PDF reference while the archive page remains authoritative
  durable HTML evidence.
- The release-header datetime is artifact publication evidence and outranks
  Atom `published`. Atom publication remains secondary evidence. Calendar,
  ICS, reference-period, retrieval, and HTTP metadata are not publication
  substitutes.
- The monthly release calendar, program schedule, and ICS are schedule
  expectations only. Calendar UID and scheduled time never become artifact
  identity or `published_at`.
- Productivity Q1 2026 preliminary and revised releases are separate artifact
  identities with a provider-specific lineage key.
- Explicit errata evidence distinguishes a whole-news-release reissue, a
  representation-only PDF correction, and a database-only correction. Only
  explicit official relationship evidence can place a reissue in the same
  artifact lineage.
- HTML/PDF representations of one release converge under one candidate
  SourceItem. PDF bodies are not fetched or stored.

## Implemented semantic boundary

Stage A implements BLS-specific internal contracts, exact allowlist
classification, Atom parsing, release-page parsing, identity resolution,
publication resolution, current/archive evidence convergence, calendar
expectation parsing, correction/revision classification, and a canonical
mapping candidate. Provider-specific program, reference-period, edition,
USDL, calendar, revision, and representation fields stay outside the
provider-neutral canonical core.

No repository, polling orchestration, HTTP client, live transport, migration
`0003`, BEA connector, or Census connector is included. SEC and Federal
Reserve runtime behavior is unchanged.

## Transport properties still unresolved

The external fixtures do not establish connector-observed:

- successful BLS HTTP access from the runtime;
- HTTP status or production Content-Type;
- redirect behavior;
- ETag behavior;
- Last-Modified behavior; or
- conditional 304 behavior.

These remain explicit Stage B/access-layer or future controlled-live evidence
requirements and must not be inferred from the fixture content.
