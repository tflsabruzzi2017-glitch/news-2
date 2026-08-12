import type { UtcTimestamp } from "../../../../contracts/src/index.js";

export interface DueCikCandidate {
  readonly cik: string;
  readonly nextDueAt: UtcTimestamp | null;
  readonly lastAttemptedAt: UtcTimestamp | null;
  readonly consecutiveFailureCount: number;
}

export interface ClaimedCik extends DueCikCandidate {
  readonly sourceId: string;
  readonly leaseOwner: string;
  readonly leaseExpiresAt: UtcTimestamp;
}

export interface DueCikSelector {
  select(candidates: readonly DueCikCandidate[]): readonly DueCikCandidate[];
}

export interface SecSchedulerStore {
  listDue(sourceId: string, now: UtcTimestamp): readonly DueCikCandidate[];
  acquireLease(input: {
    readonly sourceId: string;
    readonly cik: string;
    readonly workerId: string;
    readonly now: UtcTimestamp;
    readonly expiresAt: UtcTimestamp;
  }): boolean;
  recordSuccess(input: {
    readonly claim: ClaimedCik;
    readonly completedAt: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
    readonly pollRunId: string;
    readonly etag: string | null;
    readonly lastModified: string | null;
    readonly bootstrapStatus: string;
    readonly bootstrapBoundary: string;
  }): void;
  recordCikIncident(input: {
    readonly claim: ClaimedCik;
    readonly at: UtcTimestamp;
    readonly status: 404;
  }): void;
  recordDeadLetter(input: {
    readonly claim: ClaimedCik;
    readonly at: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
  }): void;
}

export class DefaultDueCikSelector implements DueCikSelector {
  public select(
    candidates: readonly DueCikCandidate[],
  ): readonly DueCikCandidate[] {
    return [...candidates].sort(
      (left, right) =>
        compareNullable(left.nextDueAt, right.nextDueAt) ||
        compareNullable(left.lastAttemptedAt, right.lastAttemptedAt) ||
        left.cik.localeCompare(right.cik),
    );
  }
}

export class SecCikScheduler {
  private readonly options: {
    readonly sourceId: string;
    readonly store: SecSchedulerStore;
    readonly selector: DueCikSelector;
    readonly targetIntervalSeconds: number;
    readonly leaseDurationSeconds: number;
    readonly jitterSeconds: (cik: string) => number;
  };

  public constructor(options: {
    readonly sourceId: string;
    readonly store: SecSchedulerStore;
    readonly selector: DueCikSelector;
    readonly targetIntervalSeconds: number;
    readonly leaseDurationSeconds: number;
    readonly jitterSeconds: (cik: string) => number;
  }) {
    this.options = options;
  }

  public claimDue(input: {
    readonly now: UtcTimestamp;
    readonly workerId: string;
    readonly limit: number;
  }): readonly ClaimedCik[] {
    const selected = this.options.selector.select(
      this.options.store.listDue(this.options.sourceId, input.now),
    );
    const claims: ClaimedCik[] = [];
    const leaseExpiresAt = addSeconds(
      input.now,
      this.options.leaseDurationSeconds,
    );
    for (const candidate of selected) {
      if (claims.length >= input.limit) break;
      if (
        this.options.store.acquireLease({
          sourceId: this.options.sourceId,
          cik: candidate.cik,
          workerId: input.workerId,
          now: input.now,
          expiresAt: leaseExpiresAt,
        })
      ) {
        claims.push({
          ...candidate,
          sourceId: this.options.sourceId,
          leaseOwner: input.workerId,
          leaseExpiresAt,
        });
      }
    }
    return claims;
  }

  public completeSuccess(
    claim: ClaimedCik,
    result: {
      readonly completedAt: UtcTimestamp;
      readonly pollRunId: string;
      readonly etag: string | null;
      readonly lastModified: string | null;
      readonly bootstrapStatus: string;
      readonly bootstrapBoundary: string;
    },
  ): void {
    const jitter = Math.max(0, this.options.jitterSeconds(claim.cik));
    this.options.store.recordSuccess({
      claim,
      ...result,
      nextDueAt: addSeconds(
        result.completedAt,
        this.options.targetIntervalSeconds + jitter,
      ),
    });
  }

  public recordCikIncident(
    claim: ClaimedCik,
    at: UtcTimestamp,
    status: 404,
  ): void {
    this.options.store.recordCikIncident({ claim, at, status });
  }

  public recordDeadLetter(
    claim: ClaimedCik,
    at: UtcTimestamp,
    nextDueAt: UtcTimestamp,
  ): void {
    this.options.store.recordDeadLetter({ claim, at, nextDueAt });
  }
}

function addSeconds(timestamp: string, seconds: number): UtcTimestamp {
  return new Date(Date.parse(timestamp) + seconds * 1000).toISOString();
}

function compareNullable(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return left.localeCompare(right);
}
