import { createHash } from "node:crypto";

import type {
  DeadLetterJob,
  EntityEvidence,
  ProvenancedTimestamp,
  QuarantineRecord,
  ReplayState,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
  UtcTimestamp,
} from "../../../contracts/src/index.js";
import type { FedFilteredOtherDecision } from "../../../connectors/government-official/federal-reserve/src/governance.js";
import type { FedArtifactMetadataRecord } from "../../../connectors/government-official/federal-reserve/src/mapper.js";
import type {
  FedArtifactRepresentation,
  FedIdentityBasis,
  FedProcessingOutcome,
  ResolvedFedArtifactExternalKey,
} from "../../../connectors/government-official/federal-reserve/src/types.js";

import type { SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

export interface FedDiscoveryReceiptKey {
  readonly sourceId: string;
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
}

export interface FedDiscoveryReceiptCandidate extends FedDiscoveryReceiptKey {
  readonly receiptId: string;
  readonly identityBasis: FedIdentityBasis;
  readonly identityResolutionVersion: string;
  readonly identityResolutionFingerprint: string;
  readonly firstObservedAt: UtcTimestamp;
}

export type FedDiscoveryReceipt = FedDiscoveryReceiptCandidate;

export interface FedArtifactLedgerRecord extends FedDiscoveryReceiptKey {
  readonly latestOutcome: FedProcessingOutcome;
  readonly sourceItemId: string | null;
  readonly contentFingerprint: string;
  readonly rulesetFingerprint: string | null;
  readonly firstObservedAt: UtcTimestamp;
  readonly lastObservedAt: UtcTimestamp;
}

export interface AcceptedFedArtifact {
  readonly receiptCandidate: FedDiscoveryReceiptCandidate;
  readonly sourceItem: SourceItem;
  readonly sourceItemVersion: SourceItemVersion;
  readonly observation: SourceItemObservation;
  readonly entityEvidence: readonly EntityEvidence[];
  readonly fedMetadata: FedArtifactMetadataRecord;
  readonly representations: readonly FedArtifactRepresentation[];
}

export interface FedAcceptedPersistenceResult {
  readonly decision: "accepted" | "unchanged" | "versioned";
  readonly versionNumber: number;
  readonly receipt: FedDiscoveryReceipt;
}

export interface FilteredFedOtherArtifact {
  readonly receiptCandidate: FedDiscoveryReceiptCandidate;
  readonly decision: FedFilteredOtherDecision;
  readonly contentFingerprint: string;
  readonly observedAt: UtcTimestamp;
}

export interface StoredFedFilterDecision {
  readonly filterDecisionId: string;
  readonly sourceId: string;
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly scopeKey: "press_other";
  readonly officialUrl: string;
  readonly publicationEvidence: FedFilteredOtherDecision["publicationEvidence"];
  readonly identityEvidence: FedFilteredOtherDecision["identityEvidence"];
  readonly filterReason: string;
  readonly rulesetVersion: string;
  readonly rulesetFingerprint: string;
  readonly configurationFingerprint: string;
  readonly rawMetadataReference: string;
  readonly firstObservedAt: UtcTimestamp;
  readonly lastObservedAt: UtcTimestamp;
  readonly replayState: ReplayState;
}

export interface QuarantinedFedArtifact {
  readonly receiptCandidate: FedDiscoveryReceiptCandidate;
  readonly record: QuarantineRecord;
  readonly contentFingerprint: string;
  readonly observedAt: UtcTimestamp;
}

/** Fed-specific persistence boundary. Behavior is implemented in Stage 5. */
export interface FedIngestionRepository {
  convergeDiscoveryReceipt(
    candidate: FedDiscoveryReceiptCandidate,
  ): FedDiscoveryReceipt;
  findDiscoveryReceipt(key: FedDiscoveryReceiptKey): FedDiscoveryReceipt | null;
  findArtifactLedger(
    key: FedDiscoveryReceiptKey,
  ): FedArtifactLedgerRecord | null;
  findCurrentPublishedAt(
    key: FedDiscoveryReceiptKey,
  ): ProvenancedTimestamp | null;
  persistAcceptedArtifact(
    artifact: AcceptedFedArtifact,
  ): FedAcceptedPersistenceResult;
  persistFilteredOtherAnnouncement(
    artifact: FilteredFedOtherArtifact,
  ): StoredFedFilterDecision;
  findFilterDecision(id: string): StoredFedFilterDecision | null;
  shouldReconsiderFilteredOther(
    key: FedDiscoveryReceiptKey,
    current: {
      readonly rulesetFingerprint: string;
      readonly configurationFingerprint: string;
    },
  ): boolean;
  persistArtifactQuarantine(artifact: QuarantinedFedArtifact): void;
  persistSnapshotQuarantine(record: QuarantineRecord): void;
  persistDeadLetter(job: DeadLetterJob): void;
  findQuarantineRecord(id: string): QuarantineRecord | null;
  findDeadLetterJob(id: string): DeadLetterJob | null;
  transitionReplayState(
    kind: "quarantine" | "dead_letter" | "filter",
    id: string,
    from: ReplayState,
    to: ReplayState,
  ): boolean;
}

interface FedDiscoveryReceiptRow {
  readonly receipt_id: string;
  readonly source_id: string;
  readonly artifact_external_key: ResolvedFedArtifactExternalKey;
  readonly identity_basis: FedIdentityBasis;
  readonly identity_resolution_version: string;
  readonly identity_resolution_fingerprint: string;
  readonly first_observed_at: UtcTimestamp;
}

interface FedFilterDecisionRow {
  readonly filter_decision_id: string;
  readonly source_id: string;
  readonly artifact_external_key: ResolvedFedArtifactExternalKey;
  readonly scope_key: "press_other";
  readonly official_url: string;
  readonly publication_evidence: string;
  readonly identity_evidence: string;
  readonly filter_reason: string;
  readonly ruleset_version: string;
  readonly ruleset_fingerprint: string;
  readonly configuration_fingerprint: string;
  readonly raw_metadata_reference: string;
  readonly first_observed_at: UtcTimestamp;
  readonly last_observed_at: UtcTimestamp;
  readonly replay_state: ReplayState;
}

interface QuarantineRow {
  readonly quarantine_record_id: string;
  readonly source_id: string;
  readonly delivery_endpoint_id: string;
  readonly attempted_identity: string | null;
  readonly reason_codes: string;
  readonly classification: QuarantineRecord["classification"];
  readonly safe_diagnostic_reference: string | null;
  readonly connector_version: string;
  readonly rule_version: string;
  readonly first_observed_at: UtcTimestamp | null;
  readonly quarantined_at: UtcTimestamp;
  readonly attempt_count: number;
  readonly replay_state: ReplayState;
}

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
  readonly failed_at: UtcTimestamp;
  readonly replay_state: ReplayState;
}

const convergeReceiptSql = `
  INSERT INTO fed_discovery_receipts
    (receipt_id, source_id, artifact_external_key, identity_basis,
     identity_resolution_version, identity_resolution_fingerprint,
     first_observed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(source_id, artifact_external_key) DO UPDATE SET
    first_observed_at = CASE
      WHEN excluded.first_observed_at < fed_discovery_receipts.first_observed_at
      THEN excluded.first_observed_at
      ELSE fed_discovery_receipts.first_observed_at
    END
  RETURNING receipt_id, source_id, artifact_external_key, identity_basis,
            identity_resolution_version, identity_resolution_fingerprint,
            first_observed_at
`;

export class SqliteFedIngestionStore implements FedIngestionRepository {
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
    candidate: FedDiscoveryReceiptCandidate,
  ): FedDiscoveryReceipt {
    assertResolvedStableKey(
      candidate.artifactExternalKey,
      candidate.identityBasis,
    );
    const row = this.database.get<FedDiscoveryReceiptRow>(convergeReceiptSql, [
      candidate.receiptId,
      candidate.sourceId,
      candidate.artifactExternalKey,
      candidate.identityBasis,
      candidate.identityResolutionVersion,
      candidate.identityResolutionFingerprint,
      candidate.firstObservedAt,
    ]);
    if (row === undefined) {
      throw new Error("Federal Reserve receipt convergence returned no row");
    }
    return mapReceipt(row);
  }

  public findDiscoveryReceipt(
    key: FedDiscoveryReceiptKey,
  ): FedDiscoveryReceipt | null {
    const row = this.database.get<FedDiscoveryReceiptRow>(
      `SELECT receipt_id, source_id, artifact_external_key, identity_basis,
              identity_resolution_version, identity_resolution_fingerprint,
              first_observed_at
       FROM fed_discovery_receipts
       WHERE source_id = ? AND artifact_external_key = ?`,
      [key.sourceId, key.artifactExternalKey],
    );
    return row === undefined ? null : mapReceipt(row);
  }

  public findArtifactLedger(
    key: FedDiscoveryReceiptKey,
  ): FedArtifactLedgerRecord | null {
    const row = this.database.get<{
      readonly source_id: string;
      readonly artifact_external_key: ResolvedFedArtifactExternalKey;
      readonly latest_outcome: FedProcessingOutcome;
      readonly source_item_id: string | null;
      readonly content_fingerprint: string;
      readonly ruleset_fingerprint: string | null;
      readonly first_observed_at: UtcTimestamp;
      readonly last_observed_at: UtcTimestamp;
    }>(
      `SELECT * FROM fed_artifact_ledger
       WHERE source_id = ? AND artifact_external_key = ?`,
      [key.sourceId, key.artifactExternalKey],
    );
    return row === undefined
      ? null
      : {
          sourceId: row.source_id,
          artifactExternalKey: row.artifact_external_key,
          latestOutcome: row.latest_outcome,
          sourceItemId: row.source_item_id,
          contentFingerprint: row.content_fingerprint,
          rulesetFingerprint: row.ruleset_fingerprint,
          firstObservedAt: row.first_observed_at,
          lastObservedAt: row.last_observed_at,
        };
  }

  public findCurrentPublishedAt(
    key: FedDiscoveryReceiptKey,
  ): ProvenancedTimestamp | null {
    const row = this.database.get<{
      readonly published_at: string | null;
      readonly published_at_precision: ProvenancedTimestamp["precision"] | null;
      readonly published_at_timezone: string | null;
      readonly publication_time_origin: string | null;
    }>(
      `SELECT item.published_at, item.published_at_precision,
              item.published_at_timezone, item.publication_time_origin
       FROM fed_artifact_ledger AS ledger
       JOIN source_items AS item ON item.source_item_id = ledger.source_item_id
       WHERE ledger.source_id = ? AND ledger.artifact_external_key = ?`,
      [key.sourceId, key.artifactExternalKey],
    );
    if (
      row?.published_at === null ||
      row?.published_at === undefined ||
      row.published_at_precision === null ||
      row.published_at_timezone === null ||
      row.publication_time_origin === null
    ) {
      return null;
    }
    return {
      value: row.published_at,
      precision: row.published_at_precision,
      timezone: row.published_at_timezone,
      origin: row.publication_time_origin,
    };
  }

  public persistAcceptedArtifact(
    artifact: AcceptedFedArtifact,
  ): FedAcceptedPersistenceResult {
    validateAcceptedArtifact(artifact);
    return inTransaction(this.database, () => {
      const receipt = this.convergeDiscoveryReceipt(artifact.receiptCandidate);
      this.stepObserver("receipt");
      const existing = this.findArtifactLedger(receipt);
      const existingVersionCount =
        this.database.get<{ readonly count: number }>(
          `SELECT count(*) AS count FROM source_item_versions
           WHERE source_item_id = ?`,
          [artifact.sourceItem.sourceItemId],
        )?.count ?? 0;

      if (
        existing?.sourceItemId === artifact.sourceItem.sourceItemId &&
        existing.contentFingerprint === artifact.sourceItem.contentFingerprint
      ) {
        this.reconcileSourceItem(artifact.sourceItem, receipt.firstObservedAt);
        this.insertObservation(artifact.observation);
        this.stepObserver("observation");
        this.upsertLedger(
          artifact,
          receipt,
          "unchanged",
          artifact.sourceItem.sourceItemId,
        );
        this.stepObserver("ledger");
        this.stepObserver("current_item");
        return {
          decision: "unchanged",
          versionNumber: existingVersionCount,
          receipt,
        };
      }

      const hasCanonicalItem =
        existing?.sourceItemId === artifact.sourceItem.sourceItemId;
      const decision = hasCanonicalItem ? "versioned" : "accepted";
      const versionNumber = existingVersionCount + 1;
      if (!hasCanonicalItem) {
        this.insertSourceItem(artifact.sourceItem, receipt.firstObservedAt);
      } else {
        this.reconcileSourceItem(artifact.sourceItem, receipt.firstObservedAt);
      }
      this.stepObserver("source_item");
      this.insertVersion(artifact.sourceItemVersion, versionNumber);
      this.stepObserver("version");
      this.insertObservation(artifact.observation);
      this.stepObserver("observation");
      this.insertFedMetadata(artifact, receipt);
      this.stepObserver("metadata");
      this.insertRepresentations(artifact);
      this.stepObserver("representations");
      this.insertEntityEvidence(artifact);
      this.stepObserver("evidence");
      this.upsertLedger(
        artifact,
        receipt,
        decision,
        artifact.sourceItem.sourceItemId,
      );
      this.stepObserver("ledger");
      this.updateCurrentSourceItem(
        artifact.sourceItem,
        receipt.firstObservedAt,
      );
      this.stepObserver("current_item");
      return { decision, versionNumber, receipt };
    });
  }

  public persistFilteredOtherAnnouncement(
    artifact: FilteredFedOtherArtifact,
  ): StoredFedFilterDecision {
    validateFilteredArtifact(artifact);
    return inTransaction(this.database, () => {
      const receipt = this.convergeDiscoveryReceipt(artifact.receiptCandidate);
      this.stepObserver("filter_receipt");
      const decisionId = stableId(
        "fedf",
        `${receipt.sourceId}|${receipt.artifactExternalKey}|${artifact.decision.rulesetFingerprint}|${artifact.decision.configurationFingerprint}`,
      );
      this.database.run(
        `INSERT INTO fed_filter_decisions
          (filter_decision_id, source_id, artifact_external_key, scope_key,
           official_url, publication_evidence, identity_evidence, filter_reason,
           ruleset_version, ruleset_fingerprint, configuration_fingerprint,
           raw_metadata_reference, first_observed_at, last_observed_at,
           replay_state)
         VALUES (?, ?, ?, 'press_other', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')
         ON CONFLICT(source_id, artifact_external_key, ruleset_fingerprint,
                     configuration_fingerprint) DO UPDATE SET
           first_observed_at = min(fed_filter_decisions.first_observed_at,
                                   excluded.first_observed_at),
           last_observed_at = max(fed_filter_decisions.last_observed_at,
                                  excluded.last_observed_at)`,
        [
          decisionId,
          receipt.sourceId,
          receipt.artifactExternalKey,
          artifact.decision.officialUrl,
          JSON.stringify(artifact.decision.publicationEvidence),
          JSON.stringify(artifact.decision.identityEvidence),
          artifact.decision.filterReason,
          artifact.decision.rulesetVersion,
          artifact.decision.rulesetFingerprint,
          artifact.decision.configurationFingerprint,
          artifact.decision.safeRawMetadataReference,
          receipt.firstObservedAt,
          artifact.observedAt,
        ],
      );
      this.stepObserver("filter_decision");
      this.upsertNoncanonicalLedger({
        receipt,
        outcome: "filtered_other_announcement",
        contentFingerprint: artifact.contentFingerprint,
        rulesetFingerprint: artifact.decision.rulesetFingerprint,
        observedAt: artifact.observedAt,
      });
      this.stepObserver("filter_ledger");
      const stored = this.findFilterDecision(decisionId);
      if (stored === null)
        throw new Error("Fed filter decision persistence failed");
      return stored;
    });
  }

  public findFilterDecision(id: string): StoredFedFilterDecision | null {
    const row = this.database.get<FedFilterDecisionRow>(
      `SELECT * FROM fed_filter_decisions WHERE filter_decision_id = ?`,
      [id],
    );
    return row === undefined ? null : mapFilterDecision(row);
  }

  public shouldReconsiderFilteredOther(
    key: FedDiscoveryReceiptKey,
    current: {
      readonly rulesetFingerprint: string;
      readonly configurationFingerprint: string;
    },
  ): boolean {
    const row = this.database.get<{
      readonly ruleset_fingerprint: string;
      readonly configuration_fingerprint: string;
    }>(
      `SELECT ruleset_fingerprint, configuration_fingerprint
       FROM fed_filter_decisions
       WHERE source_id = ? AND artifact_external_key = ?
       ORDER BY last_observed_at DESC LIMIT 1`,
      [key.sourceId, key.artifactExternalKey],
    );
    return (
      row !== undefined &&
      (row.ruleset_fingerprint !== current.rulesetFingerprint ||
        row.configuration_fingerprint !== current.configurationFingerprint)
    );
  }

  public persistArtifactQuarantine(artifact: QuarantinedFedArtifact): void {
    validateQuarantinedArtifact(artifact);
    inTransaction(this.database, () => {
      const receipt = this.convergeDiscoveryReceipt(artifact.receiptCandidate);
      this.insertQuarantineRecord(artifact.record);
      this.upsertNoncanonicalLedger({
        receipt,
        outcome: "quarantined",
        contentFingerprint: artifact.contentFingerprint,
        rulesetFingerprint: artifact.record.ruleVersion,
        observedAt: artifact.observedAt,
      });
    });
  }

  public persistSnapshotQuarantine(record: QuarantineRecord): void {
    if (record.attemptedIdentity !== null) {
      throw new Error("Fed snapshot quarantine cannot carry artifact identity");
    }
    this.insertQuarantineRecord(record);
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
         last_error_classification = CASE
           WHEN excluded.attempt_count >= dead_letter_jobs.attempt_count
           THEN excluded.last_error_classification
           ELSE dead_letter_jobs.last_error_classification END,
         trace_id = CASE
           WHEN excluded.attempt_count >= dead_letter_jobs.attempt_count
           THEN excluded.trace_id ELSE dead_letter_jobs.trace_id END,
         failed_at = max(dead_letter_jobs.failed_at, excluded.failed_at)`,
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

  public findQuarantineRecord(id: string): QuarantineRecord | null {
    const row = this.database.get<QuarantineRow>(
      `SELECT * FROM quarantine_records WHERE quarantine_record_id = ?`,
      [id],
    );
    return row === undefined ? null : mapQuarantine(row);
  }

  public findDeadLetterJob(id: string): DeadLetterJob | null {
    const row = this.database.get<DeadLetterRow>(
      `SELECT * FROM dead_letter_jobs WHERE dead_letter_job_id = ?`,
      [id],
    );
    return row === undefined ? null : mapDeadLetter(row);
  }

  public transitionReplayState(
    kind: "quarantine" | "dead_letter" | "filter",
    id: string,
    from: ReplayState,
    to: ReplayState,
  ): boolean {
    const targets = {
      quarantine: ["quarantine_records", "quarantine_record_id"],
      dead_letter: ["dead_letter_jobs", "dead_letter_job_id"],
      filter: ["fed_filter_decisions", "filter_decision_id"],
    } as const;
    const [table, column] = targets[kind];
    return (
      this.database.run(
        `UPDATE ${table} SET replay_state = ? WHERE ${column} = ? AND replay_state = ?`,
        [to, id, from],
      ).changes === 1
    );
  }

  private insertSourceItem(item: SourceItem, firstSeenAt: UtcTimestamp): void {
    this.database.run(
      `INSERT INTO source_items
        (source_item_id, source_id, delivery_source_references,
         provider_item_identifiers, canonical_external_id, source_url,
         published_at, published_at_precision, published_at_timezone,
         publication_time_origin, updated_at, updated_at_precision,
         updated_at_timezone, updated_time_origin, effective_at,
         effective_at_precision, effective_at_timezone, effective_time_origin,
         first_seen_at, retrieved_at, original_language, headline,
         headline_origin, excerpt, author, correction_state,
         rights_policy_snapshot_id, content_fingerprint,
         canonical_url_fingerprint, processing_state, current_version_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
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
         original_language, headline, headline_origin, excerpt, author,
         correction_state, content_fingerprint)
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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(observation_id) DO NOTHING`,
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

  private insertFedMetadata(
    artifact: AcceptedFedArtifact,
    receipt: FedDiscoveryReceipt,
  ): void {
    const metadata = artifact.fedMetadata;
    const meeting = metadata.meetingMetadata;
    const officialIdentifier = metadata.officialIdentifiers[0] ?? null;
    this.database.run(
      `INSERT INTO fed_artifact_metadata
        (fed_artifact_metadata_id, source_item_version_id, source_id,
         artifact_external_key, identity_basis, identity_resolution_version,
         identity_resolution_fingerprint, official_identifier_namespace,
         official_identifier_value, official_identifier_origin,
         official_identifier_policy_version, artifact_type, meeting_key,
         meeting_start_date, meeting_end_date, meeting_type,
         official_artifact_discriminator, meeting_metadata_origin,
         official_category, publication_evidence, update_evidence,
         raw_metadata_references, delivery_endpoint_id, discovery_strategy,
         connector_version, rights_policy_snapshot_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?)`,
      [
        stableId("fedm", artifact.sourceItemVersion.sourceItemVersionId),
        artifact.sourceItemVersion.sourceItemVersionId,
        artifact.sourceItem.sourceId,
        metadata.artifactExternalKey,
        metadata.identityBasis,
        metadata.identityResolutionVersion,
        receipt.identityResolutionFingerprint,
        officialIdentifier?.namespace ?? null,
        officialIdentifier?.value ?? null,
        officialIdentifier?.origin ?? null,
        officialIdentifier?.stabilityPolicyVersion ?? null,
        metadata.artifactType,
        meeting?.meetingKey ?? null,
        meeting?.startDate ?? null,
        meeting?.endDate ?? null,
        meeting?.meetingType ?? null,
        meeting?.officialArtifactDiscriminator ?? null,
        meeting?.origin ?? null,
        metadata.officialCategory,
        JSON.stringify(metadata.publicationEvidence),
        JSON.stringify(metadata.updateEvidence),
        JSON.stringify(metadata.rawMetadataReferences),
        metadata.deliveryEndpointId,
        metadata.discoveryStrategy,
        metadata.connectorVersion,
        metadata.rightsPolicySnapshotId,
      ],
    );
  }

  private insertRepresentations(artifact: AcceptedFedArtifact): void {
    for (const representation of artifact.representations) {
      this.database.run(
        `INSERT INTO fed_artifact_representations
          (representation_id, source_item_version_id, official_url, format,
           media_type, representation_role, relationship_origin,
           discovered_via, retrieval_policy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          stableId(
            "fedr",
            `${artifact.sourceItemVersion.sourceItemVersionId}|${representation.url}`,
          ),
          artifact.sourceItemVersion.sourceItemVersionId,
          representation.url,
          representation.format,
          representation.mediaType,
          representation.role,
          representation.relationshipOrigin,
          representation.discoveredVia,
          representation.retrievalPolicy,
        ],
      );
    }
  }

  private insertEntityEvidence(artifact: AcceptedFedArtifact): void {
    for (const evidence of artifact.entityEvidence) {
      this.database.run(
        `INSERT INTO entity_evidence
          (entity_evidence_id, source_item_id, source_item_version_id,
           evidence_kind, namespace, value, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          stableId(
            "fede",
            `${artifact.sourceItem.sourceItemId}|${artifact.sourceItemVersion.sourceItemVersionId}|${evidence.kind}|${evidence.namespace}|${evidence.value}`,
          ),
          artifact.sourceItem.sourceItemId,
          artifact.sourceItemVersion.sourceItemVersionId,
          evidence.kind,
          evidence.namespace,
          evidence.value,
          evidence.label ?? null,
          artifact.sourceItemVersion.createdAt,
        ],
      );
    }
  }

  private upsertLedger(
    artifact: AcceptedFedArtifact,
    receipt: FedDiscoveryReceipt,
    outcome: "accepted" | "unchanged" | "versioned",
    sourceItemId: string,
  ): void {
    this.database.run(
      `INSERT INTO fed_artifact_ledger
        (source_id, artifact_external_key, latest_outcome, source_item_id,
         content_fingerprint, ruleset_fingerprint, first_observed_at,
         last_observed_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT(source_id, artifact_external_key) DO UPDATE SET
         latest_outcome = excluded.latest_outcome,
         source_item_id = excluded.source_item_id,
         content_fingerprint = excluded.content_fingerprint,
         first_observed_at = min(fed_artifact_ledger.first_observed_at,
                                 excluded.first_observed_at),
         last_observed_at = max(fed_artifact_ledger.last_observed_at,
                                excluded.last_observed_at)`,
      [
        artifact.sourceItem.sourceId,
        artifact.fedMetadata.artifactExternalKey,
        outcome,
        sourceItemId,
        artifact.sourceItem.contentFingerprint,
        receipt.firstObservedAt,
        artifact.sourceItem.retrievedAt,
      ],
    );
  }

  private upsertNoncanonicalLedger(input: {
    readonly receipt: FedDiscoveryReceipt;
    readonly outcome: "filtered_other_announcement" | "quarantined";
    readonly contentFingerprint: string;
    readonly rulesetFingerprint: string | null;
    readonly observedAt: UtcTimestamp;
  }): void {
    this.database.run(
      `INSERT INTO fed_artifact_ledger
        (source_id, artifact_external_key, latest_outcome, source_item_id,
         content_fingerprint, ruleset_fingerprint, first_observed_at,
         last_observed_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?)
       ON CONFLICT(source_id, artifact_external_key) DO UPDATE SET
         latest_outcome = excluded.latest_outcome,
         content_fingerprint = excluded.content_fingerprint,
         ruleset_fingerprint = excluded.ruleset_fingerprint,
         first_observed_at = min(fed_artifact_ledger.first_observed_at,
                                 excluded.first_observed_at),
         last_observed_at = max(fed_artifact_ledger.last_observed_at,
                                excluded.last_observed_at)`,
      [
        input.receipt.sourceId,
        input.receipt.artifactExternalKey,
        input.outcome,
        input.contentFingerprint,
        input.rulesetFingerprint,
        input.receipt.firstObservedAt,
        input.observedAt,
      ],
    );
  }

  private insertQuarantineRecord(record: QuarantineRecord): void {
    this.database.run(
      `INSERT INTO quarantine_records
        (quarantine_record_id, source_id, delivery_endpoint_id,
         attempted_identity, reason_codes, classification,
         safe_diagnostic_reference, connector_version, rule_version,
         first_observed_at, quarantined_at, attempt_count, replay_state,
         retrieval_run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(quarantine_record_id) DO UPDATE SET
         attempt_count = max(quarantine_records.attempt_count, excluded.attempt_count),
         quarantined_at = max(quarantine_records.quarantined_at, excluded.quarantined_at)`,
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

  private reconcileSourceItem(
    item: SourceItem,
    firstSeenAt: UtcTimestamp,
  ): void {
    this.database.run(
      `UPDATE source_items SET
         first_seen_at = min(first_seen_at, ?),
         retrieved_at = max(retrieved_at, ?)
       WHERE source_item_id = ?`,
      [firstSeenAt, item.retrievedAt, item.sourceItemId],
    );
  }

  private updateCurrentSourceItem(
    item: SourceItem,
    firstSeenAt: UtcTimestamp,
  ): void {
    this.database.run(
      `UPDATE source_items SET
         delivery_source_references = ?, provider_item_identifiers = ?,
         source_url = ?, published_at = ?, published_at_precision = ?,
         published_at_timezone = ?, publication_time_origin = ?,
         updated_at = ?, updated_at_precision = ?, updated_at_timezone = ?,
         updated_time_origin = ?, effective_at = ?, effective_at_precision = ?,
         effective_at_timezone = ?, effective_time_origin = ?,
         first_seen_at = min(first_seen_at, ?), retrieved_at = max(retrieved_at, ?),
         original_language = ?, headline = ?, headline_origin = ?, excerpt = ?,
         author = ?, correction_state = ?, rights_policy_snapshot_id = ?,
         content_fingerprint = ?, canonical_url_fingerprint = ?,
         processing_state = 'accepted', current_version_id = ?
       WHERE source_item_id = ?`,
      [
        JSON.stringify(item.deliverySourceReferences),
        JSON.stringify(item.providerItemIdentifiers),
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
        item.currentVersionId,
        item.sourceItemId,
      ],
    );
  }
}

function mapReceipt(row: FedDiscoveryReceiptRow): FedDiscoveryReceipt {
  return {
    receiptId: row.receipt_id,
    sourceId: row.source_id,
    artifactExternalKey: row.artifact_external_key,
    identityBasis: row.identity_basis,
    identityResolutionVersion: row.identity_resolution_version,
    identityResolutionFingerprint: row.identity_resolution_fingerprint,
    firstObservedAt: row.first_observed_at,
  };
}

function mapFilterDecision(row: FedFilterDecisionRow): StoredFedFilterDecision {
  return {
    filterDecisionId: row.filter_decision_id,
    sourceId: row.source_id,
    artifactExternalKey: row.artifact_external_key,
    scopeKey: row.scope_key,
    officialUrl: row.official_url,
    publicationEvidence: JSON.parse(
      row.publication_evidence,
    ) as StoredFedFilterDecision["publicationEvidence"],
    identityEvidence: JSON.parse(
      row.identity_evidence,
    ) as StoredFedFilterDecision["identityEvidence"],
    filterReason: row.filter_reason,
    rulesetVersion: row.ruleset_version,
    rulesetFingerprint: row.ruleset_fingerprint,
    configurationFingerprint: row.configuration_fingerprint,
    rawMetadataReference: row.raw_metadata_reference,
    firstObservedAt: row.first_observed_at,
    lastObservedAt: row.last_observed_at,
    replayState: row.replay_state,
  };
}

function mapQuarantine(row: QuarantineRow): QuarantineRecord {
  return {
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

function mapDeadLetter(row: DeadLetterRow): DeadLetterJob {
  return {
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

function assertResolvedStableKey(
  key: ResolvedFedArtifactExternalKey,
  basis: FedIdentityBasis,
): void {
  const patterns: Record<FedIdentityBasis, RegExp> = {
    fomc_meeting_artifact:
      /^fed:fomc:[A-Za-z0-9._-]+:[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?$/u,
    official_identifier: /^fed:official:[A-Za-z0-9._-]+:[a-f0-9]{64}$/u,
    canonical_url_fallback: /^fed:url:[a-f0-9]{64}$/u,
  };
  if (!patterns[basis].test(key)) {
    throw new Error("Expected a resolved stable Federal Reserve artifact key");
  }
}

function validateAcceptedArtifact(artifact: AcceptedFedArtifact): void {
  const key = artifact.receiptCandidate.artifactExternalKey;
  if (
    artifact.sourceItem.sourceId !== artifact.receiptCandidate.sourceId ||
    artifact.sourceItem.canonicalExternalId !== key ||
    artifact.fedMetadata.artifactExternalKey !== key ||
    artifact.fedMetadata.identityBasis !==
      artifact.receiptCandidate.identityBasis ||
    artifact.sourceItemVersion.sourceItemId !==
      artifact.sourceItem.sourceItemId ||
    artifact.observation.sourceItemId !== artifact.sourceItem.sourceItemId ||
    artifact.observation.sourceItemVersionId !==
      artifact.sourceItemVersion.sourceItemVersionId
  ) {
    throw new Error("Federal Reserve accepted persistence evidence mismatch");
  }
}

function validateFilteredArtifact(artifact: FilteredFedOtherArtifact): void {
  if (
    artifact.decision.sourceId !== artifact.receiptCandidate.sourceId ||
    artifact.decision.artifactExternalKey !==
      artifact.receiptCandidate.artifactExternalKey
  ) {
    throw new Error("Federal Reserve filtered persistence evidence mismatch");
  }
}

function validateQuarantinedArtifact(artifact: QuarantinedFedArtifact): void {
  if (
    artifact.record.sourceId !== artifact.receiptCandidate.sourceId ||
    artifact.record.attemptedIdentity?.canonicalExternalId !==
      artifact.receiptCandidate.artifactExternalKey
  ) {
    throw new Error("Federal Reserve quarantine persistence evidence mismatch");
  }
}

function flattenTime(
  time: SourceItem["publishedAt"],
): readonly [string | null, string | null, string | null, string | null] {
  return time === null
    ? [null, null, null, null]
    : [time.value, time.precision, time.timezone, time.origin];
}

function stableId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex")}`;
}
