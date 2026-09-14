import { createHash } from "node:crypto";

import type {
  Clock,
  DeadLetterJob,
  ProvenancedTimestamp,
  QuarantineRecord,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";
import type {
  AcceptedFedArtifact,
  FedAcceptedPersistenceResult,
  FedDiscoveryReceiptCandidate,
  FedDiscoveryReceiptKey,
  FilteredFedOtherArtifact,
  QuarantinedFedArtifact,
} from "../../../../infrastructure/src/sqlite/fed-ingestion-store.js";
import {
  FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
  type FedFilteredNonpublishableContainerAuditDecision,
  type FedPollRunEvidenceEnvelope,
} from "../../../../infrastructure/src/sqlite/fed-scheduler-store.js";
import type { FedHttpResult, FedRetrieveRequest } from "./client.js";
import type {
  DiscoverFedSnapshotInput,
  FedDiscoverySnapshot,
} from "./discovery.js";
import { evaluateFedOtherAnnouncement } from "./governance.js";
import { mapFedArtifact } from "./mapper.js";
import type { FedOtherRuleset, FedScopeDefinition } from "./config.js";
import type { FedScopeClaimResult } from "./scheduler.js";
import type {
  FedDiscoveredArtifact,
  FedResolvedArtifact,
  FedScopeKey,
} from "./types.js";

export interface FedPollerConfig {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly connectorVersion: string;
  readonly rightsPolicySnapshotId: string;
  readonly bootstrapLookbackDays: number;
  readonly configurationFingerprint: string;
  readonly otherAnnouncementsRuleset: FedOtherRuleset;
  readonly scopes: readonly FedScopeDefinition[];
}

export interface FedPollerScheduler {
  claimScope(scopeKey: FedScopeKey, workerId: string): FedScopeClaimResult;
  validators(scopeKey: FedScopeKey): {
    readonly etag: string | null;
    readonly lastModified: string | null;
  };
  complete(
    claim: Extract<FedScopeClaimResult, { readonly kind: "claimed" }>["claim"],
    input: {
      readonly pollRunId: string;
      readonly deliveryEndpointId: string;
      readonly discoveryStrategy: string;
      readonly startedAt: UtcTimestamp;
      readonly completedAt: UtcTimestamp;
      readonly httpStatus: 200 | 304;
      readonly etag: string | null;
      readonly lastModified: string | null;
      readonly cursorVersion: number;
      readonly cursorPayload: Readonly<Record<string, unknown>>;
      readonly pollRunEvidence: FedPollRunEvidenceEnvelope;
      readonly connectorVersion: string;
    },
  ): void;
  endpointIncident(
    claim: Extract<FedScopeClaimResult, { readonly kind: "claimed" }>["claim"],
  ): void;
  deadLetter(
    claim: Extract<FedScopeClaimResult, { readonly kind: "claimed" }>["claim"],
  ): void;
  release(
    claim: Extract<FedScopeClaimResult, { readonly kind: "claimed" }>["claim"],
  ): void;
}

export interface FedPollerClient {
  retrieve(request: FedRetrieveRequest): Promise<FedHttpResult>;
}

export interface FedPollerDiscovery {
  discover(input: DiscoverFedSnapshotInput): Promise<FedDiscoverySnapshot>;
}

export interface FedPollerIngestion {
  findCurrentPublishedAt(
    key: FedDiscoveryReceiptKey,
  ): ProvenancedTimestamp | null;
  persistAcceptedArtifact(
    artifact: AcceptedFedArtifact,
  ): FedAcceptedPersistenceResult;
  persistFilteredOtherAnnouncement(artifact: FilteredFedOtherArtifact): unknown;
  persistArtifactQuarantine(artifact: QuarantinedFedArtifact): void;
  persistSnapshotQuarantine(record: QuarantineRecord): void;
  persistDeadLetter(job: DeadLetterJob): void;
}

export interface FederalReservePollerOptions {
  readonly config: FedPollerConfig;
  readonly scheduler: FedPollerScheduler;
  readonly client: FedPollerClient;
  readonly discovery: FedPollerDiscovery;
  readonly ingestion: FedPollerIngestion;
  readonly clock: Clock;
  readonly idFactory: (kind: string, evidence: string) => string;
  readonly peerDiscoveries?: (
    scopeKey: FedScopeKey,
  ) => readonly FedDiscoveredArtifact[];
  readonly afterDurableOutcome?: (count: number) => void;
}

export interface FedPollCounts {
  readonly accepted: number;
  readonly unchanged: number;
  readonly versioned: number;
  readonly filtered: number;
  readonly quarantined: number;
}

export type FedPollResult =
  | { readonly kind: "completed"; readonly counts: FedPollCounts }
  | { readonly kind: "completed_not_modified" }
  | { readonly kind: "endpoint_incident" }
  | { readonly kind: "circuit_open" }
  | { readonly kind: "dead_letter" }
  | { readonly kind: "snapshot_quarantined" }
  | {
      readonly kind: "not_claimed";
      readonly reason: FedScopeClaimResult["kind"];
    };

/** The single Fed Step 4.2 production polling path. */
export class FederalReservePoller {
  public constructor(private readonly options: FederalReservePollerOptions) {}

  public async pollScope(
    scopeKey: FedScopeKey,
    workerId: string,
  ): Promise<FedPollResult> {
    const scope = this.options.config.scopes.find(
      (candidate) => candidate.scopeKey === scopeKey && candidate.enabled,
    );
    if (scope === undefined)
      return { kind: "not_claimed", reason: "no_due_scope" };
    const claimed = this.options.scheduler.claimScope(scopeKey, workerId);
    if (claimed.kind !== "claimed") {
      return {
        kind: "not_claimed",
        reason: claimed.kind,
      };
    }
    const { claim } = claimed;
    const startedAt = this.options.clock.now();
    const pollRunId = this.options.idFactory(
      "fed-poll",
      `${scopeKey}|${startedAt}`,
    );
    const endpointKind = scopeKey === "fomc_calendar" ? "calendar" : "rss";
    const response = await this.options.client.retrieve({
      scopeKey,
      endpointKind,
      url: scope.endpoint,
      validators: this.options.scheduler.validators(scopeKey),
    });
    if (response.kind === "not_modified") {
      this.complete(
        claim,
        scope,
        pollRunId,
        startedAt,
        response,
        {
          notModified: true,
          durableOutcomeCount: 0,
        },
        pollRunEvidence(mutableCounts(), []),
      );
      return { kind: "completed_not_modified" };
    }
    if (response.kind === "endpoint_incident") {
      this.options.scheduler.endpointIncident(claim);
      return { kind: "endpoint_incident" };
    }
    if (response.kind === "circuit_open") {
      this.options.scheduler.release(claim);
      return { kind: "circuit_open" };
    }
    if (response.kind === "dead_letter") {
      this.options.ingestion.persistDeadLetter(
        deadLetter(this.options, scopeKey, pollRunId, response),
      );
      this.options.scheduler.deadLetter(claim);
      return { kind: "dead_letter" };
    }
    if (response.kind !== "success") {
      this.options.ingestion.persistSnapshotQuarantine(
        snapshotQuarantine(
          this.options,
          scopeKey,
          pollRunId,
          response.kind === "snapshot_invalid"
            ? [`FED_${response.reason.toUpperCase()}`]
            : ["FED_TERMINAL_SCOPE_RETRIEVAL_INCIDENT"],
        ),
      );
      this.options.scheduler.release(claim);
      return { kind: "snapshot_quarantined" };
    }

    const discovery = await this.options.discovery.discover({
      sourceId: this.options.config.sourceId,
      deliveryEndpointId: `${this.options.config.deliveryEndpointId}:${scopeKey}`,
      discoveryStrategy:
        scopeKey === "fomc_calendar" ? "fomc_calendar" : "fed_rss",
      scopeKey,
      endpoint: scope.endpoint,
      body: new TextDecoder().decode(response.body),
      observedAt: response.receivedAt,
      retrievedAt: response.receivedAt,
      asOf: this.options.clock.now(),
      currentYear: new Date(this.options.clock.now()).getUTCFullYear(),
      bootstrapLookbackDays: this.options.config.bootstrapLookbackDays,
      peerDiscoveries: this.options.peerDiscoveries?.(scopeKey) ?? [],
      currentPublication: (artifact) =>
        this.options.ingestion.findCurrentPublishedAt({
          sourceId: artifact.sourceId,
          artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
        }),
    });
    if (discovery.kind === "snapshot_corrupt") {
      this.options.ingestion.persistSnapshotQuarantine(
        snapshotQuarantine(
          this.options,
          scopeKey,
          pollRunId,
          discovery.reasonCodes,
        ),
      );
      this.options.scheduler.release(claim);
      return { kind: "snapshot_quarantined" };
    }

    const counts = mutableCounts();
    const auditDecisions: FedFilteredNonpublishableContainerAuditDecision[] =
      [];
    let durableOutcomeCount = 0;
    let outsideBootstrapCount = 0;
    for (const malformed of discovery.malformedEntries) {
      this.options.ingestion.persistSnapshotQuarantine(
        itemQuarantineWithoutIdentity(
          this.options,
          scopeKey,
          malformed.safeEntryFingerprint,
          malformed.reasonCodes,
          response.receivedAt,
        ),
      );
      counts.quarantined += 1;
      durableOutcomeCount += 1;
      this.options.afterDurableOutcome?.(durableOutcomeCount);
    }
    for (const outcome of discovery.outcomes) {
      if (outcome.kind === "filtered_nonpublishable_container") {
        auditDecisions.push(outcome.decision);
        counts.filtered += 1;
      } else if (outcome.kind === "quarantine") {
        this.persistQuarantine(scopeKey, outcome, response.receivedAt);
        counts.quarantined += 1;
      } else if (outcome.eligibility.kind === "outside_bootstrap") {
        outsideBootstrapCount += 1;
      } else {
        const result = this.persistResolved(scopeKey, outcome);
        counts[result] += 1;
      }
      durableOutcomeCount += 1;
      this.options.afterDurableOutcome?.(durableOutcomeCount);
    }
    this.complete(
      claim,
      scope,
      pollRunId,
      startedAt,
      response,
      {
        responseFingerprint: discovery.responseFingerprint,
        durableOutcomeCount,
        outOfBoundsCount: discovery.outOfBoundsCount,
        outsideBootstrapCount,
        counts,
      },
      pollRunEvidence(counts, auditDecisions),
    );
    return { kind: "completed", counts };
  }

  private persistResolved(
    scopeKey: FedScopeKey,
    outcome: Extract<
      FedDiscoverySnapshot,
      { readonly kind: "enumerated" }
    >["outcomes"][number] & { readonly kind: "resolved" },
  ): "accepted" | "unchanged" | "versioned" | "filtered" | "quarantined" {
    const candidate = receiptCandidate(this.options, outcome.artifact);
    const mapped = mapFedArtifact({
      artifact: outcome.artifact,
      publication: outcome.publication,
      update: outcome.update,
      discoveryReceipt: candidate,
      rightsPolicySnapshotId: this.options.config.rightsPolicySnapshotId,
      connectorVersion: this.options.config.connectorVersion,
    });
    if (mapped.kind === "quarantine") {
      this.persistResolvedQuarantine(
        scopeKey,
        outcome.artifact,
        mapped.reasonCodes,
        outcome.artifact.retrievedAt,
      );
      return "quarantined";
    }
    if (scopeKey === "press_other") {
      const governance = evaluateFedOtherAnnouncement({
        artifact: outcome.artifact,
        evidence: {
          releaseSeries: null,
          officialCategory: outcome.artifact.rssCategory,
          officialTitle:
            outcome.artifact.headlineEvidence.kind === "present"
              ? outcome.artifact.headlineEvidence.value
              : null,
          officialSourcePath: new URL(mapped.sourceItem.sourceUrl).pathname,
        },
        ruleset: this.options.config.otherAnnouncementsRuleset,
        configurationFingerprint: this.options.config.configurationFingerprint,
      });
      if (governance.kind === "filtered_other_announcement") {
        this.options.ingestion.persistFilteredOtherAnnouncement({
          receiptCandidate: candidate,
          decision: governance,
          contentFingerprint: mapped.sourceItem.contentFingerprint,
          observedAt: outcome.artifact.observedAt,
        });
        return "filtered";
      }
    }
    return this.options.ingestion.persistAcceptedArtifact({
      receiptCandidate: candidate,
      sourceItem: mapped.sourceItem,
      sourceItemVersion: mapped.sourceItemVersion,
      observation: mapped.observation,
      entityEvidence: mapped.entityEvidence,
      fedMetadata: mapped.fedMetadata,
      representations: mapped.representations,
    }).decision;
  }

  private persistQuarantine(
    scopeKey: FedScopeKey,
    outcome: Extract<
      FedDiscoverySnapshot,
      { readonly kind: "enumerated" }
    >["outcomes"][number] & { readonly kind: "quarantine" },
    at: UtcTimestamp,
  ): void {
    if (outcome.artifact === null) {
      this.options.ingestion.persistSnapshotQuarantine(
        itemQuarantineWithoutIdentity(
          this.options,
          scopeKey,
          outcome.safeDiagnosticReference ??
            fingerprint(outcome.rawMetadataReferences),
          outcome.reasonCodes,
          at,
        ),
      );
      return;
    }
    this.persistResolvedQuarantine(
      scopeKey,
      outcome.artifact,
      outcome.reasonCodes,
      at,
      outcome.safeDiagnosticReference,
    );
  }

  private persistResolvedQuarantine(
    scopeKey: FedScopeKey,
    artifact: FedResolvedArtifact,
    reasonCodes: readonly string[],
    at: UtcTimestamp,
    safeDiagnosticReference: string | null = null,
  ): void {
    const candidate = receiptCandidate(this.options, artifact);
    this.options.ingestion.persistArtifactQuarantine({
      receiptCandidate: candidate,
      record: quarantineRecord(
        this.options,
        scopeKey,
        artifact.resolvedIdentity.artifactExternalKey,
        safeDiagnosticReference ?? fingerprint(artifact.rawMetadataReferences),
        reasonCodes,
        artifact.observedAt,
        at,
      ),
      contentFingerprint: fingerprint({
        reasonCodes,
        artifact: artifact.resolvedIdentity,
      }),
      observedAt: artifact.observedAt,
    });
  }

  private complete(
    claim: Extract<FedScopeClaimResult, { readonly kind: "claimed" }>["claim"],
    scope: FedScopeDefinition,
    pollRunId: string,
    startedAt: UtcTimestamp,
    response: Extract<
      FedHttpResult,
      { readonly kind: "success" | "not_modified" }
    >,
    cursorPayload: Readonly<Record<string, unknown>>,
    pollRunEvidenceEnvelope: FedPollRunEvidenceEnvelope,
  ): void {
    this.options.scheduler.complete(claim, {
      pollRunId,
      deliveryEndpointId: `${this.options.config.deliveryEndpointId}:${scope.scopeKey}`,
      discoveryStrategy:
        scope.scopeKey === "fomc_calendar" ? "fomc_calendar" : "fed_rss",
      startedAt,
      completedAt: this.options.clock.now(),
      httpStatus: response.status,
      etag: response.etag,
      lastModified: response.lastModified,
      cursorVersion: 1,
      cursorPayload,
      pollRunEvidence: pollRunEvidenceEnvelope,
      connectorVersion: this.options.config.connectorVersion,
    });
  }
}

function receiptCandidate(
  options: FederalReservePollerOptions,
  artifact: FedResolvedArtifact,
): FedDiscoveryReceiptCandidate {
  const identity = artifact.resolvedIdentity;
  return {
    receiptId: options.idFactory("fed-receipt", identity.artifactExternalKey),
    sourceId: artifact.sourceId,
    artifactExternalKey: identity.artifactExternalKey,
    identityBasis: identity.identityBasis,
    identityResolutionVersion: identity.resolutionRuleVersion,
    identityResolutionFingerprint: fingerprint(identity),
    firstObservedAt: artifact.observedAt,
  };
}

function mutableCounts(): {
  accepted: number;
  unchanged: number;
  versioned: number;
  filtered: number;
  quarantined: number;
} {
  return {
    accepted: 0,
    unchanged: 0,
    versioned: 0,
    filtered: 0,
    quarantined: 0,
  };
}

function pollRunEvidence(
  counts: FedPollCounts,
  auditDecisions: readonly FedFilteredNonpublishableContainerAuditDecision[],
): FedPollRunEvidenceEnvelope {
  return {
    schemaVersion: FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
    outcomeCounts: { ...counts },
    auditDecisions,
  };
}

function snapshotQuarantine(
  options: FederalReservePollerOptions,
  scopeKey: FedScopeKey,
  pollRunId: string,
  reasonCodes: readonly string[],
): QuarantineRecord {
  const at = options.clock.now();
  return quarantineRecord(
    options,
    scopeKey,
    null,
    `fed:snapshot:${pollRunId}`,
    reasonCodes,
    null,
    at,
  );
}

function itemQuarantineWithoutIdentity(
  options: FederalReservePollerOptions,
  scopeKey: FedScopeKey,
  safeReference: string,
  reasonCodes: readonly string[],
  at: UtcTimestamp,
): QuarantineRecord {
  return quarantineRecord(
    options,
    scopeKey,
    null,
    `raw:fed:${scopeKey}:${safeReference}`,
    reasonCodes,
    at,
    at,
  );
}

function quarantineRecord(
  options: FederalReservePollerOptions,
  scopeKey: FedScopeKey,
  canonicalExternalId: string | null,
  safeReference: string,
  reasonCodes: readonly string[],
  firstObservedAt: UtcTimestamp | null,
  quarantinedAt: UtcTimestamp,
): QuarantineRecord {
  return {
    quarantineRecordId: options.idFactory(
      "fed-quarantine",
      `${scopeKey}|${canonicalExternalId ?? safeReference}|${reasonCodes.join(",")}`,
    ),
    sourceId: options.config.sourceId,
    deliveryEndpointId: `${options.config.deliveryEndpointId}:${scopeKey}`,
    attemptedIdentity:
      canonicalExternalId === null
        ? null
        : { sourceId: options.config.sourceId, scopeKey, canonicalExternalId },
    reasonCodes,
    classification: "schema",
    safeDiagnosticReference: safeReference,
    connectorVersion: options.config.connectorVersion,
    ruleVersion: "fed-validation-v1",
    firstObservedAt,
    quarantinedAt,
    attemptCount: 1,
    replayState: "available",
  };
}

function deadLetter(
  options: FederalReservePollerOptions,
  scopeKey: FedScopeKey,
  pollRunId: string,
  response: Extract<FedHttpResult, { readonly kind: "dead_letter" }>,
): DeadLetterJob {
  return {
    deadLetterJobId: options.idFactory("fed-dead-letter", pollRunId),
    sourceId: options.config.sourceId,
    deliveryEndpointId: `${options.config.deliveryEndpointId}:${scopeKey}`,
    jobType: "fed_scope_snapshot",
    idempotencyKey: `fed:${scopeKey}:${pollRunId}`,
    checkpointReference: null,
    attemptCount: response.attempts,
    lastErrorClassification:
      response.lastClassification === "rate_limit" ? "rate_limit" : "transient",
    traceId: pollRunId,
    failedAt: options.clock.now(),
    replayState: "available",
  };
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
