import type {
  DeadLetterJob,
  QuarantineRecord,
  ReplayState,
} from "../../../../contracts/src/index.js";

export interface BlsReplayStore {
  findQuarantineRecord(id: string): QuarantineRecord | null;
  findDeadLetterJob(id: string): DeadLetterJob | null;
  transitionReplayState(
    kind: "quarantine" | "dead_letter",
    id: string,
    from: ReplayState,
    to: ReplayState,
  ): boolean;
}
export type BlsReplayHandlerResult = "resolved" | "blocked";
export type BlsReplayResult =
  | BlsReplayHandlerResult
  | "not_found"
  | "in_progress"
  | "already_resolved";

export class BlsReplayService {
  public constructor(
    private readonly store: BlsReplayStore,
    private readonly handlers: {
      replayQuarantine: (
        value: QuarantineRecord,
      ) => Promise<BlsReplayHandlerResult>;
      replayDeadLetter: (
        value: DeadLetterJob,
      ) => Promise<BlsReplayHandlerResult>;
    },
  ) {}
  public replayQuarantine(id: string): Promise<BlsReplayResult> {
    return this.replay(
      "quarantine",
      id,
      () => this.store.findQuarantineRecord(id),
      this.handlers.replayQuarantine,
    );
  }
  public replayDeadLetter(id: string): Promise<BlsReplayResult> {
    return this.replay(
      "dead_letter",
      id,
      () => this.store.findDeadLetterJob(id),
      this.handlers.replayDeadLetter,
    );
  }
  private async replay<T extends { readonly replayState: ReplayState }>(
    kind: "quarantine" | "dead_letter",
    id: string,
    load: () => T | null,
    handler: (value: T) => Promise<BlsReplayHandlerResult>,
  ): Promise<BlsReplayResult> {
    const value = load();
    if (value === null) return "not_found";
    if (value.replayState === "resolved") return "already_resolved";
    if (
      value.replayState === "in_progress" ||
      !this.store.transitionReplayState(
        kind,
        id,
        value.replayState,
        "in_progress",
      )
    )
      return "in_progress";
    try {
      const result = await handler(value);
      this.store.transitionReplayState(kind, id, "in_progress", result);
      return result;
    } catch (error: unknown) {
      this.store.transitionReplayState(kind, id, "in_progress", "available");
      throw error;
    }
  }
}
