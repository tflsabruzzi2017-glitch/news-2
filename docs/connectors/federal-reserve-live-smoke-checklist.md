# Federal Reserve Connector Live-Smoke Checklist

Status: operator procedure only. Do not execute without separate approval for the specific live gate.

A live smoke requires separate approval after the complete Fed deterministic acceptance matrix and existing SEC FIRST-DEPLOYMENT READY regression remain green. The production composition includes a live transport behind the existing `HttpTransport` boundary, but it remains fail-closed: only exact lowercase `FEDERAL_RESERVE_LIVE_ENABLED=true` selects it. No normal CLI, test, or CI command sets that value.

## Before an approved live run

- Re-check current official Federal Reserve website/RSS access guidance and robots/terms constraints.
- Record the exact connector commit, operator, reviewer, UTC start time, approved scopes, and expected endpoints.
- Use a fresh isolated database created only from committed migrations.
- Configure a monitored application-identifying User-Agent; redact the contact from reports.
- Keep the default one request/second, burst one, 20-second timeout, and four-attempt cap unless a separately approved operational change says otherwise.
- Set exact lowercase `FEDERAL_RESERVE_LIVE_ENABLED=true` only for the isolated operator process. Empty, false-like, case-variant, and malformed values do not enable live transport.
- Keep `FEDERAL_RESERVE_OFFLINE_FIXTURE` unset in a live process; simultaneous fixture and live activation is rejected.
- Start with one narrow RSS scope. Add calendar reconciliation only for a distinct approved verification need.

## Approved-gate checks

- Run `validate-config` before any request.
- Run targeted `poll-once --scope <scope-key>` through `federal_reserve_production_pipeline_v1`.
- Verify identifying User-Agent, allowed host, shared limiter, HTTP result, validators, poll run, checkpoint, receipt, canonical item/version/observation, Fed metadata, representations, ledger, and health.
- Confirm no PDF/media body or external host was requested.
- For reconciled artifact pages, record requested and final URL evidence, any literal canonical or `og:url` metadata, the selected URL origin, publication origin/precision, and any URL-evidence inconsistency reason.
- Sample statement, implementation-note, minutes, press-conference, projection, and strategy families when present; verify that nested child-artifact release phrases and `Last Update` are not substituted for the artifact's release time.
- Repeat the same targeted poll and prove unchanged idempotency and conditional 304 behavior when validators are supplied.
- Inspect quarantine, filtered decisions, dead letters, circuit state, and operational events.

## Evidence and cleanup

Record timestamps, commit, scope/endpoint, redacted User-Agent, request count, HTTP outcomes, limiter settings, validator behavior, accepted/unchanged/versioned/filtered/quarantined counts, record counts, checkpoint, second-poll result, operator/reviewer, and PASS/FAIL.

Unset `FEDERAL_RESERVE_LIVE_ENABLED`, remove isolated credentials/configuration, and delete or archive the staging database according to the approved evidence-retention policy. A failed live run must stop for incompatibility review; it must not weaken source validation, publication semantics, identity, rights, or network guards.
