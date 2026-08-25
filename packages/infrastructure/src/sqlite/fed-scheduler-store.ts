import type {
  CheckpointEnvelope,
  UtcTimestamp,
} from "../../../contracts/src/index.js";
import type { FedScopeKey } from "../../../connectors/government-official/federal-reserve/src/types.js";

export interface FedScopeKeyReference {
  readonly sourceId: string;
  readonly scopeKey: FedScopeKey;
}

export interface FedScopeHealthRecord extends FedScopeKeyReference {
  readonly healthStatus:
    | "healthy"
    | "degraded"
    | "unhealthy"
    | "paused"
    | "disabled";
  readonly targetIntervalSeconds: number;
  readonly nextDueAt: UtcTimestamp | null;
  readonly lastAttemptedAt: UtcTimestamp | null;
  readonly lastHttpSuccessAt: UtcTimestamp | null;
  readonly lastCompletedAt: UtcTimestamp | null;
  readonly lastCompleteRunId: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: UtcTimestamp | null;
  readonly consecutiveFailureCount: number;
  readonly pauseUntil: UtcTimestamp | null;
}

/** Fed-specific scope-state boundary. Behavior is implemented in Stage 4. */
export interface FedSchedulerRepository {
  findScopeHealth(key: FedScopeKeyReference): FedScopeHealthRecord | null;
  readCheckpoint(key: FedScopeKeyReference): CheckpointEnvelope | null;
}
