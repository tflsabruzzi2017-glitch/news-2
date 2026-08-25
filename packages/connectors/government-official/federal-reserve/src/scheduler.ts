import type {
  CheckpointEnvelope,
  Clock,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";
import type {
  FedCompleteScopePollInput,
  FedDueScope,
  FedScopeClaim,
  FedScopeHealthRecord,
  FedScopeKeyReference,
} from "../../../../infrastructure/src/sqlite/fed-scheduler-store.js";
import type { FedScopeKey } from "./types.js";

export interface FedScheduleConfig {
  readonly sourceId: string;
  readonly targetIntervalSeconds: number;
  readonly leaseDurationSeconds: number;
  readonly cadenceSemantics: "target_not_guaranteed";
}

export interface FedSchedulingRepository {
  listDue(sourceId: string, now: UtcTimestamp): readonly FedDueScope[];
  acquireLease(input: {
    readonly sourceId: string;
    readonly scopeKey: FedScopeKey;
    readonly workerId: string;
    readonly now: UtcTimestamp;
    readonly expiresAt: UtcTimestamp;
  }): boolean;
  releaseLease(input: FedScopeClaim): void;
  recordSuccess(input: FedCompleteScopePollInput): void;
  recordEndpointIncident(input: {
    readonly claim: FedScopeClaim;
    readonly at: UtcTimestamp;
    readonly status: 404;
  }): void;
  recordDeadLetter(input: {
    readonly claim: FedScopeClaim;
    readonly at: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
  }): void;
  findScopeHealth(key: FedScopeKeyReference): FedScopeHealthRecord | null;
  readCheckpoint(key: FedScopeKeyReference): CheckpointEnvelope | null;
  openCircuit(sourceId: string, reason: string, at: UtcTimestamp): void;
  isRequestAllowed(sourceId: string): boolean;
}

export type FedScopeClaimResult =
  | { readonly kind: "claimed"; readonly claim: FedScopeClaim }
  | { readonly kind: "no_due_scope" }
  | { readonly kind: "deferred_global_budget"; readonly dueScopeCount: number }
  | { readonly kind: "circuit_open" }
  | { readonly kind: "lease_contended"; readonly scopeKey: FedScopeKey };

const requiredScopeOrder: readonly FedScopeKey[] = [
  "press_monetary",
  "press_bcreg",
  "speeches",
  "testimony",
  "fomc_calendar",
  "press_other",
];

/** Fed-specific scheduling policy over the proven scheduler repository. */
export class FedScopeSchedulingService {
  public constructor(
    private readonly repository: FedSchedulingRepository,
    private readonly clock: Clock,
    public readonly config: FedScheduleConfig,
  ) {}

  public claimNext(
    workerId: string,
    globalBudgetAvailable: boolean,
  ): FedScopeClaimResult {
    if (!this.repository.isRequestAllowed(this.config.sourceId)) {
      return { kind: "circuit_open" };
    }
    const now = this.clock.now();
    const due = this.repository.listDue(this.config.sourceId, now);
    if (due.length === 0) return { kind: "no_due_scope" };
    if (!globalBudgetAvailable) {
      return { kind: "deferred_global_budget", dueScopeCount: due.length };
    }
    const selected = [...due].sort(compareDue)[0]?.scopeKey;
    if (selected === undefined) return { kind: "no_due_scope" };
    return this.acquire(selected, workerId, now);
  }

  public claimScope(
    scopeKey: FedScopeKey,
    workerId: string,
  ): FedScopeClaimResult {
    if (!this.repository.isRequestAllowed(this.config.sourceId)) {
      return { kind: "circuit_open" };
    }
    const now = this.clock.now();
    if (
      !this.repository
        .listDue(this.config.sourceId, now)
        .some((due) => due.scopeKey === scopeKey)
    ) {
      return { kind: "no_due_scope" };
    }
    return this.acquire(scopeKey, workerId, now);
  }

  public validators(scopeKey: FedScopeKey): {
    readonly etag: string | null;
    readonly lastModified: string | null;
  } {
    const health = this.repository.findScopeHealth({
      sourceId: this.config.sourceId,
      scopeKey,
    });
    return {
      etag: health?.etag ?? null,
      lastModified: health?.lastModified ?? null,
    };
  }

  public checkpoint(scopeKey: FedScopeKey): CheckpointEnvelope | null {
    return this.repository.readCheckpoint({
      sourceId: this.config.sourceId,
      scopeKey,
    });
  }

  public complete(
    claim: FedScopeClaim,
    input: Omit<FedCompleteScopePollInput, "claim" | "nextDueAt">,
  ): void {
    this.repository.recordSuccess({
      ...input,
      claim,
      nextDueAt: addSeconds(
        input.completedAt,
        this.config.targetIntervalSeconds,
      ),
    });
  }

  public endpointIncident(claim: FedScopeClaim): void {
    this.repository.recordEndpointIncident({
      claim,
      at: this.clock.now(),
      status: 404,
    });
  }

  public deadLetter(claim: FedScopeClaim): void {
    const at = this.clock.now();
    this.repository.recordDeadLetter({
      claim,
      at,
      nextDueAt: addSeconds(at, this.config.targetIntervalSeconds),
    });
  }

  public release(claim: FedScopeClaim): void {
    this.repository.releaseLease(claim);
  }

  private acquire(
    scopeKey: FedScopeKey,
    workerId: string,
    now: UtcTimestamp,
  ): FedScopeClaimResult {
    const acquired = this.repository.acquireLease({
      sourceId: this.config.sourceId,
      scopeKey,
      workerId,
      now,
      expiresAt: addSeconds(now, this.config.leaseDurationSeconds),
    });
    return acquired
      ? {
          kind: "claimed",
          claim: {
            sourceId: this.config.sourceId,
            scopeKey,
            leaseOwner: workerId,
          },
        }
      : { kind: "lease_contended", scopeKey };
  }
}

function addSeconds(timestamp: UtcTimestamp, seconds: number): UtcTimestamp {
  return new Date(Date.parse(timestamp) + seconds * 1_000).toISOString();
}

function compareDue(left: FedDueScope, right: FedDueScope): number {
  const leftDue = left.nextDueAt ?? "";
  const rightDue = right.nextDueAt ?? "";
  if (leftDue !== rightDue) return leftDue.localeCompare(rightDue);
  return (
    requiredScopeOrder.indexOf(left.scopeKey) -
    requiredScopeOrder.indexOf(right.scopeKey)
  );
}
