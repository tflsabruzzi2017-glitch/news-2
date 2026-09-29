# BEA Stage A External Fixture Package

Status: **READY FOR BEA STAGE A OFFLINE INTAKE**

This package contains nine authentic BEA parser-visible fixtures supplied externally:

1. BEA broad RSS
2. GDP Advance Estimate
3. GDP Second Estimate + Corporate Profits
4. GDP Third Estimate
5. Personal Income and Outlays
6. Monthly U.S. International Trade in Goods and Services
7. Trade Annual Revision
8. Full BEA release schedule
9. Explicit historical correction example

## Evidence boundary

The HTML files are browser-saved official BEA pages and are preserved byte-for-byte.
They may be used to establish parser-visible production content and semantic evidence.

They do **not** establish connector-observed HTTP transport behavior, including HTTP status,
redirect behavior, ETag, Last-Modified, conditional 304 behavior, or deployment-runtime access.

The RSS XML is preserved byte-for-byte as supplied. Capture-time HTTP transport metadata was
not supplied and must not be invented.

## Important exclusion

The earlier file `Personal Income and Outlays.html` is intentionally excluded because it was
actually another saved GDP Third page. The correct Personal Income and Outlays July 2026 page
is included in `raw/`.

## Stage A boundaries

This package authorizes no live BEA access, no persistence, no scheduler/orchestration,
no migration 0004, and no Census implementation.

Codex should verify hashes and provenance first, then proceed with BEA Stage A offline semantic
implementation only if no genuine semantic gate remains unsupported.
