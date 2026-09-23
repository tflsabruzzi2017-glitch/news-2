# BLS Stage D1 Controlled-Smoke Orchestration Correction

## Decision

The controlled live-smoke runner stops after the authorized CPI evidence path:

1. retrieve the CPI Atom feed;
2. retrieve exactly one stable CPI archive discovered from that live feed; and
3. when the feed supplies a usable ETag or Last-Modified value, make at most one conditional request to that same feed.

The runner then records:

```text
calendarIcs = not_run_not_required
```

and completes. It never requests the BLS ICS surface automatically.

This resolves the Stage D1 preflight conflict between the frozen D0.5 runner and the later Stage D1 instruction to avoid consuming a remaining request solely because budget exists. No live request occurred while making or verifying this correction.

## Scope boundary

This is a controlled-smoke orchestration correction only. It does not change:

- the normal BLS ICS source scope, parser, scheduler, checkpoint, or production polling behavior;
- CPI Atom or archive parsing, identity, publication, bootstrap, mapping, or persistence behavior;
- BLS HTTP classification, retry, 403, 429, redirect, limiter, or four-transmission smoke-budget behavior;
- CLI arguments, configuration fields, canonical contracts, database schema, migrations, or pipeline identity; or
- SEC or Federal Reserve behavior.

## Deterministic evidence

The controlled-smoke integration suite proves:

- no-validator success uses exactly two actual transmissions and zero ICS calls;
- validator success uses exactly three actual transmissions and zero ICS calls;
- both success paths record `calendarIcs = not_run_not_required`;
- the archive URL still comes exclusively from the live Atom response;
- the first-request 403 and smoke-only 429 terminal paths are unchanged;
- redirects and retries still count against the unchanged four-transmission global ceiling; and
- the fifth attempted transmission remains locally impossible.

Normal BLS calendar and client suites remain the regression authority for production ICS and ordinary retry/429 behavior.

## Operational status

This correction does not execute or authorize a Stage D1 live smoke and does not classify BLS as FIRST-DEPLOYMENT READY. A live retry requires separate authorization after the complete offline regression is green.
