import { describe, expect, it } from "vitest";

import type {
  DeadLetterJob,
  QuarantineRecord,
} from "../../../../contracts/src/index.js";
import { FedReplayService, type FedReplayStore } from "../src/replay.js";
import type { StoredFedFilterDecision } from "../../../../infrastructure/src/sqlite/fed-ingestion-store.js";
import type { ResolvedFedArtifactExternalKey } from "../src/types.js";

class FakeReplayStore implements FedReplayStore {
  public quarantine: QuarantineRecord | null = null;
  public deadLetter: DeadLetterJob | null = null;
  public filter: StoredFedFilterDecision | null = null;

  public findQuarantineRecord(): QuarantineRecord | null {
    return this.quarantine;
  }
  public findDeadLetterJob(): DeadLetterJob | null {
    return this.deadLetter;
  }
  public findFilterDecision(): StoredFedFilterDecision | null {
    return this.filter;
  }
  public transitionReplayState(
    kind: "quarantine" | "dead_letter" | "filter",
    _id: string,
    from: string,
    to: string,
  ): boolean {
    const current =
      kind === "quarantine"
        ? this.quarantine
        : kind === "dead_letter"
          ? this.deadLetter
          : this.filter;
    if (current?.replayState !== from) return false;
    const changed = { ...current, replayState: to };
    if (kind === "quarantine") this.quarantine = changed as QuarantineRecord;
    else if (kind === "dead_letter") this.deadLetter = changed as DeadLetterJob;
    else this.filter = changed as StoredFedFilterDecision;
    return true;
  }
}

describe("Federal Reserve replay service", () => {
  it("is idempotent after quarantine resolution", async () => {
    const store = new FakeReplayStore();
    store.quarantine = quarantine();
    let calls = 0;
    const service = new FedReplayService(store, {
      replayQuarantine: (record) => {
        calls += 1;
        expect(record.firstObservedAt).toBe("2026-08-25T00:00:00.000Z");
        return Promise.resolve("resolved");
      },
      replayDeadLetter: () => Promise.resolve("blocked"),
      replayFiltered: () => Promise.resolve("blocked"),
    });
    await expect(service.replayQuarantine("q-1")).resolves.toBe("resolved");
    await expect(service.replayQuarantine("q-1")).resolves.toBe(
      "already_resolved",
    );
    expect(calls).toBe(1);
  });

  it("preserves missing publication evidence and allows replay to remain blocked", async () => {
    const store = new FakeReplayStore();
    store.filter = filteredDecision([]);
    const service = new FedReplayService(store, {
      replayQuarantine: () => Promise.resolve("blocked"),
      replayDeadLetter: () => Promise.resolve("blocked"),
      replayFiltered: (decision) => {
        expect(decision.publicationEvidence).toEqual([]);
        return Promise.resolve("blocked");
      },
    });
    await expect(service.replayFiltered("filter-1")).resolves.toBe("blocked");
    expect(store.filter.replayState).toBe("blocked");
  });

  it("handles not-found, in-progress, and dead-letter replay deterministically", async () => {
    const store = new FakeReplayStore();
    const service = new FedReplayService(store, {
      replayQuarantine: () => Promise.resolve("blocked"),
      replayDeadLetter: () => Promise.resolve("resolved"),
      replayFiltered: () => Promise.resolve("blocked"),
    });
    await expect(service.replayDeadLetter("missing")).resolves.toBe(
      "not_found",
    );
    store.deadLetter = deadLetter("in_progress");
    await expect(service.replayDeadLetter("job-1")).resolves.toBe(
      "in_progress",
    );
    store.deadLetter = deadLetter("available");
    await expect(service.replayDeadLetter("job-1")).resolves.toBe("resolved");
  });
});

function quarantine(): QuarantineRecord {
  return {
    quarantineRecordId: "q-1",
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_other",
    attemptedIdentity: {
      sourceId: "federal_reserve_board",
      scopeKey: "press_other",
      canonicalExternalId:
        "fed:url:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
    reasonCodes: ["FED_MISSING_PUBLICATION_EVIDENCE"],
    classification: "schema",
    safeDiagnosticReference: "raw:fed:rss:fixture:item:1",
    connectorVersion: "0.1.0",
    ruleVersion: "fed-publication:v1",
    firstObservedAt: "2026-08-25T00:00:00.000Z",
    quarantinedAt: "2026-08-25T00:00:01.000Z",
    attemptCount: 1,
    replayState: "available",
  };
}

function deadLetter(replayState: DeadLetterJob["replayState"]): DeadLetterJob {
  return {
    deadLetterJobId: "job-1",
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_other",
    jobType: "fed_scope_snapshot",
    idempotencyKey: "fed:job:press_other:1",
    checkpointReference: null,
    attemptCount: 4,
    lastErrorClassification: "transient",
    traceId: "trace-1",
    failedAt: "2026-08-25T00:00:00.000Z",
    replayState,
  };
}

function filteredDecision(
  publicationEvidence: StoredFedFilterDecision["publicationEvidence"],
): StoredFedFilterDecision {
  return {
    filterDecisionId: "filter-1",
    sourceId: "federal_reserve_board",
    artifactExternalKey:
      "fed:url:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as ResolvedFedArtifactExternalKey,
    scopeKey: "press_other",
    officialUrl:
      "https://www.federalreserve.gov/newsevents/pressreleases/other20260825a.htm",
    publicationEvidence,
    identityEvidence: {
      artifactExternalKey:
        "fed:url:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as ResolvedFedArtifactExternalKey,
      identityBasis: "canonical_url_fallback",
      officialIdentifier: null,
      resolutionRuleVersion: "fed-identity:v1",
      evidenceOrigins: ["rss:link"],
    },
    filterReason: "no_approved_other_announcement_rule_match",
    rulesetVersion: "fed-other:v1",
    rulesetFingerprint: "sha256:rules-v1",
    configurationFingerprint: "sha256:config-v1",
    rawMetadataReference: "raw:fed:rss:fixture:item:1",
    firstObservedAt: "2026-08-25T00:00:00.000Z",
    lastObservedAt: "2026-08-25T00:00:00.000Z",
    replayState: "available",
  };
}
