# SEC EDGAR Connector — Step 4.1

**Status:** FIRST-DEPLOYMENT READY at operational acceptance commit `b6d0755`. Do not extend or alter approved behavior without a separately approved bug fix or future feature.

## Scope

This connector ingests filing metadata as news-source items. It does not download filing bodies or exhibits and performs no analysis, summarization, translation, clustering, sentiment, materiality scoring, prediction, recommendation, or investment advice.

## Official endpoints and documentation

Step 4.1 uses only the official SEC submissions JSON endpoint:

`https://data.sec.gov/submissions/CIK##########.json`

Canonical filing navigation URLs use the official SEC archive host:

`https://www.sec.gov/Archives/edgar/data/{subject-cik}/{accession-without-hyphens}/{safe-relative-primary-document}`

The top-level CIK in the submissions response is the subject/issuer CIK. The first ten accession digits identify the submitting/login CIK, which may be the subject or a third-party filing agent. The connector preserves both values as SEC provenance, keeps the subject CIK as company identity, and never rejects a valid mismatch. The archive owner segment uses the subject CIK; the full accession directory retains the submitting-CIK prefix.

Legitimate SEC-relative `primaryDocument` paths, including ownership-form paths such as `xslF345X06/form4.xml`, are permitted only when every segment is safe and the final URL remains on `www.sec.gov` under the exact expected accession directory. Leading or foreign URLs, `.`/`..` or empty segments, backslashes, query strings, fragments, encoded escape material, and normalization escapes are rejected with specific diagnostic reason codes.

Operators should review the SEC developer resources and Fair Access guidance before deployment. Historical filenames exposed by `filings.files` are retained as references for a future explicit backfill strategy; Step 4.1 does not fetch them.

## Configuration

The connector requires an approved source/governance reference, rights-policy snapshot, absolute SQLite path, application-identifying User-Agent with operational contact, and a configurable watchlist. The default target polling interval is 60 seconds for a small watchlist, but it is not a guaranteed per-CIK cadence.

The default form allowlist is `8-K`, `10-K`, `10-Q`, `6-K`, `20-F`, `S-1`, `S-3`, `DEF 14A`, `SC 13D`, `SC 13G`, `3`, `4`, and `5`. Matching is exact. Base forms do not imply amendments; for example, `8-K/A` is accepted only when explicitly configured.

## Incremental polling and timing

The primary strategy is `per_cik_submissions`. A persistent accession ledger prevents repeated snapshots from creating duplicate source items. New stable SEC metadata creates a version; unchanged rows do not create a version or filing observation.

Bootstrap defaults to seven calendar days and uses trustworthy SEC timing only: `acceptanceDateTime` first, then `filingDate` at day precision. `acceptanceDateTime` is an official publication proxy, not exact public-dissemination time. Retrieval time is never substituted for publication time. `reportDate` does not populate `effective_at`. Step 4.1 leaves `original_language`, `updated_at`, and `effective_at` null without explicit evidence.

`first_seen_at` comes from the earliest converged discovery receipt for `(source_id, CIK, accession_number)` and can move earlier but never later.

## Canonical and SEC-specific fields

Canonical data includes deterministic source-item identity based on SEC namespace, subject CIK, and accession; canonical SEC URL; publication provenance; first observation; retrieval time; rights-policy snapshot; factual navigation label; and fingerprints. SEC-specific version metadata retains subject CIK, submitting CIK, issuer name, accession, exact form, filing and acceptance dates, report date, primary document, document description, act, file and film numbers, filing items, size, XBRL flags, issuer evidence, delivery endpoint, discovery strategy, connector version, and safe row fingerprint.

Submitting CIK, ticker, and issuer metadata remain evidence and never replace the subject company identity or add independent identity components.

## Fair Access and HTTP behavior

Every request uses the configured identifying User-Agent. The shared persisted limiter defaults to two requests per second with burst capacity one, collectively across approved SEC hosts and all retries. The request timeout defaults to 20 seconds and retries are capped at four total attempts with exponential full jitter.

- `429`: honor valid `Retry-After`, persist a shared pause, then reacquire the limiter.
- applicable `503`: persist a valid `Retry-After` minimum pause.
- `403`: open the connector-wide access-policy circuit breaker.
- submissions `404`: pause the affected CIK for configuration/source review; it is not filing quarantine.
- valid `304`: complete the poll/checkpoint without filing versions or observations.
- invalid JSON/content type or non-enumerable structure: snapshot quarantine for replay.

ETag and Last-Modified validators are persisted and emitted as `If-None-Match` and `If-Modified-Since` on later requests.

## Transactions, checkpoints, and replay

Each filing is persisted in its own transaction with canonical item/version/observation, SEC metadata, ledger decision, entity evidence, and rights reference. Each filing quarantine is also atomic. Filtered rows and quarantines are durable row outcomes.

Only after every enumerable row has a durable outcome does the connector atomically complete the poll run and advance the strategy checkpoint. Structural snapshot corruption, an unresolved storage failure, or a dead-lettered snapshot does not advance the checkpoint. Reprocessing after a crash is idempotent.

Quarantine and dead-letter records use audited replay states. Replay retains original attempted identity, first-observation evidence, idempotency keys, and checkpoint references. Concurrent or repeated replay cannot duplicate a source item.

## Commands and exit codes

```text
pnpm sec-edgar validate-config --config <path>
pnpm sec-edgar poll-once --config <path>
pnpm sec-edgar poll-once --cik <CIK> --config <path>
pnpm sec-edgar run --config <path>
pnpm sec-edgar replay-quarantine <record-id> --config <path>
pnpm sec-edgar replay-dead-letter <job-id> --config <path>
pnpm sec-edgar health --config <path>
```

Targeted polling requires an enabled configured CIK and uses the identical production composition root as untargeted polling.

| Exit | Meaning                                    |
| ---: | ------------------------------------------ |
|    0 | success                                    |
|    2 | configuration or validation failure        |
|    3 | partial/quarantine outcome                 |
|    4 | connector circuit open/access-policy state |
|    5 | operational failure                        |

Health output deliberately excludes the full User-Agent contact and local database path. Structured telemetry is operational only: request outcomes, filing outcomes, poll counts, health, quarantine backlog, and dead-letter backlog. It contains no editorial or investment scoring.

## Deterministic acceptance and live smoke gate

Normal unit, integration, contract, and acceptance tests use injected transports, clocks, randomness, and the network guard. They never contact SEC. Complete deterministic acceptance must pass before the first-deployment smoke gate described in [sec-edgar-first-deployment.md](./sec-edgar-first-deployment.md).

The live smoke is opt-in and is not executed as part of Stage E.
