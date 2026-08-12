import { describe, expect, it } from "vitest";

import { FAILURE_CONTRACT_VERSION } from "../src/failure-contracts.js";
import type {
  DeadLetterJob,
  QuarantineRecord,
  ReplayRequest,
} from "../src/failure-contracts.js";

const quarantine: QuarantineRecord = {
  quarantineRecordId: "quarantine-1",
  sourceId: "sec_edgar",
  deliveryEndpointId: "sec_submissions",
  attemptedIdentity: {
    sourceId: "sec_edgar",
    scopeKey: "0000000001",
    canonicalExternalId: "0000000000-26-000001",
  },
  reasonCodes: ["MISSING_PUBLICATION_TIME"],
  classification: "schema",
  safeDiagnosticReference: "diagnostic-1",
  connectorVersion: "0.0.0",
  ruleVersion: "canonical-v1",
  firstObservedAt: "2026-08-12T12:35:00Z",
  quarantinedAt: "2026-08-12T12:35:01Z",
  attemptCount: 1,
  replayState: "available",
};

const deadLetter: DeadLetterJob = {
  deadLetterJobId: "dead-letter-1",
  sourceId: "sec_edgar",
  deliveryEndpointId: "sec_submissions",
  jobType: "poll_snapshot",
  idempotencyKey: "poll:sec_edgar:0000000001:run-1",
  checkpointReference: "checkpoint-1",
  attemptCount: 4,
  lastErrorClassification: "transient",
  traceId: "trace-1",
  failedAt: "2026-08-12T12:36:00Z",
  replayState: "available",
};

const replay: ReplayRequest = {
  replayRequestId: "replay-1",
  targetKind: "quarantine",
  targetId: quarantine.quarantineRecordId,
  originalIdempotencyKey: "source-item:sec_example",
  requestedAt: "2026-08-12T12:37:00Z",
  requestedBy: "operator-1",
  reason: "timestamp evidence corrected",
};

describe("failure and replay contracts", () => {
  it("loads the versioned runtime module", () => {
    expect(FAILURE_CONTRACT_VERSION).toBe(1);
  });

  it("retains explicit terminal state and replay identity", () => {
    expect(quarantine.replayState).toBe("available");
    expect(deadLetter.attemptCount).toBe(4);
    expect(replay.originalIdempotencyKey).toBe("source-item:sec_example");
  });

  it("uses machine-readable failure classifications", () => {
    expect(quarantine.classification).toBe("schema");
    expect(deadLetter.lastErrorClassification).toBe("transient");
  });
});
