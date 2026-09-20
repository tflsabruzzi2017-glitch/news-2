# BLS Stage A External Fixture Package

Purpose: unblock offline BLS Stage A semantic implementation using authentic official BLS content manually downloaded in an ordinary browser and supplied by the user.

## Evidence boundary

These files prove parser-visible official content shape. They do **not** prove connector-observed transport behavior (HTTP status, Content-Type, redirects, validators, or 304 behavior) because the Codex environment was blocked by BLS/Akamai with HTTP 403.

## Included

- 7 BLS Atom feeds (`*.rss`)
- Employment Situation and CPI stable archive + rotating current pages
- PPI, JOLTS, ECI, Import/Export Price archive releases
- Productivity Q1 2026 preliminary and revised releases
- Productivity schedule
- September 2026 BLS release calendar
- BLS errata page
- official `bls.ics`

## Browser-save formats

Some early archive pages were saved from Chrome `view-source:` and therefore contain a browser wrapper. The originals are retained under `original/release/*-view-source-wrapper.html`.

Deterministically extracted parser candidates are under `derived/`. Treat those as derived fixtures, not byte-original HTTP responses.

Other HTML pages were saved by Chrome and may contain local resource-link rewrites such as `./*_files/...`. Parser tests should ignore those presentation-resource rewrites and rely on semantic release content.

## Required next step in repository

Codex should independently verify every SHA-256 in `manifest.json`, preserve provenance, import fixtures into the repository's fixture layout, run offline RED→GREEN Stage A work, and keep transport properties explicitly unresolved.

No Stage B migration or live access is authorized by this package.
