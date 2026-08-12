import { createHash } from "node:crypto";

import type {
  Clock,
  QuarantineRecord,
} from "../../../../contracts/src/index.js";
import type { SqliteSecIngestionStore } from "../../../../infrastructure/src/sqlite/sec-ingestion-store.js";
import type { SqliteSecSchedulerStore } from "../../../../infrastructure/src/sqlite/sec-scheduler-store.js";

import type { PerCikSubmissionsDiscovery } from "./discovery.js";
import {
  evaluateBootstrapEligibility,
  evaluateExactForm,
} from "./eligibility.js";
import { mapSecFiling } from "./mapper.js";
import type { SecOperationalEventSink } from "./observability.js";

export interface SecPollCounts {
  readonly accepted: number;
  readonly unchanged: number;
  readonly versioned: number;
  readonly filtered: number;
  readonly quarantined: number;
}

export type SecPollResult =
  | { readonly kind: "completed"; readonly counts: SecPollCounts }
  | { readonly kind: "not_modified"; readonly counts: SecPollCounts }
  | {
      readonly kind: "snapshot_quarantined";
      readonly reasonCodes: readonly string[];
    }
  | { readonly kind: "dead_letter"; readonly futurePollingEligible: true }
  | { readonly kind: "circuit_open" }
  | { readonly kind: "cik_incident" }
  | { readonly kind: "operational_failure"; readonly reason: string };

export class SecSnapshotPoller {
  private readonly options: {
    readonly discovery: PerCikSubmissionsDiscovery;
    readonly ingestionStore: SqliteSecIngestionStore;
    readonly schedulerStore: SqliteSecSchedulerStore;
    readonly clock: Clock;
    readonly sourceId: string;
    readonly deliveryEndpointId: string;
    readonly discoveryStrategy: string;
    readonly connectorVersion: string;
    readonly rightsPolicySnapshotId: string;
    readonly forms: readonly string[];
    readonly allowlistFingerprint: string;
    readonly bootstrapBoundary: string;
    readonly afterDurableRow?: (count: number) => void;
    readonly workerId?: string;
    readonly events?: SecOperationalEventSink;
  };

  public constructor(options: typeof this.options) {
    this.options = options;
  }

  public async poll(input: {
    readonly cik: string;
    readonly pollRunId: string;
  }): Promise<SecPollResult> {
    const startedAt = this.options.clock.now();
    this.options.schedulerStore.startPollRun({
      pollRunId: input.pollRunId,
      sourceId: this.options.sourceId,
      deliveryEndpointId: this.options.deliveryEndpointId,
      discoveryStrategy: this.options.discoveryStrategy,
      scopeKey: input.cik,
      startedAt,
      connectorVersion: this.options.connectorVersion,
    });
    const workerId = this.options.workerId ?? "sec-poller";
    const leaseExpiresAt = new Date(
      Date.parse(startedAt) + 30_000,
    ).toISOString();
    const leased = this.options.schedulerStore.acquireLease({
      sourceId: this.options.sourceId,
      cik: input.cik,
      workerId,
      now: startedAt,
      expiresAt: leaseExpiresAt,
    });
    if (!leased)
      return { kind: "operational_failure", reason: "cik_lease_unavailable" };
    const claim = {
      sourceId: this.options.sourceId,
      cik: input.cik,
      leaseOwner: workerId,
    };
    const validators = this.options.schedulerStore.findValidators(
      this.options.sourceId,
      input.cik,
    );
    const result = await this.options.discovery.discover({
      cik: input.cik,
      validators,
    });
    const empty = counts();
    if (result.kind === "not_modified") {
      this.complete(
        input,
        startedAt,
        result.status,
        result.etag,
        result.lastModified,
        empty,
        null,
      );
      return { kind: "not_modified", counts: empty };
    }
    if (result.kind === "dead_letter") {
      this.options.ingestionStore.persistDeadLetter({
        deadLetterJobId: stableId("secdl", `${input.pollRunId}|${input.cik}`),
        sourceId: this.options.sourceId,
        deliveryEndpointId: this.options.deliveryEndpointId,
        jobType: "sec_submissions_snapshot",
        idempotencyKey: `${this.options.sourceId}|${input.cik}|${input.pollRunId}`,
        checkpointReference: null,
        attemptCount: result.attempts,
        lastErrorClassification: result.lastClassification,
        traceId: input.pollRunId,
        failedAt: this.options.clock.now(),
        replayState: "available",
      });
      this.options.schedulerStore.recordDeadLetter({
        claim,
        at: this.options.clock.now(),
        nextDueAt: new Date(
          Date.parse(this.options.clock.now()) + 60_000,
        ).toISOString(),
      });
      this.options.schedulerStore.finishPollWithoutCheckpoint({
        pollRunId: input.pollRunId,
        status: "dead_lettered",
        completedAt: this.options.clock.now(),
        httpStatus: null,
        responseFingerprint: null,
        responseCounts: empty,
      });
      return { kind: "dead_letter", futurePollingEligible: true };
    }
    if (result.kind === "circuit_open") {
      this.options.schedulerStore.releaseLease(
        this.options.sourceId,
        input.cik,
        workerId,
      );
      return { kind: "circuit_open" };
    }
    if (result.kind === "cik_incident") {
      this.options.schedulerStore.recordCikIncident({
        claim,
        at: this.options.clock.now(),
        status: 404,
      });
      return { kind: "cik_incident" };
    }
    if (
      result.kind === "snapshot_quarantine" ||
      result.kind === "snapshot_corrupt"
    ) {
      const reasonCodes =
        result.kind === "snapshot_corrupt"
          ? result.reasonCodes
          : [result.reason];
      this.options.ingestionStore.persistStandaloneQuarantine(
        quarantine({
          pollRunId: input.pollRunId,
          cik: input.cik,
          reasonCodes,
          fingerprint:
            "responseFingerprint" in result ? result.responseFingerprint : null,
          now: this.options.clock.now(),
          options: this.options,
        }),
      );
      this.options.schedulerStore.finishPollWithoutCheckpoint({
        pollRunId: input.pollRunId,
        status: "quarantined",
        completedAt: this.options.clock.now(),
        httpStatus: result.status,
        responseFingerprint:
          "responseFingerprint" in result ? result.responseFingerprint : null,
        responseCounts: empty,
      });
      this.options.schedulerStore.releaseLease(
        this.options.sourceId,
        input.cik,
        workerId,
      );
      return { kind: "snapshot_quarantined", reasonCodes };
    }
    if (result.kind !== "discovered") {
      this.options.schedulerStore.releaseLease(
        this.options.sourceId,
        input.cik,
        workerId,
      );
      return { kind: "operational_failure", reason: result.reason };
    }

    const outcome = counts();
    let durableRows = 0;
    for (const malformed of result.malformedRows) {
      this.options.ingestionStore.persistStandaloneQuarantine(
        quarantine({
          pollRunId: input.pollRunId,
          cik: input.cik,
          reasonCodes: malformed.reasonCodes,
          fingerprint: malformed.safeRowFingerprint,
          now: result.filings[0]?.observedAt ?? startedAt,
          options: this.options,
        }),
      );
      outcome.quarantined += 1;
      this.options.afterDurableRow?.(++durableRows);
    }
    for (const discovered of result.filings) {
      const form = evaluateExactForm(
        discovered.filing.form,
        this.options.forms,
        this.options.allowlistFingerprint,
      );
      if (form.kind === "filtered_form") {
        this.options.ingestionStore.persistFilteredFiling({
          sourceId: discovered.sourceId,
          cik: discovered.filing.cik,
          accessionNumber: discovered.filing.accessionNumber,
          exactForm: form.exactForm,
          contentFingerprint: discovered.filing.rawRowFingerprint,
          allowlistFingerprint: form.allowlistFingerprint,
          observedAt: discovered.observedAt,
        });
        outcome.filtered += 1;
        this.emitFiling(
          discovered.filing.cik,
          discovered.filing.accessionNumber,
          "filtered",
        );
        this.options.afterDurableRow?.(++durableRows);
        continue;
      }
      const receipt = this.options.ingestionStore.convergeDiscoveryReceipt({
        receiptId: stableId(
          "secr",
          `${discovered.sourceId}|${discovered.filing.cik}|${discovered.filing.accessionNumber}`,
        ),
        sourceId: discovered.sourceId,
        cik: discovered.filing.cik,
        accessionNumber: discovered.filing.accessionNumber,
        firstObservedAt: discovered.observedAt,
      });
      const eligibility = evaluateBootstrapEligibility({
        acceptanceDateTime: discovered.filing.acceptanceDateTime,
        filingDate: discovered.filing.filingDate,
        bootstrapBoundary: this.options.bootstrapBoundary,
        retrievedAt: discovered.retrievedAt,
      });
      const mapped =
        eligibility.kind === "quarantine"
          ? eligibility
          : mapSecFiling({
              row: discovered.filing,
              issuer: discovered.issuerEvidence,
              discoveryReceipt: receipt,
              retrievedAt: discovered.retrievedAt,
              deliveryEndpointId: discovered.deliveryEndpointId,
              discoveryStrategy: discovered.discoveryStrategy,
              rightsPolicySnapshotId: this.options.rightsPolicySnapshotId,
              connectorVersion: this.options.connectorVersion,
            });
      if (mapped.kind === "quarantine") {
        const record = quarantine({
          pollRunId: input.pollRunId,
          cik: discovered.filing.cik,
          accessionNumber: discovered.filing.accessionNumber,
          reasonCodes: mapped.reasonCodes,
          fingerprint: discovered.rawMetadataReference,
          now: discovered.observedAt,
          options: this.options,
        });
        this.options.ingestionStore.persistQuarantinedFiling({
          record,
          cik: discovered.filing.cik,
          accessionNumber: discovered.filing.accessionNumber,
          exactForm: discovered.filing.form,
          contentFingerprint: discovered.filing.rawRowFingerprint,
        });
        outcome.quarantined += 1;
        this.emitFiling(
          discovered.filing.cik,
          discovered.filing.accessionNumber,
          "quarantined",
        );
      } else if (eligibility.kind === "outside_bootstrap") {
        this.options.ingestionStore.persistFilteredFiling({
          sourceId: discovered.sourceId,
          cik: discovered.filing.cik,
          accessionNumber: discovered.filing.accessionNumber,
          exactForm: discovered.filing.form,
          contentFingerprint: discovered.filing.rawRowFingerprint,
          allowlistFingerprint: this.options.allowlistFingerprint,
          observedAt: discovered.observedAt,
        });
        outcome.filtered += 1;
        this.emitFiling(
          discovered.filing.cik,
          discovered.filing.accessionNumber,
          "filtered",
        );
      } else {
        const persisted =
          this.options.ingestionStore.persistAcceptedFiling(mapped);
        outcome[persisted.decision] += 1;
        this.emitFiling(
          discovered.filing.cik,
          discovered.filing.accessionNumber,
          persisted.decision,
        );
      }
      this.options.afterDurableRow?.(++durableRows);
    }
    this.complete(
      input,
      startedAt,
      200,
      result.etag,
      result.lastModified,
      outcome,
      result.responseFingerprint,
    );
    this.options.events?.emit({
      name: "sec_poll_completed",
      at: this.options.clock.now(),
      cik: input.cik,
      outcome: "completed",
      counts: outcome,
    });
    return { kind: "completed", counts: outcome };
  }

  private complete(
    input: { readonly cik: string; readonly pollRunId: string },
    startedAt: string,
    status: number,
    etag: string | null,
    lastModified: string | null,
    outcome: SecPollCounts,
    responseFingerprint: string | null,
  ): void {
    this.options.schedulerStore.completePollAndCheckpoint({
      pollRunId: input.pollRunId,
      sourceId: this.options.sourceId,
      deliveryEndpointId: this.options.deliveryEndpointId,
      discoveryStrategy: this.options.discoveryStrategy,
      scopeKey: input.cik,
      startedAt,
      completedAt: this.options.clock.now(),
      httpStatus: status,
      etag,
      lastModified,
      cursorVersion: 1,
      cursorPayload: {
        strategyVersion: 1,
        responseFingerprint,
        counts: outcome,
      },
      connectorVersion: this.options.connectorVersion,
      responseFingerprint,
      responseCounts: outcome,
      bootstrapStatus: "complete",
      bootstrapBoundary: this.options.bootstrapBoundary,
    });
  }

  private emitFiling(
    cik: string,
    accessionNumber: string,
    outcome:
      | "accepted"
      | "unchanged"
      | "versioned"
      | "filtered"
      | "quarantined",
  ): void {
    this.options.events?.emit({
      name: "sec_filing_outcome",
      at: this.options.clock.now(),
      cik,
      accessionNumber,
      outcome,
    });
  }
}

function counts(): {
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
function stableId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex")}`;
}
function quarantine(input: {
  readonly pollRunId: string;
  readonly cik: string;
  readonly accessionNumber?: string;
  readonly reasonCodes: readonly string[];
  readonly fingerprint: string | null;
  readonly now: string;
  readonly options: {
    readonly sourceId: string;
    readonly deliveryEndpointId: string;
    readonly connectorVersion: string;
  };
}): QuarantineRecord {
  const identity = `${input.pollRunId}|${input.cik}|${input.accessionNumber ?? "snapshot"}|${input.reasonCodes.join(",")}`;
  return {
    quarantineRecordId: stableId("secq", identity),
    sourceId: input.options.sourceId,
    deliveryEndpointId: input.options.deliveryEndpointId,
    attemptedIdentity:
      input.accessionNumber === undefined
        ? null
        : {
            sourceId: input.options.sourceId,
            scopeKey: input.cik,
            canonicalExternalId: input.accessionNumber,
          },
    reasonCodes: input.reasonCodes,
    classification: "schema",
    safeDiagnosticReference: input.fingerprint,
    connectorVersion: input.options.connectorVersion,
    ruleVersion: "sec-step-4-1-v1",
    firstObservedAt: input.now,
    quarantinedAt: input.now,
    attemptCount: 1,
    replayState: "available",
  };
}
