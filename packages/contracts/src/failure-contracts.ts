import type { UtcTimestamp } from "./source-item.js";

export const FAILURE_CONTRACT_VERSION = 1 as const;

export type FailureClassification =
  | "transient"
  | "terminal"
  | "authentication"
  | "rate_limit"
  | "rights"
  | "schema";

export type ReplayState = "available" | "in_progress" | "resolved" | "blocked";

export interface AttemptedItemIdentity {
  readonly sourceId: string;
  readonly scopeKey: string;
  readonly canonicalExternalId: string | null;
}

export interface QuarantineRecord {
  readonly quarantineRecordId: string;
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly attemptedIdentity: AttemptedItemIdentity | null;
  readonly reasonCodes: readonly string[];
  readonly classification: FailureClassification;
  readonly safeDiagnosticReference: string | null;
  readonly connectorVersion: string;
  readonly ruleVersion: string;
  readonly firstObservedAt: UtcTimestamp | null;
  readonly quarantinedAt: UtcTimestamp;
  readonly attemptCount: number;
  readonly replayState: ReplayState;
}

export interface DeadLetterJob {
  readonly deadLetterJobId: string;
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly jobType: string;
  readonly idempotencyKey: string;
  readonly checkpointReference: string | null;
  readonly attemptCount: number;
  readonly lastErrorClassification: FailureClassification;
  readonly traceId: string;
  readonly failedAt: UtcTimestamp;
  readonly replayState: ReplayState;
}

export interface ReplayRequest {
  readonly replayRequestId: string;
  readonly targetKind: "quarantine" | "dead_letter";
  readonly targetId: string;
  readonly originalIdempotencyKey: string;
  readonly requestedAt: UtcTimestamp;
  readonly requestedBy: string;
  readonly reason: string;
}
