# SEC EDGAR First-Deployment Checklist

**Status:** Completed. Step 4.1 received final operational approval at commit `b6d0755`.

Do not run this gate until the complete deterministic release-candidate suite is green.

## Prerequisites

- [ ] Confirm current SEC Fair Access and developer guidance.
- [ ] Configure a real application-identifying User-Agent and monitored operational contact.
- [ ] Use a dedicated temporary or staging SQLite database created from committed migrations.
- [ ] Select one or two approved real CIKs only.
- [ ] Keep the normal conservative limiter: two requests/second, burst one.
- [ ] Obtain operator/network authorization for the opt-in live request.
- [ ] Confirm no normal CI/test command enables the live-smoke guard.

## Opt-in run

- [ ] Set the documented live-access guard only in the isolated operator shell.
- [ ] Set `SEC_EDGAR_LIVE_ENABLED=true`; normal commands fail closed without this exact opt-in.
- [ ] Run `poll-once --cik <CIK>` through the production pipeline.
- [ ] Verify the configured User-Agent, endpoint, limiter, retry, validation, mapping, persistence, and checkpoint evidence.
- [ ] Confirm canonical and SEC-specific records contain the expected provenance.
- [ ] Confirm `subject_cik` remains issuer identity, `submitting_cik` matches the accession prefix when derivable, and a legitimate mismatch is not quarantined.
- [ ] Confirm the archive URL remains under the subject CIK's expected accession directory, including any safe SEC-relative primary-document path.
- [ ] Confirm no filing body, exhibit, historical submissions file, or unrelated endpoint was fetched.

## Expected evidence

- [ ] Command version and commit.
- [ ] Timestamp, chosen CIKs, endpoint, HTTP outcome, validator handling, and request count.
- [ ] Poll-run/checkpoint outcome and canonical/SEC record counts.
- [ ] Rate-limit and circuit-breaker health evidence.
- [ ] Operator name and pass/fail conclusion without exposing the contact address publicly.

## Cleanup and retention

- [ ] Retain only approved operational evidence and safe diagnostics.
- [ ] Remove the temporary database according to the project retention policy when review is complete.
- [ ] Unset the live-access guard immediately.
- [ ] Record any incompatibility before changing the approved connector design.

This checklist governed the successful Task 20 retry recorded in `docs/verification/sec-edgar-task-20-live-smoke.md`. Future live checks remain opt-in and never execute in normal CI or tests.
