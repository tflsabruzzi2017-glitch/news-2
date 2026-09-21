import type {
  Clock,
  DeadLetterJob,
  QuarantineRecord,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";
import type { SqliteBlsIngestionStore } from "../../../../infrastructure/src/sqlite/bls-ingestion-store.js";
import type {
  SqliteBlsSchedulerStore,
  BlsScopeClaim,
} from "../../../../infrastructure/src/sqlite/bls-scheduler-store.js";

import { parseBlsAtomSnapshot } from "./atom-parser.js";
import {
  parseBlsIcsSchedule,
  parseBlsProgramSchedule,
  parseBlsReleaseCalendarPage,
} from "./calendar.js";
import type { BlsClient, BlsScopeKey } from "./client.js";
import type { BlsConnectorConfig, BlsScopeDefinition } from "./config.js";
import { resolveBlsIdentity } from "./identity.js";
import { mapBlsCanonicalCandidate } from "./mapper.js";
import { parseBlsReleasePage } from "./page-parser.js";
import {
  isBlsBootstrapEligible,
  resolveBlsPublication,
} from "./publication.js";
import { BLS_ALLOWLIST_VERSION } from "./classifier.js";
import { hash } from "./shared.js";
import { targetIntervalForBlsScope } from "./scheduler.js";
import type {
  BlsAuditDecision,
  BlsPollOutcomeCounts,
} from "./poll-evidence.js";
import type { BlsProgramKey, BlsResolvedArtifact } from "./types.js";

export interface BlsPollerOptions {
  readonly config: BlsConnectorConfig;
  readonly client: BlsClient;
  readonly scheduler: SqliteBlsSchedulerStore;
  readonly ingestion: SqliteBlsIngestionStore;
  readonly clock: Clock;
  readonly idFactory: (prefix: string, value: string) => string;
  readonly leaseDurationMs?: number;
  readonly afterDurableOutcome?: (count: number) => void;
}

export type BlsPollResult =
  | { readonly kind: "completed"; readonly counts: BlsPollOutcomeCounts }
  | { readonly kind: "completed_not_modified" }
  | { readonly kind: "not_claimed" }
  | { readonly kind: "source_incident" }
  | { readonly kind: "access_blocked" }
  | { readonly kind: "dead_letter" }
  | { readonly kind: "snapshot_quarantined" };

export class BlsPoller {
  public constructor(private readonly options: BlsPollerOptions) {}

  public async pollScope(
    scopeKey: BlsScopeKey,
    workerId: string,
  ): Promise<BlsPollResult> {
    const scope = this.options.config.scopes.find(
      (value) => value.scopeKey === scopeKey && value.enabled,
    );
    if (scope === undefined) return { kind: "not_claimed" };
    const startedAt = this.options.clock.now();
    const claim: BlsScopeClaim = {
      sourceId: this.options.config.sourceId,
      scopeKey,
      leaseOwner: workerId,
    };
    if (
      !this.options.scheduler.acquireLease({
        ...claim,
        now: startedAt,
        expiresAt: new Date(
          Date.parse(startedAt) + (this.options.leaseDurationMs ?? 120_000),
        ).toISOString(),
      })
    )
      return { kind: "not_claimed" };
    const pollRunId = this.options.idFactory(
      "bls-poll",
      `${scopeKey}|${startedAt}`,
    );
    const response = await this.options.client.retrieve({
      scopeKey,
      endpointRole: "required_discovery",
      url: scope.endpoint,
      validators: this.options.scheduler.validators(claim),
    });
    if (response.kind === "not_modified") {
      this.complete(
        claim,
        scope,
        pollRunId,
        startedAt,
        response,
        { notModified: true },
        zeroCounts(),
        [],
      );
      return { kind: "completed_not_modified" };
    }
    if (response.kind === "access_blocked") {
      this.options.scheduler.releaseLease(claim);
      return { kind: "access_blocked" };
    }
    if (response.kind === "source_incident") {
      this.options.scheduler.recordEndpointIncident(
        claim,
        this.options.clock.now(),
      );
      return { kind: "source_incident" };
    }
    if (response.kind === "dead_letter") {
      this.options.ingestion.persistDeadLetter(
        deadLetter(
          this.options,
          scope,
          pollRunId,
          response.attempts,
          response.lastClassification,
        ),
      );
      this.options.scheduler.recordDeadLetter(
        claim,
        this.options.clock.now(),
        new Date(
          Date.parse(this.options.clock.now()) +
            targetInterval(scopeKey) * 1000,
        ).toISOString(),
      );
      return { kind: "dead_letter" };
    }
    if (response.kind !== "success") {
      const reason =
        response.kind === "terminal_incident" ? response.reason : response.kind;
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          pollRunId,
          null,
          [`BLS_${reason.toUpperCase()}`],
          this.options.clock.now(),
        ),
      );
      this.options.scheduler.releaseLease(claim);
      return { kind: "snapshot_quarantined" };
    }
    if (scope.accessMethod !== "atom")
      return this.pollCalendar(claim, scope, pollRunId, startedAt, response);
    return this.pollAtom(claim, scope, pollRunId, startedAt, response);
  }

  private async pollAtom(
    claim: BlsScopeClaim,
    scope: BlsScopeDefinition,
    pollRunId: string,
    startedAt: UtcTimestamp,
    response: Extract<
      Awaited<ReturnType<BlsClient["retrieve"]>>,
      { kind: "success" }
    >,
  ): Promise<BlsPollResult> {
    const program = scope.scopeKey.slice(4) as BlsProgramKey;
    const parsed = parseBlsAtomSnapshot(
      new TextDecoder().decode(response.body),
      {
        sourceId: this.options.config.sourceId,
        deliveryEndpointId: `${this.options.config.deliveryEndpointId}:${scope.scopeKey}`,
        discoveryStrategy: "bls_program_atom_v1",
        program,
        feedUrl: scope.endpoint,
        observedAt: response.receivedAt,
        retrievedAt: response.receivedAt,
      },
    );
    if (parsed.kind === "snapshot_corrupt") {
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          pollRunId,
          null,
          parsed.reasonCodes,
          response.receivedAt,
        ),
      );
      this.options.scheduler.releaseLease(claim);
      return { kind: "snapshot_quarantined" };
    }
    const counts = zeroCounts();
    const audits: BlsAuditDecision[] = [];
    let durable = 0;
    for (const malformed of parsed.malformedItems) {
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          pollRunId,
          null,
          malformed.reasonCodes,
          response.receivedAt,
          malformed.safeItemFingerprint,
        ),
      );
      counts.quarantined += 1;
      durable += 1;
      this.options.afterDurableOutcome?.(durable);
    }
    for (const item of parsed.items) {
      const page = await this.options.client.retrieve({
        scopeKey: scope.scopeKey,
        endpointRole: "required_release_page",
        url: item.archiveUrl,
        validators: null,
        independentEvidenceSufficient: false,
      });
      if (page.kind === "access_blocked") {
        this.options.scheduler.releaseLease(claim);
        return { kind: "access_blocked" };
      }
      if (page.kind === "dead_letter") {
        this.options.ingestion.persistDeadLetter(
          deadLetter(
            this.options,
            scope,
            `${pollRunId}:${item.atomId}`,
            page.attempts,
            page.lastClassification,
          ),
        );
        this.options.scheduler.recordDeadLetter(
          claim,
          this.options.clock.now(),
          new Date(
            Date.parse(this.options.clock.now()) +
              targetInterval(scope.scopeKey) * 1000,
          ).toISOString(),
        );
        return { kind: "dead_letter" };
      }
      if (page.kind !== "success") {
        this.options.ingestion.persistSnapshotQuarantine(
          quarantine(
            this.options,
            scope,
            pollRunId,
            null,
            [
              page.kind === "reconciliation_incident"
                ? "BLS_RELEASE_PAGE_404_INSUFFICIENT_EVIDENCE"
                : "BLS_RELEASE_PAGE_RETRIEVAL_INCIDENT",
            ],
            item.observedAt,
            hash(item.atomId),
          ),
        );
        counts.quarantined += 1;
        durable += 1;
        this.options.afterDurableOutcome?.(durable);
        continue;
      }
      const result = this.processItem(scope, item, page);
      if (
        result === "accepted" ||
        result === "unchanged" ||
        result === "versioned"
      )
        counts[result] += 1;
      else if (result === "outside_bootstrap") {
        counts.excluded += 1;
        audits.push({
          decisionId: this.options.idFactory("blsa", item.atomId),
          scopeKey: scope.scopeKey,
          reason: "OUTSIDE_SEVEN_DAY_PUBLICATION_BOOTSTRAP",
          rulesetVersion: "bls-bootstrap-v1",
          configurationFingerprint:
            this.options.config.configurationFingerprint,
          safeOfficialReference: stripUnsafeUrl(item.archiveUrl),
          firstObservedAt: item.observedAt,
          lastObservedAt: item.observedAt,
        });
      } else if (result === "governed_exclusion") {
        counts.excluded += 1;
        audits.push({
          decisionId: this.options.idFactory("blsa", item.atomId),
          scopeKey: scope.scopeKey,
          reason: "NON_ALLOWLISTED_FAMILY",
          rulesetVersion: BLS_ALLOWLIST_VERSION,
          configurationFingerprint:
            this.options.config.configurationFingerprint,
          safeOfficialReference: stripUnsafeUrl(item.archiveUrl),
          firstObservedAt: item.observedAt,
          lastObservedAt: item.observedAt,
        });
      } else counts.quarantined += 1;
      durable += 1;
      this.options.afterDurableOutcome?.(durable);
    }
    this.complete(
      claim,
      scope,
      pollRunId,
      startedAt,
      response,
      {
        responseFingerprint: parsed.responseFingerprint,
        durableOutcomeCount: durable,
      },
      counts,
      audits,
    );
    return { kind: "completed", counts };
  }

  private processItem(
    scope: BlsScopeDefinition,
    item: Extract<
      ReturnType<typeof parseBlsAtomSnapshot>,
      { kind: "enumerated" }
    >["items"][number],
    page: Extract<
      Awaited<ReturnType<BlsClient["retrieve"]>>,
      { kind: "success" }
    >,
  ):
    | "accepted"
    | "unchanged"
    | "versioned"
    | "outside_bootstrap"
    | "governed_exclusion"
    | "quarantined" {
    const parsed = parseBlsReleasePage(new TextDecoder().decode(page.body), {
      sourceUrl: page.finalUrl,
      retrievedAt: page.receivedAt,
    });
    if (
      parsed.kind === "malformed" &&
      parsed.reasonCodes.includes("UNKNOWN_RELEASE_FAMILY")
    )
      return "governed_exclusion";
    if (parsed.kind !== "parsed") {
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          item.atomId,
          null,
          parsed.reasonCodes,
          item.observedAt,
          parsed.pageFingerprint,
        ),
      );
      return "quarantined";
    }
    if (parsed.release.program === "excluded") return "governed_exclusion";
    if (parsed.release.edition === null) {
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          item.atomId,
          null,
          ["MISSING_RELEASE_EDITION"],
          item.observedAt,
          parsed.pageFingerprint,
        ),
      );
      return "quarantined";
    }
    const evidence = {
      ...parsed.release,
      publicationEvidence: [
        ...parsed.release.publicationEvidence,
        {
          precedence: 2 as const,
          timestamp: item.publicationEvidence,
          evidenceUrl: item.archiveUrl,
        },
      ],
      rawMetadataReferences: [
        ...parsed.release.rawMetadataReferences,
        item.rawMetadataReference,
      ],
    };
    const identity = resolveBlsIdentity(evidence);
    if (identity.kind !== "resolved") {
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          item.atomId,
          null,
          identity.reasonCodes,
          item.observedAt,
          hash(item.atomId),
        ),
      );
      return "quarantined";
    }
    const existing = this.options.ingestion.findDiscoveryReceipt(
      this.options.config.sourceId,
      identity.identity.artifactExternalKey,
    );
    const firstSeenAt =
      existing === null || item.observedAt < existing.firstObservedAt
        ? item.observedAt
        : existing.firstObservedAt;
    const publication = resolveBlsPublication({
      artifactExternalKey: identity.identity.artifactExternalKey,
      firstSeenAt,
      evidence: evidence.publicationEvidence,
    });
    const candidate = {
      receiptId: this.options.idFactory(
        "bls-receipt",
        identity.identity.artifactExternalKey,
      ),
      sourceId: this.options.config.sourceId,
      releaseExternalKey: identity.identity.artifactExternalKey,
      identityBasis: identity.identity.basis,
      identityRuleVersion: identity.identity.ruleVersion,
      firstObservedAt: item.observedAt,
    };
    if (publication.kind !== "resolved") {
      this.options.ingestion.persistArtifactQuarantine(
        candidate,
        quarantine(
          this.options,
          scope,
          item.atomId,
          identity.identity.artifactExternalKey,
          publication.reasonCodes,
          item.observedAt,
        ),
        hash(JSON.stringify(publication.reasonCodes)),
        item.observedAt,
      );
      return "quarantined";
    }
    if (
      !isBlsBootstrapEligible(
        publication.publishedAt,
        this.options.clock.now(),
        this.options.config.bootstrapLookbackDays,
      )
    )
      return "outside_bootstrap";
    const artifact: BlsResolvedArtifact = {
      ...evidence,
      program: parsed.release.program,
      edition: parsed.release.edition,
      resolvedIdentity: identity.identity,
      publication,
    };
    const mapped = mapBlsCanonicalCandidate({
      artifact,
      firstSeenAt,
      rightsPolicySnapshotId: this.options.config.rightsPolicySnapshotId,
      connectorVersion: this.options.config.connectorVersion,
    });
    if (mapped.kind !== "mapped") {
      this.options.ingestion.persistArtifactQuarantine(
        candidate,
        quarantine(
          this.options,
          scope,
          item.atomId,
          identity.identity.artifactExternalKey,
          mapped.reasonCodes,
          item.observedAt,
        ),
        hash(JSON.stringify(mapped.reasonCodes)),
        item.observedAt,
      );
      return "quarantined";
    }
    return this.options.ingestion.persistAcceptedRelease({
      receiptCandidate: candidate,
      sourceItem: mapped.sourceItem,
      sourceItemVersion: mapped.sourceItemVersion,
      observation: mapped.observation,
      entityEvidence: mapped.entityEvidence,
      blsMetadata: mapped.blsMetadata,
      representations: mapped.representations,
    }).decision;
  }

  private pollCalendar(
    claim: BlsScopeClaim,
    scope: BlsScopeDefinition,
    pollRunId: string,
    startedAt: UtcTimestamp,
    response: Extract<
      Awaited<ReturnType<BlsClient["retrieve"]>>,
      { kind: "success" }
    >,
  ): BlsPollResult {
    const body = new TextDecoder().decode(response.body);
    const parsed =
      scope.scopeKey === "calendar:ics"
        ? parseBlsIcsSchedule(body, scope.endpoint)
        : scope.scopeKey === "calendar:prod2"
          ? parseBlsProgramSchedule(body, "prod2", scope.endpoint)
          : parseBlsReleaseCalendarPage(body, scope.endpoint);
    if (parsed.kind === "snapshot_corrupt") {
      this.options.ingestion.persistSnapshotQuarantine(
        quarantine(
          this.options,
          scope,
          pollRunId,
          null,
          parsed.reasonCodes,
          response.receivedAt,
        ),
      );
      this.options.scheduler.releaseLease(claim);
      return { kind: "snapshot_quarantined" };
    }
    const counts = zeroCounts();
    counts.quarantined = parsed.malformedCount;
    const audits = parsed.events
      .filter((event) => event.program === "excluded")
      .map((event) => ({
        decisionId: this.options.idFactory(
          "blsa",
          `${scope.scopeKey}|${event.label}|${event.scheduledFor.value}`,
        ),
        scopeKey: scope.scopeKey,
        reason: "NON_ALLOWLISTED_FAMILY",
        rulesetVersion: BLS_ALLOWLIST_VERSION,
        configurationFingerprint: this.options.config.configurationFingerprint,
        safeOfficialReference: stripUnsafeUrl(event.sourceUrl),
        firstObservedAt: response.receivedAt,
        lastObservedAt: response.receivedAt,
      }));
    counts.excluded = audits.length;
    this.complete(
      claim,
      scope,
      pollRunId,
      startedAt,
      response,
      {
        scheduledEventCount: parsed.events.length,
        malformedCount: parsed.malformedCount,
        scheduledEvents: parsed.events
          .filter((event) => event.program !== "excluded")
          .map((event) => ({
            program: event.program,
            scheduledFor: event.scheduledFor.value,
          })),
      },
      counts,
      audits,
    );
    return { kind: "completed", counts };
  }

  private complete(
    claim: BlsScopeClaim,
    scope: BlsScopeDefinition,
    pollRunId: string,
    startedAt: UtcTimestamp,
    response: {
      status: 200 | 304;
      etag: string | null;
      lastModified: string | null;
    },
    cursorPayload: Readonly<Record<string, unknown>>,
    counts: BlsPollOutcomeCounts,
    auditDecisions: readonly BlsAuditDecision[],
  ): void {
    const completedAt = this.options.clock.now();
    const program = scope.scopeKey.startsWith("rss:")
      ? scope.scopeKey.slice(4)
      : null;
    const scheduledFor =
      program === null
        ? null
        : this.options.scheduler.findNearestScheduledFor(
            this.options.config.sourceId,
            program,
            completedAt,
          );
    const targetIntervalSeconds = targetIntervalForBlsScope({
      scopeKey: scope.scopeKey,
      now: completedAt,
      scheduledFor,
    });
    this.options.scheduler.recordSuccess({
      claim,
      pollRunId,
      deliveryEndpointId: `${this.options.config.deliveryEndpointId}:${scope.scopeKey}`,
      discoveryStrategy:
        scope.accessMethod === "atom"
          ? "bls_program_atom_v1"
          : "bls_schedule_v1",
      startedAt,
      completedAt,
      nextDueAt: new Date(
        Date.parse(completedAt) + targetIntervalSeconds * 1000,
      ).toISOString(),
      httpStatus: response.status,
      etag: response.etag,
      lastModified: response.lastModified,
      cursorVersion: 1,
      cursorPayload,
      pollRunEvidence: {
        schemaVersion: "bls-poll-evidence-v1",
        outcomeCounts: counts,
        auditDecisions,
      },
      connectorVersion: this.options.config.connectorVersion,
    });
  }
}

function zeroCounts(): {
  accepted: number;
  unchanged: number;
  versioned: number;
  excluded: number;
  quarantined: number;
} {
  return {
    accepted: 0,
    unchanged: 0,
    versioned: 0,
    excluded: 0,
    quarantined: 0,
  };
}
function targetInterval(scope: BlsScopeKey): number {
  return scope.startsWith("rss:") ? 300 : 21_600;
}
function quarantine(
  options: BlsPollerOptions,
  scope: BlsScopeDefinition,
  id: string,
  identity: string | null,
  reasons: readonly string[],
  at: UtcTimestamp,
  safe: string | null = null,
): QuarantineRecord {
  return {
    quarantineRecordId: options.idFactory(
      "blsq",
      `${scope.scopeKey}|${id}|${reasons.join("|")}`,
    ),
    sourceId: options.config.sourceId,
    deliveryEndpointId: `${options.config.deliveryEndpointId}:${scope.scopeKey}`,
    attemptedIdentity:
      identity === null
        ? null
        : {
            sourceId: options.config.sourceId,
            scopeKey: scope.scopeKey,
            canonicalExternalId: identity,
          },
    reasonCodes: reasons,
    classification: "schema",
    safeDiagnosticReference: safe,
    connectorVersion: options.config.connectorVersion,
    ruleVersion: BLS_ALLOWLIST_VERSION,
    firstObservedAt: at,
    quarantinedAt: at,
    attemptCount: 1,
    replayState: "available",
  };
}
function deadLetter(
  options: BlsPollerOptions,
  scope: BlsScopeDefinition,
  id: string,
  attempts: number,
  classification: "transport" | "timeout" | "transient" | "rate_limit",
): DeadLetterJob {
  const at = options.clock.now();
  return {
    deadLetterJobId: options.idFactory("blsdl", id),
    sourceId: options.config.sourceId,
    deliveryEndpointId: `${options.config.deliveryEndpointId}:${scope.scopeKey}`,
    jobType: "bls_scope_poll",
    idempotencyKey: `bls:${scope.scopeKey}:${id}`,
    checkpointReference: null,
    attemptCount: attempts,
    lastErrorClassification:
      classification === "rate_limit" ? "rate_limit" : "transient",
    traceId: id,
    failedAt: at,
    replayState: "available",
  };
}
function stripUnsafeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "www.bls.gov"
      ? `${url.origin}${url.pathname}`
      : null;
  } catch {
    return null;
  }
}
