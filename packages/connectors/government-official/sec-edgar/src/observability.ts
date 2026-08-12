import type { UtcTimestamp } from "../../../../contracts/src/index.js";

export type SecOperationalEvent =
  | {
      readonly name: "sec_poll_completed";
      readonly at: UtcTimestamp;
      readonly cik: string;
      readonly outcome: string;
      readonly counts: Readonly<Record<string, number>>;
    }
  | {
      readonly name: "sec_request_outcome";
      readonly at: UtcTimestamp;
      readonly endpoint: string;
      readonly status: number | null;
      readonly attempts: number;
    }
  | {
      readonly name: "sec_filing_outcome";
      readonly at: UtcTimestamp;
      readonly cik: string;
      readonly accessionNumber: string;
      readonly outcome:
        | "accepted"
        | "unchanged"
        | "versioned"
        | "filtered"
        | "quarantined";
    }
  | {
      readonly name: "sec_health_snapshot";
      readonly at: UtcTimestamp;
      readonly healthyCiks: number;
      readonly degradedCiks: number;
      readonly pausedCiks: number;
      readonly quarantineBacklog: number;
      readonly deadLetterBacklog: number;
    };

export interface SecOperationalEventSink {
  emit(event: SecOperationalEvent): void;
}
export class InMemorySecOperationalEventSink
  implements SecOperationalEventSink
{
  public readonly events: SecOperationalEvent[] = [];
  public emit(event: SecOperationalEvent): void {
    this.events.push(event);
  }
}
