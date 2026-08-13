import { createHash } from "node:crypto";

import type {
  DeadLetterJob,
  EntityEvidence,
  QuarantineRecord,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
} from "../../../contracts/src/index.js";
import type { UtcTimestamp } from "../../../contracts/src/source-item.js";

import type { SqliteDatabase } from "./database.js";

export interface DiscoveryReceiptKey {
  readonly sourceId: string;
  readonly cik: string;
  readonly accessionNumber: string;
}

export interface DiscoveryReceiptCandidate extends DiscoveryReceiptKey {
  readonly receiptId: string;
  readonly firstObservedAt: UtcTimestamp;
}

export type DiscoveryReceipt = DiscoveryReceiptCandidate;

export interface AcceptedSecFiling {
  readonly sourceItem: SourceItem;
  readonly sourceItemVersion: SourceItemVersion;
  readonly observation: SourceItemObservation;
  readonly entityEvidence: readonly EntityEvidence[];
  readonly secMetadata: {
    readonly cik: string;
    readonly subjectCik: string;
    readonly submittingCik: string;
    readonly issuerName: string;
    readonly accessionNumber: string;
    readonly filingForm: string;
    readonly filingDate: string | null;
    readonly acceptanceDateTime: string | null;
    readonly reportDate: string | null;
    readonly primaryDocument: string;
    readonly primaryDocumentDescription: string | null;
    readonly act: string | null;
    readonly fileNumber: string | null;
    readonly filmNumber: string | null;
    readonly items: readonly string[];
    readonly size: number | null;
    readonly isXbrl: boolean | null;
    readonly isInlineXbrl: boolean | null;
    readonly issuerEvidence: unknown;
    readonly archiveUrl: string;
    readonly deliveryEndpointId: string;
    readonly discoveryStrategy: string;
    readonly connectorVersion: string;
    readonly rawRowFingerprint: string;
    readonly diagnosticMetadataReference: string;
  };
}

export interface QuarantinedSecFiling {
  readonly record: QuarantineRecord;
  readonly cik: string;
  readonly accessionNumber: string;
  readonly exactForm: string;
  readonly contentFingerprint: string;
}

export interface FilteredSecFiling {
  readonly sourceId: string;
  readonly cik: string;
  readonly accessionNumber: string;
  readonly exactForm: string;
  readonly contentFingerprint: string;
  readonly allowlistFingerprint: string;
  readonly observedAt: string;
}

export interface AccessionKey {
  readonly sourceId: string;
  readonly cik: string;
  readonly accessionNumber: string;
}

export type StoredQuarantineRecord = QuarantineRecord;
export type StoredDeadLetterJob = DeadLetterJob;

interface DeadLetterRow {
  readonly dead_letter_job_id: string;
  readonly source_id: string;
  readonly delivery_endpoint_id: string;
  readonly job_type: string;
  readonly idempotency_key: string;
  readonly checkpoint_reference: string | null;
  readonly attempt_count: number;
  readonly last_error_classification: DeadLetterJob["lastErrorClassification"];
  readonly trace_id: string;
  readonly failed_at: string;
  readonly replay_state: DeadLetterJob["replayState"];
}

interface DiscoveryReceiptRow {
  readonly receipt_id: string;
  readonly source_id: string;
  readonly cik: string;
  readonly accession_number: string;
  readonly first_observed_at: string;
}

const CONVERGE_DISCOVERY_RECEIPT_SQL = `
  INSERT INTO sec_discovery_receipts
    (receipt_id, source_id, cik, accession_number, first_observed_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (source_id, cik, accession_number) DO UPDATE SET
    first_observed_at = CASE
      WHEN excluded.first_observed_at < sec_discovery_receipts.first_observed_at
      THEN excluded.first_observed_at
      ELSE sec_discovery_receipts.first_observed_at
    END
  RETURNING receipt_id, source_id, cik, accession_number, first_observed_at
`;

export class SqliteSecIngestionStore {
  private readonly database: SqliteDatabase;
  private readonly stepObserver: (step: string) => void;

  public constructor(
    database: SqliteDatabase,
    stepObserver: (step: string) => void = () => undefined,
  ) {
    this.database = database;
    this.stepObserver = stepObserver;
  }

  public convergeDiscoveryReceipt(
    candidate: DiscoveryReceiptCandidate,
  ): DiscoveryReceipt {
    const row = this.database.get<DiscoveryReceiptRow>(
      CONVERGE_DISCOVERY_RECEIPT_SQL,
      [
        candidate.receiptId,
        candidate.sourceId,
        candidate.cik,
        candidate.accessionNumber,
        candidate.firstObservedAt,
      ],
    );

    if (row === undefined) {
      throw new Error("Discovery receipt convergence returned no row");
    }
    return mapDiscoveryReceipt(row);
  }

  public findDiscoveryReceipt(
    key: DiscoveryReceiptKey,
  ): DiscoveryReceipt | null {
    const row = this.database.get<DiscoveryReceiptRow>(
      `SELECT receipt_id, source_id, cik, accession_number, first_observed_at
       FROM sec_discovery_receipts
       WHERE source_id = ? AND cik = ? AND accession_number = ?`,
      [key.sourceId, key.cik, key.accessionNumber],
    );
    return row === undefined ? null : mapDiscoveryReceipt(row);
  }

  public persistAcceptedFiling(filing: AcceptedSecFiling): {
    readonly decision: "accepted" | "unchanged" | "versioned";
    readonly versionNumber: number;
  } {
    return this.inTransaction(() => {
      const ledger = this.database.get<{
        readonly content_fingerprint: string;
        readonly source_item_id: string | null;
      }>(
        `SELECT content_fingerprint, source_item_id FROM sec_accession_ledger
         WHERE source_id = ? AND cik = ? AND accession_number = ?`,
        [
          filing.sourceItem.sourceId,
          filing.secMetadata.cik,
          filing.secMetadata.accessionNumber,
        ],
      );
      const existingVersion =
        this.database.get<{ readonly count: number }>(
          "SELECT count(*) AS count FROM source_item_versions WHERE source_item_id = ?",
          [filing.sourceItem.sourceItemId],
        )?.count ?? 0;

      if (
        ledger?.source_item_id !== null &&
        ledger?.source_item_id !== undefined &&
        ledger.content_fingerprint === filing.sourceItem.contentFingerprint
      ) {
        this.reconcileFirstSeen(filing.sourceItem);
        this.database.run(
          `UPDATE sec_accession_ledger SET
             decision = 'unchanged',
             first_observed_at = min(first_observed_at, ?),
             last_observed_at = max(last_observed_at, ?)
           WHERE source_id = ? AND cik = ? AND accession_number = ?`,
          [
            filing.sourceItem.firstSeenAt,
            filing.sourceItem.retrievedAt,
            filing.sourceItem.sourceId,
            filing.secMetadata.cik,
            filing.secMetadata.accessionNumber,
          ],
        );
        return { decision: "unchanged", versionNumber: existingVersion };
      }

      const hasCanonicalItem =
        ledger?.source_item_id !== null && ledger?.source_item_id !== undefined;
      const decision = hasCanonicalItem ? "versioned" : "accepted";
      const versionNumber = existingVersion + 1;
      if (!hasCanonicalItem) {
        this.insertSourceItem(filing.sourceItem);
      } else {
        this.reconcileFirstSeen(filing.sourceItem);
      }
      this.stepObserver("source_item");
      this.insertVersion(filing.sourceItemVersion, versionNumber);
      this.stepObserver("version");
      this.insertObservation(filing.observation);
      this.stepObserver("observation");
      this.insertSecMetadata(filing);
      this.stepObserver("metadata");
      this.insertEntityEvidence(
        filing.sourceItem.sourceItemId,
        filing.sourceItemVersion.sourceItemVersionId,
        filing.sourceItemVersion.createdAt,
        filing.entityEvidence,
      );
      this.stepObserver("evidence");
      this.database.run(
        `INSERT INTO sec_accession_ledger
          (source_id, cik, accession_number, exact_form, decision, source_item_id,
           content_fingerprint, first_observed_at, last_observed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, cik, accession_number) DO UPDATE SET
           exact_form = excluded.exact_form,
           decision = excluded.decision,
           source_item_id = excluded.source_item_id,
           content_fingerprint = excluded.content_fingerprint,
           first_observed_at = min(sec_accession_ledger.first_observed_at, excluded.first_observed_at),
           last_observed_at = max(sec_accession_ledger.last_observed_at, excluded.last_observed_at)`,
        [
          filing.sourceItem.sourceId,
          filing.secMetadata.cik,
          filing.secMetadata.accessionNumber,
          filing.secMetadata.filingForm,
          decision,
          filing.sourceItem.sourceItemId,
          filing.sourceItem.contentFingerprint,
          filing.sourceItem.firstSeenAt,
          filing.sourceItem.retrievedAt,
        ],
      );
      this.stepObserver("ledger");
      this.database.run(
        `UPDATE source_items SET current_version_id = ?, content_fingerprint = ?,
           retrieved_at = ?, first_seen_at = min(first_seen_at, ?)
         WHERE source_item_id = ?`,
        [
          filing.sourceItemVersion.sourceItemVersionId,
          filing.sourceItem.contentFingerprint,
          filing.sourceItem.retrievedAt,
          filing.sourceItem.firstSeenAt,
          filing.sourceItem.sourceItemId,
        ],
      );
      return { decision, versionNumber };
    });
  }

  public persistQuarantinedFiling(input: QuarantinedSecFiling): void {
    this.inTransaction(() => {
      const record = input.record;
      this.database.run(
        `INSERT INTO quarantine_records
          (quarantine_record_id, source_id, delivery_endpoint_id, attempted_identity,
           reason_codes, classification, safe_diagnostic_reference, connector_version,
           rule_version, first_observed_at, quarantined_at, attempt_count, replay_state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(quarantine_record_id) DO NOTHING`,
        [
          record.quarantineRecordId,
          record.sourceId,
          record.deliveryEndpointId,
          record.attemptedIdentity === null
            ? null
            : JSON.stringify(record.attemptedIdentity),
          JSON.stringify(record.reasonCodes),
          record.classification,
          record.safeDiagnosticReference,
          record.connectorVersion,
          record.ruleVersion,
          record.firstObservedAt,
          record.quarantinedAt,
          record.attemptCount,
          record.replayState,
        ],
      );
      this.stepObserver("quarantine_record");
      this.database.run(
        `INSERT INTO sec_accession_ledger
          (source_id, cik, accession_number, exact_form, decision, source_item_id,
           content_fingerprint, first_observed_at, last_observed_at)
         VALUES (?, ?, ?, ?, 'quarantined', NULL, ?, ?, ?)
         ON CONFLICT(source_id, cik, accession_number) DO UPDATE SET
           decision = 'quarantined', content_fingerprint = excluded.content_fingerprint,
           first_observed_at = min(sec_accession_ledger.first_observed_at, excluded.first_observed_at),
           last_observed_at = max(sec_accession_ledger.last_observed_at, excluded.last_observed_at)`,
        [
          record.sourceId,
          input.cik,
          input.accessionNumber,
          input.exactForm,
          input.contentFingerprint,
          record.firstObservedAt ?? record.quarantinedAt,
          record.quarantinedAt,
        ],
      );
      this.stepObserver("quarantine_ledger");
    });
  }

  public persistStandaloneQuarantine(record: QuarantineRecord): void {
    this.database.run(
      `INSERT INTO quarantine_records
        (quarantine_record_id, source_id, delivery_endpoint_id, attempted_identity,
         reason_codes, classification, safe_diagnostic_reference, connector_version,
         rule_version, first_observed_at, quarantined_at, attempt_count, replay_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(quarantine_record_id) DO NOTHING`,
      [
        record.quarantineRecordId,
        record.sourceId,
        record.deliveryEndpointId,
        record.attemptedIdentity === null
          ? null
          : JSON.stringify(record.attemptedIdentity),
        JSON.stringify(record.reasonCodes),
        record.classification,
        record.safeDiagnosticReference,
        record.connectorVersion,
        record.ruleVersion,
        record.firstObservedAt,
        record.quarantinedAt,
        record.attemptCount,
        record.replayState,
      ],
    );
  }

  public persistDeadLetter(job: DeadLetterJob): void {
    this.database.run(
      `INSERT INTO dead_letter_jobs
        (dead_letter_job_id, source_id, delivery_endpoint_id, job_type,
         idempotency_key, checkpoint_reference, attempt_count,
         last_error_classification, trace_id, failed_at, replay_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO UPDATE SET
         attempt_count = max(dead_letter_jobs.attempt_count, excluded.attempt_count),
         last_error_classification = excluded.last_error_classification,
         failed_at = excluded.failed_at`,
      [
        job.deadLetterJobId,
        job.sourceId,
        job.deliveryEndpointId,
        job.jobType,
        job.idempotencyKey,
        job.checkpointReference,
        job.attemptCount,
        job.lastErrorClassification,
        job.traceId,
        job.failedAt,
        job.replayState,
      ],
    );
  }

  public findQuarantineRecord(id: string): StoredQuarantineRecord | null {
    const row = this.database.get<{
      readonly quarantine_record_id: string;
      readonly source_id: string;
      readonly delivery_endpoint_id: string;
      readonly attempted_identity: string | null;
      readonly reason_codes: string;
      readonly classification: QuarantineRecord["classification"];
      readonly safe_diagnostic_reference: string | null;
      readonly connector_version: string;
      readonly rule_version: string;
      readonly first_observed_at: string | null;
      readonly quarantined_at: string;
      readonly attempt_count: number;
      readonly replay_state: QuarantineRecord["replayState"];
    }>("SELECT * FROM quarantine_records WHERE quarantine_record_id = ?", [id]);
    return row === undefined
      ? null
      : {
          quarantineRecordId: row.quarantine_record_id,
          sourceId: row.source_id,
          deliveryEndpointId: row.delivery_endpoint_id,
          attemptedIdentity:
            row.attempted_identity === null
              ? null
              : (JSON.parse(
                  row.attempted_identity,
                ) as QuarantineRecord["attemptedIdentity"]),
          reasonCodes: JSON.parse(row.reason_codes) as readonly string[],
          classification: row.classification,
          safeDiagnosticReference: row.safe_diagnostic_reference,
          connectorVersion: row.connector_version,
          ruleVersion: row.rule_version,
          firstObservedAt: row.first_observed_at,
          quarantinedAt: row.quarantined_at,
          attemptCount: row.attempt_count,
          replayState: row.replay_state,
        };
  }

  public findDeadLetterJob(id: string): StoredDeadLetterJob | null {
    const row = this.database.get<DeadLetterRow>(
      "SELECT * FROM dead_letter_jobs WHERE dead_letter_job_id = ?",
      [id],
    );
    return row === undefined
      ? null
      : {
          deadLetterJobId: row.dead_letter_job_id,
          sourceId: row.source_id,
          deliveryEndpointId: row.delivery_endpoint_id,
          jobType: row.job_type,
          idempotencyKey: row.idempotency_key,
          checkpointReference: row.checkpoint_reference,
          attemptCount: row.attempt_count,
          lastErrorClassification: row.last_error_classification,
          traceId: row.trace_id,
          failedAt: row.failed_at,
          replayState: row.replay_state,
        };
  }

  public transitionReplayState(
    kind: "quarantine" | "dead_letter",
    id: string,
    from: string,
    to: string,
  ): boolean {
    const table =
      kind === "quarantine" ? "quarantine_records" : "dead_letter_jobs";
    const key =
      kind === "quarantine" ? "quarantine_record_id" : "dead_letter_job_id";
    return (
      Number(
        this.database.run(
          `UPDATE ${table} SET replay_state = ? WHERE ${key} = ? AND replay_state = ?`,
          [to, id, from],
        ).changes,
      ) === 1
    );
  }

  public persistFilteredFiling(input: FilteredSecFiling): void {
    this.database.run(
      `INSERT INTO sec_accession_ledger
        (source_id, cik, accession_number, exact_form, decision, source_item_id,
         content_fingerprint, allowlist_fingerprint, first_observed_at, last_observed_at)
       VALUES (?, ?, ?, ?, 'filtered_form', NULL, ?, ?, ?, ?)
       ON CONFLICT(source_id, cik, accession_number) DO UPDATE SET
         exact_form = excluded.exact_form, decision = 'filtered_form',
         content_fingerprint = excluded.content_fingerprint,
         allowlist_fingerprint = excluded.allowlist_fingerprint,
         first_observed_at = min(sec_accession_ledger.first_observed_at, excluded.first_observed_at),
         last_observed_at = max(sec_accession_ledger.last_observed_at, excluded.last_observed_at)`,
      [
        input.sourceId,
        input.cik,
        input.accessionNumber,
        input.exactForm,
        input.contentFingerprint,
        input.allowlistFingerprint,
        input.observedAt,
        input.observedAt,
      ],
    );
  }

  public shouldReconsiderFilteredFiling(
    key: AccessionKey,
    allowlistFingerprint: string,
  ): boolean {
    const row = this.database.get<{
      readonly decision: string;
      readonly allowlist_fingerprint: string | null;
    }>(
      `SELECT decision, allowlist_fingerprint FROM sec_accession_ledger
       WHERE source_id = ? AND cik = ? AND accession_number = ?`,
      [key.sourceId, key.cik, key.accessionNumber],
    );
    return (
      row?.decision === "filtered_form" &&
      row.allowlist_fingerprint !== allowlistFingerprint
    );
  }

  private insertSourceItem(item: SourceItem): void {
    const published = flattenTime(item.publishedAt);
    const updated = flattenTime(item.updatedAt);
    const effective = flattenTime(item.effectiveAt);
    this.database.run(
      `INSERT INTO source_items
        (source_item_id, source_id, delivery_source_references,
         provider_item_identifiers, canonical_external_id, source_url,
         published_at, published_at_precision, published_at_timezone,
         publication_time_origin, updated_at, updated_at_precision,
         updated_at_timezone, updated_time_origin, effective_at,
         effective_at_precision, effective_at_timezone, effective_time_origin,
         first_seen_at, retrieved_at, original_language,
         headline, headline_origin, excerpt, author, correction_state,
         rights_policy_snapshot_id, content_fingerprint, canonical_url_fingerprint,
         processing_state, current_version_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        item.sourceItemId,
        item.sourceId,
        JSON.stringify(item.deliverySourceReferences),
        JSON.stringify(item.providerItemIdentifiers),
        item.canonicalExternalId,
        item.sourceUrl,
        ...published,
        ...updated,
        ...effective,
        item.firstSeenAt,
        item.retrievedAt,
        item.originalLanguage,
        item.headline,
        item.headlineOrigin,
        item.excerpt,
        item.author,
        item.correctionState,
        item.rightsPolicySnapshotId,
        item.contentFingerprint,
        item.canonicalUrlFingerprint,
        item.processingState,
      ],
    );
  }

  private inTransaction<T>(operation: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.database.exec("COMMIT");
      return result;
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private reconcileFirstSeen(item: SourceItem): void {
    this.database.run(
      `UPDATE source_items SET first_seen_at = min(first_seen_at, ?)
       WHERE source_item_id = ?`,
      [item.firstSeenAt, item.sourceItemId],
    );
  }

  private insertVersion(
    version: SourceItemVersion,
    versionNumber: number,
  ): void {
    this.database.run(
      `INSERT INTO source_item_versions
        (source_item_version_id, source_item_id, version_number, created_at,
         published_at, published_at_precision, published_at_timezone,
         publication_time_origin, updated_at, updated_at_precision,
         updated_at_timezone, updated_time_origin, effective_at,
         effective_at_precision, effective_at_timezone, effective_time_origin,
         original_language, headline, headline_origin,
         excerpt, author, correction_state, content_fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?)`,
      [
        version.sourceItemVersionId,
        version.sourceItemId,
        versionNumber,
        version.createdAt,
        ...flattenTime(version.publishedAt),
        ...flattenTime(version.updatedAt),
        ...flattenTime(version.effectiveAt),
        version.originalLanguage,
        version.headline,
        version.headlineOrigin,
        version.excerpt,
        version.author,
        version.correctionState,
        version.contentFingerprint,
      ],
    );
  }

  private insertObservation(observation: SourceItemObservation): void {
    this.database.run(
      `INSERT INTO source_item_observations
        (observation_id, source_item_id, source_item_version_id,
         delivery_endpoint_id, provider_item_id, retrieved_at, http_status,
         content_fingerprint, diagnostic_metadata_reference)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        observation.observationId,
        observation.sourceItemId,
        observation.sourceItemVersionId,
        observation.deliveryEndpointId,
        observation.providerItemId,
        observation.retrievedAt,
        observation.httpStatus,
        observation.contentFingerprint,
        observation.diagnosticMetadataReference,
      ],
    );
  }

  private insertSecMetadata(filing: AcceptedSecFiling): void {
    const metadata = filing.secMetadata;
    this.database.run(
      `INSERT INTO sec_filing_metadata
        (sec_filing_metadata_id, source_item_version_id, cik, issuer_name,
         accession_number, filing_form, filing_date, acceptance_datetime,
         report_date, primary_document, primary_document_description, sec_act,
         file_number, film_number, filing_items, filing_size, is_xbrl,
         is_inline_xbrl, issuer_metadata, archive_url, delivery_endpoint_id,
         discovery_strategy, connector_version, raw_row_fingerprint,
         diagnostic_metadata_reference)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        stableId("secm", filing.sourceItemVersion.sourceItemVersionId),
        filing.sourceItemVersion.sourceItemVersionId,
        metadata.cik,
        metadata.issuerName,
        metadata.accessionNumber,
        metadata.filingForm,
        metadata.filingDate,
        metadata.acceptanceDateTime,
        metadata.reportDate,
        metadata.primaryDocument,
        metadata.primaryDocumentDescription,
        metadata.act,
        metadata.fileNumber,
        metadata.filmNumber,
        JSON.stringify(metadata.items),
        metadata.size,
        boolInt(metadata.isXbrl),
        boolInt(metadata.isInlineXbrl),
        JSON.stringify(metadata.issuerEvidence),
        metadata.archiveUrl,
        metadata.deliveryEndpointId,
        metadata.discoveryStrategy,
        metadata.connectorVersion,
        metadata.rawRowFingerprint,
        metadata.diagnosticMetadataReference,
      ],
    );
  }

  private insertEntityEvidence(
    sourceItemId: string,
    versionId: string,
    createdAt: string,
    evidence: readonly EntityEvidence[],
  ): void {
    for (const item of evidence) {
      this.database.run(
        `INSERT INTO entity_evidence
          (entity_evidence_id, source_item_id, source_item_version_id,
           evidence_kind, namespace, value, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          stableId(
            "sece",
            `${sourceItemId}|${versionId}|${item.kind}|${item.namespace}|${item.value}`,
          ),
          sourceItemId,
          versionId,
          item.kind,
          item.namespace,
          item.value,
          item.label ?? null,
          createdAt,
        ],
      );
    }
  }
}

function mapDiscoveryReceipt(row: DiscoveryReceiptRow): DiscoveryReceipt {
  return {
    receiptId: row.receipt_id,
    sourceId: row.source_id,
    cik: row.cik,
    accessionNumber: row.accession_number,
    firstObservedAt: row.first_observed_at,
  };
}

function flattenTime(
  time: SourceItem["publishedAt"],
): readonly [string | null, string | null, string | null, string | null] {
  return time === null
    ? [null, null, null, null]
    : [time.value, time.precision, time.timezone, time.origin];
}

function boolInt(value: boolean | null): number | null {
  return value === null ? null : value ? 1 : 0;
}

function stableId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex")}`;
}
