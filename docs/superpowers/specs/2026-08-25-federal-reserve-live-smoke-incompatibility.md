# Federal Reserve Step 4.2 — Live-Smoke Incompatibility Record

**Date:** 2026-08-25

**Status:** Narrow deterministic correction implemented; live retry not authorized

**Connector commit:** `b96e9bc08a0f015e1d1727a1d69f7a80447fecfb`

**Authorized scopes:** `press_monetary`, `fomc_calendar`

## Official-source preflight

The live-gate preflight re-checked the Board's current official sources:

- RSS catalog: `https://www.federalreserve.gov/feeds/feeds.htm`
- monetary-policy RSS: `https://www.federalreserve.gov/feeds/press_monetary.xml`
- FOMC meeting calendars and materials: `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm`
- website and security policies: `https://www.federalreserve.gov/website-linking-policies.htm`

The official RSS catalog continues to advertise the Monetary Policy feed for use by RSS readers and aggregators. The official FOMC calendar continues to expose meeting-grouped statements, implementation notes, press-conference links, projection materials, and minutes with HTML/PDF representations and released-date metadata. The website policy states that traffic is monitored for security and availability. The approved connector limiter of one request per second with burst one remains conservative; no request was made during this stopped gate.

## Observed incompatibility

The frozen release-candidate composition root cannot create an approved live transport:

1. `composeFederalReserve()` unconditionally calls `assertFederalReserveLiveAccessDisabled()` before database or transport construction.
2. The guard throws whenever `FEDERAL_RESERVE_LIVE_ENABLED` is present, including the separately authorized value `true`.
3. `createFederalReserveTransportFromEnvironment()` supports only `FEDERAL_RESERVE_OFFLINE_FIXTURE`.
4. When no fixture is configured, the transport rejects every attempted request with `Live Federal Reserve transport is not available`.

The operator checklist accurately anticipated this boundary: it says Stage 7 intentionally rejects the live flag and that a reviewed live transport must exist before an approved live run. Stage 9 froze the deterministic connector without adding that transport.

The approved live instructions simultaneously require:

- committed release-candidate code unchanged;
- `FEDERAL_RESERVE_LIVE_ENABLED=true` for the isolated operator process; and
- targeted polling through `federal_reserve_production_pipeline_v1`.

Those requirements cannot all be satisfied by commit `b96e9bc08a0f015e1d1727a1d69f7a80447fecfb`.

## Impact

- Live request count: **0**.
- No Federal Reserve or SEC endpoint was contacted by the connector.
- No live flag was enabled after the incompatibility was confirmed.
- No full-contact configuration or live-staging database was created.
- No canonical item, version, observation, Fed metadata, representation, checkpoint, quarantine, or dead-letter evidence was produced.
- The deterministic Stage 9 release-candidate result remains unchanged.
- The live-smoke result is **BLOCKED / NOT RUN**, not PASS.

Running with an offline fixture, bypassing the production composition root, removing the guard only in the operator shell, or invoking `fetch` outside the committed transport port would not be valid live acceptance evidence.

## Stop-and-record checkpoint

Work stopped before `validate-config`, live enablement, database creation, or any network request because the production path is structurally incapable of live access. No runtime, product, canonical, persistence, migration, identity, publication-time, governance, HTTP-policy, or scope behavior was changed.

## Narrow resolution requiring approval

A separately approved compatibility change is required before retrying the live gate. The smallest acceptable change should:

- add a Federal Reserve live `HttpTransport` implementation only in the existing production composition boundary;
- activate it only when `FEDERAL_RESERVE_LIVE_ENABLED` is exactly `true`;
- remain fail-closed for unset, malformed, CI, and ordinary test contexts;
- preserve `FEDERAL_RESERVE_OFFLINE_FIXTURE` for deterministic tests without allowing fixture/live ambiguity;
- retain the existing Federal Reserve client, allowed-host checks, redirects, content-type validation, limiter, retry policy, circuit semantics, parsers, identity, publication evidence, governance, persistence, and checkpoint behavior unchanged;
- add deterministic guard/transport tests and rerun the complete Fed and SEC release matrices before another separately approved live retry.

No universal HTTP client, shared official-source framework, schema migration, canonical-contract change, or new source scope is justified by this incompatibility.

## Approved deterministic correction

The project owner approved the narrow composition/transport correction. The implementation adds one Node `fetch`-backed Federal Reserve transport behind the existing `HttpTransport` interface and selects it only in the existing `federal_reserve_production_pipeline_v1` composition root.

Activation is exact and fail-closed:

- only `FEDERAL_RESERVE_LIVE_ENABLED=true` enables the live transport;
- absent, empty, `false`, `0`, `1`, `yes`, `TRUE`, and other unexpected values do not enable it;
- an offline fixture remains the deterministic transport when configured without exact live opt-in; and
- simultaneous fixture and exact live activation is rejected.

The transport maps the existing request method, headers, timeout signal, response status, response headers, bytes, and receipt time. It uses manual redirect mode so the existing Fed client retains redirect validation. It contains no parser, identity, publication-time, governance, retry, rate-limit, status-classification, circuit, persistence, scheduling, checkpoint, or replay logic.

Importing the module performs no request. Without exact opt-in, composition creates only fixture or rejecting offline behavior. Deterministic tests inject the underlying fetch function and timeout signal, so implementation regression uses no live network access.

This correction changes no connector semantics, canonical contract, migration, database schema, or approved source scope. A live retry remains prohibited until the complete deterministic Fed and SEC regression is green, the focused compatibility commit is approved, and the project owner separately re-authorizes the live gate.
