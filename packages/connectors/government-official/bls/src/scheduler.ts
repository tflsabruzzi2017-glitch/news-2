import type { UtcTimestamp } from "../../../../contracts/src/index.js";
import type { BlsScopeKey } from "./client.js";

export function targetIntervalForBlsScope(input: {
  readonly scopeKey: BlsScopeKey;
  readonly now: UtcTimestamp;
  readonly scheduledFor: UtcTimestamp | null;
}): number {
  if (!input.scopeKey.startsWith("rss:")) return 21_600;
  if (input.scheduledFor === null) return 300;
  const difference = Date.parse(input.now) - Date.parse(input.scheduledFor);
  return difference >= -10 * 60_000 && difference <= 20 * 60_000 ? 60 : 300;
}
