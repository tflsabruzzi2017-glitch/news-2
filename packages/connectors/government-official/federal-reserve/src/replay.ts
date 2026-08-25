import type {
  DeadLetterJob,
  QuarantineRecord,
  ReplayState,
} from "../../../../contracts/src/index.js";
import type { StoredFedFilterDecision } from "../../../../infrastructure/src/sqlite/fed-ingestion-store.js";

export type FedReplayTargetKind = "quarantine" | "dead_letter" | "filter";
export type FedReplayHandlerResult = "resolved" | "blocked";
export type FedReplayResult =
  | FedReplayHandlerResult
  | "not_found"
  | "in_progress"
  | "already_resolved";

export interface FedReplayStore {
  findQuarantineRecord(id: string): QuarantineRecord | null;
  findDeadLetterJob(id: string): DeadLetterJob | null;
  findFilterDecision(id: string): StoredFedFilterDecision | null;
  transitionReplayState(
    kind: FedReplayTargetKind,
    id: string,
    from: ReplayState,
    to: ReplayState,
  ): boolean;
}

export interface FedReplayHandlers {
  readonly replayQuarantine: (
    record: QuarantineRecord,
  ) => Promise<FedReplayHandlerResult>;
  readonly replayDeadLetter: (
    job: DeadLetterJob,
  ) => Promise<FedReplayHandlerResult>;
  readonly replayFiltered: (
    decision: StoredFedFilterDecision,
  ) => Promise<FedReplayHandlerResult>;
}

/** Fed-specific replay coordinator. It deliberately contains no source classification. */
export class FedReplayService {
  public constructor(
    private readonly store: FedReplayStore,
    private readonly handlers: FedReplayHandlers,
  ) {}

  public replayQuarantine(id: string): Promise<FedReplayResult> {
    return this.replay(
      "quarantine",
      id,
      () => this.store.findQuarantineRecord(id),
      this.handlers.replayQuarantine,
    );
  }

  public replayDeadLetter(id: string): Promise<FedReplayResult> {
    return this.replay(
      "dead_letter",
      id,
      () => this.store.findDeadLetterJob(id),
      this.handlers.replayDeadLetter,
    );
  }

  public replayFiltered(id: string): Promise<FedReplayResult> {
    return this.replay(
      "filter",
      id,
      () => this.store.findFilterDecision(id),
      this.handlers.replayFiltered,
    );
  }

  private async replay<T extends { readonly replayState: ReplayState }>(
    kind: FedReplayTargetKind,
    id: string,
    load: () => T | null,
    handler: (record: T) => Promise<FedReplayHandlerResult>,
  ): Promise<FedReplayResult> {
    const record = load();
    if (record === null) return "not_found";
    if (record.replayState === "resolved") return "already_resolved";
    if (record.replayState === "in_progress") return "in_progress";
    if (
      !this.store.transitionReplayState(
        kind,
        id,
        record.replayState,
        "in_progress",
      )
    ) {
      return "in_progress";
    }
    try {
      const result = await handler(record);
      this.store.transitionReplayState(kind, id, "in_progress", result);
      return result;
    } catch (error) {
      this.store.transitionReplayState(kind, id, "in_progress", "available");
      throw error;
    }
  }
}
