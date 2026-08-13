# SEC EDGAR Task 20 live-smoke evidence

## Result

**FAIL — implementation incompatibility recorded; operational readiness not granted**

The gate was stopped after the first targeted poll. The second poll was intentionally not run because the first poll created no canonical item or version and produced an unexpected filing-quarantine backlog.

## Operator record

| Field                | Evidence                                                                    |
| -------------------- | --------------------------------------------------------------------------- |
| UTC timestamp        | 2026-08-13T14:27:17.777Z to 2026-08-13T14:27:21.403Z                        |
| Connector commit     | `3b9061008bd2b393bac4ac9c4b94292b83044f2e`                                  |
| Operator             | Codex, under explicit project-owner authorization                           |
| Reviewer             | Project owner; approval pending                                             |
| Selected CIK         | Apple Inc. — `0000320193`                                                   |
| Endpoint             | `https://data.sec.gov/submissions/CIK0000320193.json`                       |
| Pipeline             | `sec_edgar_production_pipeline_v1`                                          |
| User-Agent           | `US Market News <t***@gmail.com>`                                           |
| HTTP outcome         | 200; submissions snapshot enumerated                                        |
| Live request count   | 1 targeted submissions request; no other endpoint requested                 |
| Limiter              | 2 requests/second, burst 1, shared persisted SEC budget                     |
| Retry/access outcome | No 403 circuit, no 429 pause, no dead letter                                |
| Validators           | Response supplied neither ETag nor Last-Modified; no validator persisted    |
| Poll run             | `completed`; run ID `poll-0000320193-msrm3xxt`                              |
| Checkpoint           | Durable for `sec_edgar/per_cik_submissions/0000320193` at the completed run |
| Bootstrap            | `complete`; boundary `2026-08-06T00:00:00.000Z`                             |
| Canonical items      | 0                                                                           |
| Versions             | 0                                                                           |
| Observations         | 0                                                                           |
| SEC metadata rows    | 0                                                                           |
| Discovery receipts   | 761                                                                         |
| Ledger rows          | 1,001: 318 filtered and 683 quarantined                                     |
| Quarantine           | 683, all `INVALID_IDENTITY_OR_URL`                                          |
| Dead letters         | 0                                                                           |
| Second poll          | Not run; idempotency acceptance not satisfied                               |

## Preflight and scope evidence

- Official SEC developer/API/Fair Access guidance was rechecked on 2026-08-13.
- The SEC documents the public per-company submissions endpoint, declared User-Agent requirement, and a maximum rate of ten requests/second. The connector used its conservative two-per-second setting.
- A new isolated temporary database path did not exist before migration.
- Committed migration `0001_sec_edgar_ingestion` applied successfully.
- `PRAGMA foreign_key_check` returned no rows and `PRAGMA integrity_check` returned `ok`.
- Offline `validate-config` succeeded before live access was enabled.
- Apple was the only configured and enabled CIK.
- `SEC_EDGAR_LIVE_ENABLED=true` existed only for the targeted operator subprocess.
- No filing body, exhibit, historical submission file, unrelated SEC endpoint, or second CIK was requested.

## Durable first-poll state

The poll and checkpoint were durable and health was `healthy`, with zero consecutive failures. Counts were:

```json
{
  "accepted": 0,
  "unchanged": 0,
  "versioned": 0,
  "filtered": 318,
  "quarantined": 683
}
```

The incompatible rows prove that an accession's submitting CIK can differ from the subject CIK of the per-company snapshot. This is legitimate SEC data, not malformed provenance. The implementation incompatibility and stop decision are recorded in `docs/superpowers/specs/2026-08-12-sec-edgar-connector-incompatibility.md`.

The project owner subsequently approved a narrow compatibility amendment. Its deterministic implementation preserves subject-based canonical identity, records the accession-prefix submitting CIK as SEC provenance, and safely supports relative primary-document paths. This document remains the immutable evidence of the first failed live attempt; no live retry has occurred and operational readiness remains pending separate approval.

## Cleanup

- Live opt-in disabled/unset after the single command.
- Isolated configuration containing the full monitored contact removed.
- Isolated SQLite database and WAL/SHM files removed after inspection.
- Only this redacted evidence and safe incompatibility record were retained.
