import { describe, expect, it } from "vitest";

import type { Clock } from "../../../../contracts/src/index.js";
import type {
  FedCompleteScopePollInput,
  FedDueScope,
  FedSchedulerRepository,
  FedScopeClaim,
  FedScopeHealthRecord,
  FedScopeKeyReference,
} from "../../../../infrastructure/src/sqlite/fed-scheduler-store.js";
import {
  FedScopeSchedulingService,
  type FedScheduleConfig,
} from "../src/scheduler.js";

class FixedClock implements Clock {
  public now(): string {
    return "2026-08-25T01:00:00.000Z";
  }
}

class FakeSchedulerRepository implements FedSchedulerRepository {
  public due: FedDueScope[] = [];
  public allowed = true;
  public leases = new Map<string, string>();
  public released: FedScopeClaim[] = [];
  public health = new Map<string, FedScopeHealthRecord>();
  public successes: FedCompleteScopePollInput[] = [];
  public endpointIncidents: string[] = [];
  public deadLetters: string[] = [];

  public configureScope(): void {}
  public listDue(): readonly FedDueScope[] {
    return this.due.filter(({ scopeKey }) => !this.leases.has(scopeKey));
  }
  public acquireLease(input: {
    readonly scopeKey: FedScopeClaim["scopeKey"];
    readonly workerId: string;
  }): boolean {
    if (this.leases.has(input.scopeKey)) return false;
    this.leases.set(input.scopeKey, input.workerId);
    return true;
  }
  public releaseLease(input: FedScopeClaim): void {
    if (this.leases.get(input.scopeKey) === input.leaseOwner) {
      this.leases.delete(input.scopeKey);
      this.released.push(input);
    }
  }
  public recordSuccess(input: FedCompleteScopePollInput): void {
    this.successes.push(input);
    this.leases.delete(input.claim.scopeKey);
  }
  public recordEndpointIncident(input: {
    readonly claim: FedScopeClaim;
  }): void {
    this.endpointIncidents.push(input.claim.scopeKey);
    this.leases.delete(input.claim.scopeKey);
  }
  public recordDeadLetter(input: { readonly claim: FedScopeClaim }): void {
    this.deadLetters.push(input.claim.scopeKey);
    this.leases.delete(input.claim.scopeKey);
  }
  public findScopeHealth(
    key: FedScopeKeyReference,
  ): FedScopeHealthRecord | null {
    return this.health.get(key.scopeKey) ?? null;
  }
  public readCheckpoint(): null {
    return null;
  }
  public openCircuit(): void {
    this.allowed = false;
  }
  public isRequestAllowed(): boolean {
    return this.allowed;
  }
}

describe("Federal Reserve scheduling service", () => {
  it("claims required scopes before optional Other when equally due", () => {
    const repository = new FakeSchedulerRepository();
    repository.due = [
      due("press_other"),
      due("speeches"),
      due("press_monetary"),
    ];
    const service = scheduling(repository);
    expect(service.claimNext("worker-1", true)).toMatchObject({
      kind: "claimed",
      claim: { scopeKey: "press_monetary" },
    });
  });

  it("treats 60 seconds as a target and permits budget deferral without state mutation", () => {
    const repository = new FakeSchedulerRepository();
    repository.due = [due("press_monetary")];
    const service = scheduling(repository);
    expect(service.claimNext("worker-1", false)).toEqual({
      kind: "deferred_global_budget",
      dueScopeCount: 1,
    });
    expect(repository.leases.size).toBe(0);
    expect(service.config.targetIntervalSeconds).toBe(60);
    expect(service.config.cadenceSemantics).toBe("target_not_guaranteed");
  });

  it("does not starve an optional scope that became due earlier", () => {
    const repository = new FakeSchedulerRepository();
    repository.due = [
      { ...due("press_monetary"), nextDueAt: "2026-08-25T00:59:00.000Z" },
      { ...due("press_other"), nextDueAt: "2026-08-25T00:58:00.000Z" },
    ];
    expect(scheduling(repository).claimNext("worker-1", true)).toMatchObject({
      kind: "claimed",
      claim: { scopeKey: "press_other" },
    });
  });

  it("does not claim scopes while the connector-wide access circuit is open", () => {
    const repository = new FakeSchedulerRepository();
    repository.due = [due("speeches")];
    repository.allowed = false;
    expect(scheduling(repository).claimNext("worker-1", true)).toEqual({
      kind: "circuit_open",
    });
    expect(repository.leases.size).toBe(0);
  });

  it("preserves lease exclusivity and gracefully releases owned leases", () => {
    const repository = new FakeSchedulerRepository();
    repository.due = [due("testimony")];
    const service = scheduling(repository);
    const first = service.claimNext("worker-1", true);
    expect(first.kind).toBe("claimed");
    expect(service.claimNext("worker-2", true)).toEqual({
      kind: "no_due_scope",
    });
    if (first.kind === "claimed") service.release(first.claim);
    expect(repository.released).toEqual([
      expect.objectContaining({
        scopeKey: "testimony",
        leaseOwner: "worker-1",
      }),
    ]);
  });

  it("keeps endpoint incidents and optional Other failure local", () => {
    const repository = new FakeSchedulerRepository();
    repository.due = [due("press_other"), due("speeches")];
    const service = scheduling(repository);
    const other = service.claimScope("press_other", "worker-other");
    expect(other.kind).toBe("claimed");
    if (other.kind === "claimed") service.endpointIncident(other.claim);
    expect(repository.endpointIncidents).toEqual(["press_other"]);
    expect(service.claimScope("speeches", "worker-speech").kind).toBe(
      "claimed",
    );
    expect(repository.allowed).toBe(true);
  });
});

function scheduling(repository: FakeSchedulerRepository) {
  return new FedScopeSchedulingService(repository, new FixedClock(), config());
}

function config(): FedScheduleConfig {
  return {
    sourceId: "federal_reserve_board",
    targetIntervalSeconds: 60,
    leaseDurationSeconds: 30,
    cadenceSemantics: "target_not_guaranteed",
  };
}

function due(scopeKey: FedDueScope["scopeKey"]): FedDueScope {
  return {
    scopeKey,
    nextDueAt: "2026-08-25T00:59:00.000Z",
    lastAttemptedAt: null,
    consecutiveFailureCount: 0,
  };
}
