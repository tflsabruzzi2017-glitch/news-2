# SEC EDGAR Task 20 live-smoke evidence

## Final result after approved compatibility retry

**PASS — Task 20 operational acceptance satisfied by connector commit `947f953`; final Step 4.1 approval recorded at operational acceptance commit `b6d0755`**

The project owner approved the deterministic subject/submitting-CIK and safe-relative-path amendment, then authorized an Apple-only live retry. Two targeted polls completed through `sec_edgar_production_pipeline_v1`. The first accepted a current Form 4 whose subject and submitting CIKs differ and whose primary document is a safe relative path. The second converged on the same canonical item and version as unchanged.

### Retry operator record

| Field | Evidence |
| --- | --- |
| UTC timestamp | 2026-08-25T11:18:30.972Z to 2026-08-25T11:19:19.821Z |
| Connector commit | `947f95362f40a3709a5026e57e96e70be99cef5e` |
| Operator | Codex, under explicit project-owner authorization |
| Reviewer | Project owner; final SEC Step 4.1 approval granted at `b6d0755` |
| Selected CIK | Apple Inc. — `0000320193` |
| Endpoint | `https://data.sec.gov/submissions/CIK0000320193.json` |
| Pipeline | `sec_edgar_production_pipeline_v1` |
| User-Agent | `US Market News <t***@gmail.com>` |
| Live request count | 2 targeted submissions requests; no other endpoint requested |
| HTTP outcomes | 200, then 200; no retry/access-policy failure |
| Limiter | 2 requests/second, burst 1, shared persisted SEC budget |
| Validators | Neither response supplied ETag or Last-Modified; absence accepted |
| First poll | completed: 1 accepted, 1,000 filtered, 0 quarantined, 0 versioned |
| Second poll | completed: 1 unchanged, 1,000 filtered, 0 quarantined, 0 versioned |
| Checkpoint | Advanced durably to second run `poll-0000320193-mt8koe08` |
| Bootstrap | complete; unchanged seven-day boundary `2026-08-18T00:00:00.000Z` |
| Durable records | 1 item, 1 version, 1 observation, 1 SEC metadata row, 3 entity-evidence rows |
| Ingestion state | 762 discovery receipts; 1,001 ledger rows; 0 quarantine; 0 dead letter |
| Health | healthy; zero consecutive failures; circuit allowed; no open breaker or pause |

### Live compatibility evidence

The accepted filing was accession `0001140361-26-033928`, Form 4. Its canonical provider identifiers retained accession plus Apple subject CIK `0000320193`; no canonical provider identifier remapped the company to the submitting CIK. SEC-specific issuer metadata retained both `subjectCik=0000320193` and `submittingCik=0001140361`, and the submitting value exactly matched the accession prefix.

The SEC-provided primary document was `xslF345X06/form4.xml`. The connector generated and persisted this contained official URL:

```text
https://www.sec.gov/Archives/edgar/data/320193/000114036126033928/xslF345X06/form4.xml
```

The URL matched the exact expected subject archive owner, accession directory, and safe relative path. No identity/path validation reason occurred. The quarantine-reason distribution was empty on both polls.

After the second poll, `PRAGMA foreign_key_check` returned no rows and `PRAGMA integrity_check` returned `ok`. The isolated live flag was scoped to the two poll subprocesses only. Offline validation, health inspection, and database inspection ran with live access unset. The full-contact configuration and isolated SQLite/WAL/SHM files were removed after recording redacted evidence.

## Initial attempt result

**FAIL — implementation incompatibility recorded; operational readiness not granted**

The gate was stopped after the first targeted poll. The second poll was intentionally not run because the first poll created no canonical item or version and produced an unexpected filing-quarantine backlog.

## Initial-attempt operator record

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

The project owner subsequently approved a narrow compatibility amendment. Its deterministic implementation preserves subject-based canonical identity, records the accession-prefix submitting CIK as SEC provenance, and safely supports relative primary-document paths. The section above preserves the immutable evidence of this first failed attempt; the later authorized retry and final PASS are recorded at the top of this document.

## Cleanup

- Live opt-in disabled/unset after the single command.
- Isolated configuration containing the full monitored contact removed.
- Isolated SQLite database and WAL/SHM files removed after inspection.
- Only this redacted evidence and safe incompatibility record were retained.
