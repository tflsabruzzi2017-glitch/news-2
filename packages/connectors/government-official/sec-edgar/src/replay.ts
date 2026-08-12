import type {
  DeadLetterJob,
  QuarantineRecord,
} from "../../../../contracts/src/index.js";
import type { SqliteSecIngestionStore } from "../../../../infrastructure/src/sqlite/sec-ingestion-store.js";

export interface SecReplayHandlers {
  replayQuarantine(record: QuarantineRecord): Promise<"resolved" | "blocked">;
  replayDeadLetter(job: DeadLetterJob): Promise<"resolved" | "blocked">;
}

export type SecReplayResult =
  | "resolved"
  | "blocked"
  | "already_resolved"
  | "not_found"
  | "in_progress";

export class SecReplayService {
  public constructor(
    private readonly store: SqliteSecIngestionStore,
    private readonly handlers: SecReplayHandlers,
  ) {}
  public async replayQuarantine(id: string): Promise<SecReplayResult> {
    const record = this.store.findQuarantineRecord(id);
    if (record === null) return "not_found";
    if (record.replayState === "resolved") return "already_resolved";
    if (
      !this.store.transitionReplayState(
        "quarantine",
        id,
        record.replayState,
        "in_progress",
      )
    )
      return "in_progress";
    const result = await this.handlers.replayQuarantine(record);
    this.store.transitionReplayState("quarantine", id, "in_progress", result);
    return result;
  }
  public async replayDeadLetter(id: string): Promise<SecReplayResult> {
    const job = this.store.findDeadLetterJob(id);
    if (job === null) return "not_found";
    if (job.replayState === "resolved") return "already_resolved";
    if (
      !this.store.transitionReplayState(
        "dead_letter",
        id,
        job.replayState,
        "in_progress",
      )
    )
      return "in_progress";
    const result = await this.handlers.replayDeadLetter(job);
    this.store.transitionReplayState("dead_letter", id, "in_progress", result);
    return result;
  }
}
