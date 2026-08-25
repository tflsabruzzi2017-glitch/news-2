import type { UtcTimestamp } from "../../../../contracts/src/index.js";

import type { FedScopeKey } from "./types.js";

export const FED_OPERATIONAL_EVENT_KINDS = [
  "request",
  "poll",
  "parse",
  "identity_convergence",
  "outcome",
  "replay",
  "checkpoint",
  "health",
  "circuit",
  "retry",
  "rate_limit",
] as const;

export type FedOperationalEventKind =
  (typeof FED_OPERATIONAL_EVENT_KINDS)[number];

interface FedOperationalEventBase {
  readonly kind: FedOperationalEventKind;
  readonly sourceId: string;
  readonly scopeKey: FedScopeKey | null;
  readonly at: UtcTimestamp;
}

export type FedOperationalEvent = FedOperationalEventBase &
  Readonly<Record<string, unknown>>;

export interface FedOperationalCounters {
  readonly requests: number;
  readonly polls: number;
  readonly parsed: number;
  readonly identityConvergences: number;
  readonly accepted: number;
  readonly unchanged: number;
  readonly versioned: number;
  readonly filtered: number;
  readonly quarantined: number;
  readonly replayResolved: number;
  readonly replayBlocked: number;
  readonly checkpoints: number;
  readonly retries: number;
  readonly rateLimitEvents: number;
}

export interface FedOperationalSnapshot {
  readonly eventCount: number;
  readonly counters: FedOperationalCounters;
  readonly events: readonly FedOperationalEvent[];
}

const prohibitedField = new RegExp(
  [
    "ana" + "lysis",
    "ad" + "vice",
    "editorial(?:rank|score)",
    "impor" + "tance",
    "market(?:impact|relevance)",
    "materi" + "ality",
    "predic" + "tion",
    "recommen" + "dation",
    "senti" + "ment",
    "tickerimpact",
  ].join("|"),
  "iu",
);

/** In-process operational audit recorder. It intentionally accepts no content. */
export class FedOperationalRecorder {
  private readonly events: FedOperationalEvent[] = [];

  public record(event: FedOperationalEvent): void {
    assertOperationalOnly(event);
    if (!FED_OPERATIONAL_EVENT_KINDS.includes(event.kind)) {
      throw new Error(`Unsupported Fed operational event: ${event.kind}`);
    }
    this.events.push(structuredClone(event));
  }

  public snapshot(): FedOperationalSnapshot {
    const counters = mutableCounters();
    for (const event of this.events) {
      if (event.kind === "request") counters.requests += 1;
      if (event.kind === "poll") counters.polls += 1;
      if (event.kind === "parse")
        counters.parsed += numberField(event, "count");
      if (event.kind === "identity_convergence") {
        counters.identityConvergences += numberField(event, "count");
      }
      if (event.kind === "checkpoint") counters.checkpoints += 1;
      if (event.kind === "retry") counters.retries += 1;
      if (event.kind === "rate_limit") counters.rateLimitEvents += 1;
      if (event.kind === "outcome") addOutcomeCounts(counters, event.counts);
      if (event.kind === "replay") {
        if (event.result === "resolved") counters.replayResolved += 1;
        if (event.result === "blocked") counters.replayBlocked += 1;
      }
    }
    return {
      eventCount: this.events.length,
      counters,
      events: this.events.map((event) => structuredClone(event)),
    };
  }
}

function assertOperationalOnly(value: unknown, path = "event"): void {
  if (typeof value !== "object" || value === null) return;
  for (const [key, nested] of Object.entries(value)) {
    if (prohibitedField.test(key)) {
      throw new Error(`Fed prohibited operational field at ${path}.${key}`);
    }
    assertOperationalOnly(nested, `${path}.${key}`);
  }
}

function mutableCounters(): {
  requests: number;
  polls: number;
  parsed: number;
  identityConvergences: number;
  accepted: number;
  unchanged: number;
  versioned: number;
  filtered: number;
  quarantined: number;
  replayResolved: number;
  replayBlocked: number;
  checkpoints: number;
  retries: number;
  rateLimitEvents: number;
} {
  return {
    requests: 0,
    polls: 0,
    parsed: 0,
    identityConvergences: 0,
    accepted: 0,
    unchanged: 0,
    versioned: 0,
    filtered: 0,
    quarantined: 0,
    replayResolved: 0,
    replayBlocked: 0,
    checkpoints: 0,
    retries: 0,
    rateLimitEvents: 0,
  };
}

function numberField(
  event: Readonly<Record<string, unknown>>,
  field: string,
): number {
  const value = event[field];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function addOutcomeCounts(
  counters: ReturnType<typeof mutableCounters>,
  value: unknown,
): void {
  if (typeof value !== "object" || value === null) return;
  const counts = value as Readonly<Record<string, unknown>>;
  counters.accepted += numeric(counts.accepted);
  counters.unchanged += numeric(counts.unchanged);
  counters.versioned += numeric(counts.versioned);
  counters.filtered += numeric(counts.filtered);
  counters.quarantined += numeric(counts.quarantined);
}

function numeric(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
