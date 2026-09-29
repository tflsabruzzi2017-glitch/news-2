# BEA Stage A Production-Shape Review

**Decision:** BEA STAGE A OFFLINE SEMANTIC ACCEPTANCE — READY FOR REVIEW

This review covers only parser-visible official BEA content supplied in the
external fixture package. The XML is an authentic raw/manual capture and the
eight pages are authentic browser-saved HTML captures. They are not
connector-observed transport evidence. Stage A is offline semantic acceptance;
it is not FIRST-DEPLOYMENT READY.

## Fixture intake

The package ZIP matched SHA-256
`14774f27c37635a06609f9a4aa75ecd217bcf326e2c7e96d94da693b3ce16368`.
All nine raw fixtures match the byte size and SHA-256 recorded in
`test/fixtures/bea/manifest.json`. Extraction was mechanical; no fixture bytes
were normalized, reformatted, decoded, or repaired. The intentionally incorrect
`Personal Income and Outlays.html` is absent.

The package establishes parser-visible official structure, not HTTP status,
redirects, content types, validators, conditional responses, or access behavior
from a deployment runtime.

## Observed RSS shape

- RSS 2.0, without an XML namespace, with 48 `item` elements.
- Channel `pubDate`, `lastBuildDate`, `language`, and `ttl` are present.
- Items expose BEA fields including `name`, `dbId`, `vintage`, nested `data`,
  `NextReleaseDate`, `linkHistoric`, `linkArchive`, `pdf`, and `pubDate`.
- Optional fields may be empty. One item has an empty `name`; its title remains
  usable provider evidence.
- One official item uses a scheme-less `www.bea.gov/...` link and GUID. The
  parser accepts only that bounded official form and normalizes it to HTTPS.
- GUID is retained as discovery evidence, not promoted to artifact identity.
- One supplied snapshot proves deterministic repeat parsing but does not prove
  cross-snapshot GUID stability or feed evolution.
- Item-level malformed evidence is separated from malformed feed structure.

## Release-page and schedule shape

The six approved families expose durable `/news/YYYY/...` canonical links,
release headings, release-number text, release-header datetimes, and official
HTML/PDF representation references. BEA numbers use hyphen, en dash, and em
dash typography and normalize to `YY-NN`. Joint trade pages also expose `CB`
numbers.

The full schedule uses `scheduled-releases-type-press` and
`scheduled-releases-type-data` rows, rendered as News and Data. Schedule date
and time remain scheduling evidence only; they never become publication time
or artifact identity.

The supplied pages do not expose a separately identifiable page-level
`Published` field. Precedence-three extraction is therefore unclaimed and
fail-closed. This does not block the authenticated release-header and RSS
publication paths.

## Frozen BEA semantics demonstrated

- GDP Advance, Second, and Third Estimates are distinct artifacts.
- A combined GDP and Corporate Profits release remains one artifact. Other
  explicitly combined components remain provider metadata, not extra items.
- PIO July 2026 resolves as `BEA 26-39` with the explicit August 26 release
  header.
- Monthly trade (`BEA 26-26`, `CB 26-87`) and its Annual Revision
  (`BEA 26-27`, `CB 26-88`) are distinct artifacts.
- For the joint trade family, BEA is the V1 ingestion owner and BEA plus Census
  are official publishers. Both official identifiers are provider evidence.
- The 2006 PIO page explicitly states the errata relationship and correction
  date. Similar headlines, periods, URLs, or timestamps alone do not establish
  correction lineage.

## Deferred facts

Connector-observed HTTP status, redirects, actual response content type, ETag,
Last-Modified, conditional 304 behavior, runtime access policy, and a second
sequential RSS capture remain deferred to later separately approved work.

No BEA live access, transport, scheduler, orchestration, persistence, CLI,
migration 0004, or Census adapter is part of this decision.
