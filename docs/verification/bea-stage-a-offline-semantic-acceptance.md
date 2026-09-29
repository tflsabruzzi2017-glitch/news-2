# BEA Stage A Offline Semantic Acceptance

The Stage A gate covers A2 through A9 of the frozen U.S. Official Statistical
Releases design. Traceability is recorded in
`test/fixtures/bea/stage-a-acceptance-manifest.json` as BEA-A-01 through
BEA-A-16.

The implementation is deliberately limited to BEA-specific evidence contracts,
the exact allowlist, RSS/page/schedule parsing, classification, identity,
publication/correction semantics, and provider-separated canonical mapping
candidates. It performs no I/O other than test fixture reads and has no runtime
network, scheduling, orchestration, persistence, or migration capability.

Canonical identity precedence is release number, durable release page, then a
complete collision-free family/reference-period-set/edition composite.
Publication precedence is release-header datetime, verified RSS `pubDate`, then
a separately approved explicit page publication field. Retrieval, schedule,
HTTP Last-Modified, reference period, headline, ordering, ticker, importance,
and API observations are never identity or publication fallbacks.

The browser/raw fixture boundary is preserved. Stage A does not claim transport
compatibility or deployment readiness, and no live gate is authorized by this
acceptance result.
