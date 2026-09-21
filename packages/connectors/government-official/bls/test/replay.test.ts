import { describe, expect, it } from "vitest";

import type {
  QuarantineRecord,
  ReplayState,
} from "../../../../contracts/src/index.js";
import { BlsReplayService } from "../src/replay.js";

describe("BLS replay coordination", () => {
  it("is idempotent and restores availability after a failed handler", async () => {
    const record: QuarantineRecord = {
      quarantineRecordId: "q1",
      sourceId: "bls",
      deliveryEndpointId: "bls:cpi",
      attemptedIdentity: {
        sourceId: "bls",
        scopeKey: "rss:cpi",
        canonicalExternalId: "bls:usdl:26-1496",
      },
      reasonCodes: ["X"],
      classification: "schema",
      safeDiagnosticReference: "sha256:x",
      connectorVersion: "v1",
      ruleVersion: "v1",
      firstObservedAt: "2026-09-21T12:00:00.000Z",
      quarantinedAt: "2026-09-21T12:00:00.000Z",
      attemptCount: 1,
      replayState: "available",
    };
    let state: ReplayState = "available";
    let calls = 0;
    const store = {
      findQuarantineRecord: () => ({ ...record, replayState: state }),
      findDeadLetterJob: () => null,
      transitionReplayState: (
        _kind: "quarantine" | "dead_letter",
        _id: string,
        from: ReplayState,
        to: ReplayState,
      ) => {
        if (state !== from) return false;
        state = to;
        return true;
      },
    };
    const service = new BlsReplayService(store, {
      replayQuarantine: () => {
        calls += 1;
        return Promise.resolve("resolved");
      },
      replayDeadLetter: () => Promise.resolve("resolved"),
    });
    expect(await service.replayQuarantine("q1")).toBe("resolved");
    expect(await service.replayQuarantine("q1")).toBe("already_resolved");
    expect(calls).toBe(1);

    state = "available";
    const failing = new BlsReplayService(store, {
      replayQuarantine: () => Promise.reject(new Error("fail")),
      replayDeadLetter: () => Promise.resolve("resolved"),
    });
    await expect(failing.replayQuarantine("q1")).rejects.toThrow("fail");
    expect(state).toBe("available");
  });

  it("replays a dead letter once and preserves deterministic resolved state", async () => {
    let state: ReplayState = "available";
    let calls = 0;
    const job = {
      deadLetterJobId: "d1",
      sourceId: "bls",
      deliveryEndpointId: "bls_official:rss:cpi",
      jobType: "bls_scope_poll",
      idempotencyKey: "bls:rss:cpi:snapshot",
      checkpointReference: null,
      attemptCount: 4,
      lastErrorClassification: "transient" as const,
      traceId: "trace-d1",
      failedAt: "2026-09-21T12:00:00.000Z",
      replayState: state,
    };
    const store = {
      findQuarantineRecord: () => null,
      findDeadLetterJob: () => ({ ...job, replayState: state }),
      transitionReplayState: (
        _kind: "quarantine" | "dead_letter",
        _id: string,
        from: ReplayState,
        to: ReplayState,
      ) => {
        if (state !== from) return false;
        state = to;
        return true;
      },
    };
    const service = new BlsReplayService(store, {
      replayQuarantine: () => Promise.resolve("resolved"),
      replayDeadLetter: () => {
        calls += 1;
        return Promise.resolve("resolved");
      },
    });

    expect(await service.replayDeadLetter("d1")).toBe("resolved");
    expect(await service.replayDeadLetter("d1")).toBe("already_resolved");
    expect(calls).toBe(1);
    expect(state).toBe("resolved");
  });
});
