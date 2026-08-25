import type { UtcTimestamp } from "../../../contracts/src/index.js";

export interface ExponentialBackoffOptions {
  readonly retryIndex: number;
  readonly baseMs: number;
  readonly capMs: number;
}

export interface FullJitterOptions extends ExponentialBackoffOptions {
  readonly random: () => number;
}

export function computeExponentialBackoffLimitMs(
  options: ExponentialBackoffOptions,
): number {
  return Math.min(options.capMs, options.baseMs * 2 ** options.retryIndex);
}

export function computeFullJitterDelayMs(options: FullJitterOptions): number {
  return Math.floor(
    clampRandom(options.random()) * computeExponentialBackoffLimitMs(options),
  );
}

export function parseRetryAfter(
  value: string | undefined,
  now: UtcTimestamp,
): UtcTimestamp | null {
  if (value === undefined) return null;
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return null;
  if (/^\d+$/u.test(value.trim())) {
    return new Date(nowMs + Number(value.trim()) * 1000).toISOString();
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp >= nowMs
    ? new Date(timestamp).toISOString()
    : null;
}

export function hasAttemptsRemaining(
  completedAttempts: number,
  maximumAttempts: number,
): boolean {
  return completedAttempts < maximumAttempts;
}

function clampRandom(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(value, 1 - Number.EPSILON));
}
