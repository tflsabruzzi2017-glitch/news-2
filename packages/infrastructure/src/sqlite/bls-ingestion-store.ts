import { createHash } from "node:crypto";

import type {
  DeadLetterJob,
  EntityEvidence,
  QuarantineRecord,
  ReplayState,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
  UtcTimestamp,
} from "../../../contracts/src/index.js";
import type { BlsArtifactMetadataRecord } from "../../../connectors/government-official/bls/src/mapper.js";
import type {
  BlsIdentityBasis,
  BlsRepresentation,
} from "../../../connectors/government-official/bls/src/types.js";

import type { SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

export interface BlsDiscoveryReceiptCandidate {
  readonly receiptId: string;
  readonly sourceId: string;
  readonly releaseExternalKey: string;
  readonly identityBasis: BlsIdentityBasis;
  readonly identityRuleVersion: string;
  readonly firstObservedAt: UtcTimestamp;
}
export type BlsDiscoveryReceipt = BlsDiscoveryReceiptCandidate;

export interface AcceptedBlsRelease {
  readonly receiptCandidate: BlsDiscoveryReceiptCandidate;
  readonly sourceItem: SourceItem;
  readonly sourceItemVersion: SourceItemVersion;
  readonly observation: SourceItemObservation;
  readonly entityEvidence: readonly EntityEvidence[];
  readonly blsMetadata: BlsArtifactMetadataRecord;
  readonly representations: readonly BlsRepresentation[];
}

export interface BlsPersistenceResult {
  readonly decision: "accepted" | "unchanged" | "versioned";
  readonly versionNumber: number;
  readonly receipt: BlsDiscoveryReceipt;
}

interface ReceiptRow {
  receipt_id: string;
  source_id: string;
  release_external_key: string;
  identity_basis: BlsIdentityBasis;
  identity_rule_version: string;
  first_observed_at: UtcTimestamp;
}

export class SqliteBlsIngestionStore {
  public constructor(
    private readonly database: SqliteDatabase,
    private readonly stepObserver: (step: string) => void = () => undefined,
  ) {}

  public convergeDiscoveryReceipt(
    candidate: BlsDiscoveryReceiptCandidate,
  ): BlsDiscoveryReceipt {
    assertResolvedKey(candidate.releaseExternalKey);
    const row = this.database.get<ReceiptRow>(
      `INSERT INTO bls_discovery_receipts
        (receipt_id, source_id, release_external_key, identity_basis,
         identity_rule_version, first_observed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, release_external_key) DO UPDATE SET
         first_observed_at = min(bls_discovery_receipts.first_observed_at,
                                 excluded.first_observed_at)
       RETURNING *`,
      [
        candidate.receiptId,
        candidate.sourceId,
        candidate.releaseExternalKey,
        candidate.identityBasis,
        candidate.identityRuleVersion,
        candidate.firstObservedAt,
      ],
    );
    if (row === undefined)
      throw new Error("BLS receipt convergence returned no row");
    return mapReceipt(row);
  }

  public findDiscoveryReceipt(
    sourceId: string,
    releaseExternalKey: string,
  ): BlsDiscoveryReceipt | null {
    const row = this.database.get<ReceiptRow>(
      "SELECT * FROM bls_discovery_receipts WHERE source_id=? AND release_external_key=?",
      [sourceId, releaseExternalKey],
    );
    return row === undefined ? null : mapReceipt(row);
  }

  public persistAcceptedRelease(
    artifact: AcceptedBlsRelease,
  ): BlsPersistenceResult {
    validateBundle(artifact);
    return inTransaction(this.database, () => {
      const receipt = this.convergeDiscoveryReceipt(artifact.receiptCandidate);
      this.stepObserver("receipt");
      const existing = this.database.get<{
        source_item_id: string | null;
        content_fingerprint: string;
      }>(
        "SELECT source_item_id, content_fingerprint FROM bls_release_ledger WHERE source_id=? AND release_external_key=?",
        [receipt.sourceId, receipt.releaseExternalKey],
      );
      const versionCount =
        this.database.get<{ count: number }>(
          "SELECT count(*) count FROM source_item_versions WHERE source_item_id=?",
          [artifact.sourceItem.sourceItemId],
        )?.count ?? 0;
      if (
        existing?.source_item_id === artifact.sourceItem.sourceItemId &&
        existing.content_fingerprint === artifact.sourceItem.contentFingerprint
      ) {
        this.reconcileItem(artifact.sourceItem, receipt.firstObservedAt);
        this.insertObservation(artifact.observation);
        this.upsertLedger(artifact, receipt, "unchanged");
        return { decision: "unchanged", versionNumber: versionCount, receipt };
      }
      const decision =
        existing?.source_item_id === artifact.sourceItem.sourceItemId
          ? "versioned"
          : "accepted";
      const versionNumber = versionCount + 1;
      if (decision === "accepted")
        this.insertItem(artifact.sourceItem, receipt.firstObservedAt);
      else this.reconcileItem(artifact.sourceItem, receipt.firstObservedAt);
      this.stepObserver("source_item");
      this.insertVersion(artifact.sourceItemVersion, versionNumber);
      this.stepObserver("version");
      this.insertObservation(artifact.observation);
      this.stepObserver("observation");
      this.insertMetadata(artifact);
      this.stepObserver("metadata");
      this.insertRepresentations(artifact);
      this.stepObserver("representations");
      this.insertEntityEvidence(artifact);
      this.stepObserver("evidence");
      this.upsertLedger(artifact, receipt, decision);
      this.stepObserver("ledger");
      this.database.run(
        "UPDATE source_items SET current_version_id=?, content_fingerprint=?, headline=?, retrieved_at=?, first_seen_at=min(first_seen_at, ?) WHERE source_item_id=?",
        [
          artifact.sourceItemVersion.sourceItemVersionId,
          artifact.sourceItem.contentFingerprint,
          artifact.sourceItem.headline,
          artifact.sourceItem.retrievedAt,
          receipt.firstObservedAt,
          artifact.sourceItem.sourceItemId,
        ],
      );
      return { decision, versionNumber, receipt };
    });
  }

  public persistArtifactQuarantine(
    candidate: BlsDiscoveryReceiptCandidate,
    record: QuarantineRecord,
    contentFingerprint: string,
    observedAt: UtcTimestamp,
  ): void {
    inTransaction(this.database, () => {
      const receipt = this.convergeDiscoveryReceipt(candidate);
      this.persistQuarantine(record);
      this.database.run(
        `INSERT INTO bls_release_ledger (source_id, release_external_key, latest_outcome, source_item_id, content_fingerprint, first_observed_at, last_observed_at)
        VALUES (?, ?, 'quarantined', NULL, ?, ?, ?)
        ON CONFLICT(source_id, release_external_key) DO UPDATE SET latest_outcome='quarantined', content_fingerprint=excluded.content_fingerprint, first_observed_at=min(bls_release_ledger.first_observed_at, excluded.first_observed_at), last_observed_at=max(bls_release_ledger.last_observed_at, excluded.last_observed_at)`,
        [
          receipt.sourceId,
          receipt.releaseExternalKey,
          contentFingerprint,
          receipt.firstObservedAt,
          observedAt,
        ],
      );
    });
  }

  public persistSnapshotQuarantine(record: QuarantineRecord): void {
    this.persistQuarantine(record);
  }
  public persistDeadLetter(job: DeadLetterJob): void {
    this.database.run(
      `INSERT INTO dead_letter_jobs (dead_letter_job_id, source_id, delivery_endpoint_id, job_type, idempotency_key, checkpoint_reference, attempt_count, last_error_classification, trace_id, failed_at, replay_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO UPDATE SET attempt_count=max(dead_letter_jobs.attempt_count, excluded.attempt_count), failed_at=max(dead_letter_jobs.failed_at, excluded.failed_at)`,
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
  public transitionReplayState(
    kind: "quarantine" | "dead_letter",
    id: string,
    from: ReplayState,
    to: ReplayState,
  ): boolean {
    const [table, column] =
      kind === "quarantine"
        ? ["quarantine_records", "quarantine_record_id"]
        : ["dead_letter_jobs", "dead_letter_job_id"];
    return (
      this.database.run(
        `UPDATE ${table} SET replay_state=? WHERE ${column}=? AND replay_state=?`,
        [to, id, from],
      ).changes === 1
    );
  }

  public findQuarantineRecord(id: string): QuarantineRecord | null {
    const row = this.database.get<{
      quarantine_record_id: string;
      source_id: string;
      delivery_endpoint_id: string;
      attempted_identity: string | null;
      reason_codes: string;
      classification: QuarantineRecord["classification"];
      safe_diagnostic_reference: string | null;
      connector_version: string;
      rule_version: string;
      first_observed_at: UtcTimestamp | null;
      quarantined_at: UtcTimestamp;
      attempt_count: number;
      replay_state: ReplayState;
    }>("SELECT * FROM quarantine_records WHERE quarantine_record_id=?", [id]);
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

  public findDeadLetterJob(id: string): DeadLetterJob | null {
    const row = this.database.get<{
      dead_letter_job_id: string;
      source_id: string;
      delivery_endpoint_id: string;
      job_type: string;
      idempotency_key: string;
      checkpoint_reference: string | null;
      attempt_count: number;
      last_error_classification: DeadLetterJob["lastErrorClassification"];
      trace_id: string;
      failed_at: UtcTimestamp;
      replay_state: ReplayState;
    }>("SELECT * FROM dead_letter_jobs WHERE dead_letter_job_id=?", [id]);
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

  private insertItem(item: SourceItem, firstSeenAt: UtcTimestamp): void {
    this.database.run(
      `INSERT INTO source_items (source_item_id, source_id, delivery_source_references, provider_item_identifiers, canonical_external_id, source_url, published_at, published_at_precision, published_at_timezone, publication_time_origin, updated_at, updated_at_precision, updated_at_timezone, updated_time_origin, effective_at, effective_at_precision, effective_at_timezone, effective_time_origin, first_seen_at, retrieved_at, original_language, headline, headline_origin, excerpt, author, correction_state, rights_policy_snapshot_id, content_fingerprint, canonical_url_fingerprint, processing_state, current_version_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        item.sourceItemId,
        item.sourceId,
        JSON.stringify(item.deliverySourceReferences),
        JSON.stringify(item.providerItemIdentifiers),
        item.canonicalExternalId,
        item.sourceUrl,
        ...flattenTime(item.publishedAt),
        ...flattenTime(item.updatedAt),
        ...flattenTime(item.effectiveAt),
        firstSeenAt,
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
  private reconcileItem(item: SourceItem, firstSeenAt: UtcTimestamp): void {
    this.database.run(
      "UPDATE source_items SET first_seen_at=min(first_seen_at, ?), retrieved_at=max(retrieved_at, ?) WHERE source_item_id=?",
      [firstSeenAt, item.retrievedAt, item.sourceItemId],
    );
  }
  private insertVersion(version: SourceItemVersion, number: number): void {
    this.database.run(
      `INSERT INTO source_item_versions (source_item_version_id, source_item_id, version_number, created_at, published_at, published_at_precision, published_at_timezone, publication_time_origin, updated_at, updated_at_precision, updated_at_timezone, updated_time_origin, effective_at, effective_at_precision, effective_at_timezone, effective_time_origin, original_language, headline, headline_origin, excerpt, author, correction_state, content_fingerprint)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        version.sourceItemVersionId,
        version.sourceItemId,
        number,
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
  private insertObservation(value: SourceItemObservation): void {
    this.database.run(
      `INSERT INTO source_item_observations (observation_id, source_item_id, source_item_version_id, delivery_endpoint_id, provider_item_id, retrieved_at, http_status, content_fingerprint, diagnostic_metadata_reference) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(observation_id) DO NOTHING`,
      [
        value.observationId,
        value.sourceItemId,
        value.sourceItemVersionId,
        value.deliveryEndpointId,
        value.providerItemId,
        value.retrievedAt,
        value.httpStatus,
        value.contentFingerprint,
        value.diagnosticMetadataReference,
      ],
    );
  }
  private insertMetadata(artifact: AcceptedBlsRelease): void {
    const value = artifact.blsMetadata;
    this.database.run(
      `INSERT INTO bls_release_metadata (bls_release_metadata_id, source_item_version_id, source_id, release_external_key, program, reference_period, release_edition, raw_usdl_values, normalized_usdl, identity_basis, identity_rule_version, identity_evidence_origins, publication_evidence, publication_evidence_url, raw_metadata_references, connector_version, rights_policy_snapshot_id, diagnostic_metadata_reference) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        stableId("blsm", artifact.sourceItemVersion.sourceItemVersionId),
        artifact.sourceItemVersion.sourceItemVersionId,
        artifact.sourceItem.sourceId,
        value.artifactExternalKey,
        value.program,
        value.referencePeriod,
        value.edition,
        JSON.stringify(value.rawUsdlValues),
        value.normalizedUsdl,
        value.identityBasis,
        value.identityRuleVersion,
        JSON.stringify(value.identityEvidenceOrigins),
        JSON.stringify(value.publicationEvidence),
        value.publicationEvidenceUrl,
        JSON.stringify(value.rawMetadataReferences),
        value.connectorVersion,
        value.rightsPolicySnapshotId,
        value.diagnosticMetadataReference,
      ],
    );
  }
  private insertRepresentations(artifact: AcceptedBlsRelease): void {
    for (const value of artifact.representations)
      this.database.run(
        `INSERT INTO bls_release_representations (representation_id, source_item_version_id, official_url, format, representation_role, relationship_origin, identity_authority, retrieval_policy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          stableId(
            "blsr",
            `${artifact.sourceItemVersion.sourceItemVersionId}|${value.url}`,
          ),
          artifact.sourceItemVersion.sourceItemVersionId,
          value.url,
          value.format,
          value.role,
          value.origin,
          value.identityAuthority ? 1 : 0,
          value.retrievalPolicy,
        ],
      );
  }
  private insertEntityEvidence(artifact: AcceptedBlsRelease): void {
    for (const value of artifact.entityEvidence)
      this.database.run(
        `INSERT INTO entity_evidence (entity_evidence_id, source_item_id, source_item_version_id, evidence_kind, namespace, value, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          stableId(
            "entity",
            `${artifact.sourceItemVersion.sourceItemVersionId}|${value.kind}|${value.namespace}|${value.value}`,
          ),
          artifact.sourceItem.sourceItemId,
          artifact.sourceItemVersion.sourceItemVersionId,
          value.kind,
          value.namespace,
          value.value,
          value.label ?? null,
          artifact.sourceItemVersion.createdAt,
        ],
      );
  }
  private upsertLedger(
    artifact: AcceptedBlsRelease,
    receipt: BlsDiscoveryReceipt,
    outcome: "accepted" | "unchanged" | "versioned",
  ): void {
    this.database.run(
      `INSERT INTO bls_release_ledger (source_id, release_external_key, latest_outcome, source_item_id, content_fingerprint, first_observed_at, last_observed_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, release_external_key) DO UPDATE SET latest_outcome=excluded.latest_outcome, source_item_id=excluded.source_item_id, content_fingerprint=excluded.content_fingerprint, first_observed_at=min(bls_release_ledger.first_observed_at, excluded.first_observed_at), last_observed_at=max(bls_release_ledger.last_observed_at, excluded.last_observed_at)`,
      [
        receipt.sourceId,
        receipt.releaseExternalKey,
        outcome,
        artifact.sourceItem.sourceItemId,
        artifact.sourceItem.contentFingerprint,
        receipt.firstObservedAt,
        artifact.sourceItem.retrievedAt,
      ],
    );
  }
  private persistQuarantine(record: QuarantineRecord): void {
    this.database.run(
      `INSERT INTO quarantine_records (quarantine_record_id, source_id, delivery_endpoint_id, attempted_identity, reason_codes, classification, safe_diagnostic_reference, connector_version, rule_version, first_observed_at, quarantined_at, attempt_count, replay_state, retrieval_run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL) ON CONFLICT(quarantine_record_id) DO UPDATE SET attempt_count=max(quarantine_records.attempt_count, excluded.attempt_count), quarantined_at=max(quarantine_records.quarantined_at, excluded.quarantined_at)`,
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
}

function mapReceipt(row: ReceiptRow): BlsDiscoveryReceipt {
  return {
    receiptId: row.receipt_id,
    sourceId: row.source_id,
    releaseExternalKey: row.release_external_key,
    identityBasis: row.identity_basis,
    identityRuleVersion: row.identity_rule_version,
    firstObservedAt: row.first_observed_at,
  };
}
function assertResolvedKey(value: string): void {
  if (!/^bls:(?:usdl|archive|[a-z0-9]+):/u.test(value))
    throw new Error("receipt requires resolved BLS release identity");
}
function validateBundle(value: AcceptedBlsRelease): void {
  if (
    value.sourceItem.sourceId !== value.receiptCandidate.sourceId ||
    value.sourceItem.canonicalExternalId !==
      value.receiptCandidate.releaseExternalKey ||
    value.blsMetadata.artifactExternalKey !==
      value.receiptCandidate.releaseExternalKey
  )
    throw new Error("BLS accepted persistence identity mismatch");
}
function flattenTime(
  value: SourceItem["publishedAt"],
): readonly (string | null)[] {
  return value === null
    ? [null, null, null, null]
    : [value.value, value.precision, value.timezone, value.origin];
}
function stableId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex")}`;
}
