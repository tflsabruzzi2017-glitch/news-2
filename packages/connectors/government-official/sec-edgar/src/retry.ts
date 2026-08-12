import type { UtcTimestamp } from "../../../../contracts/src/index.js";

export interface FullJitterOptions {
  readonly retryIndex: number;
  readonly baseMs: number;
  readonly capMs: number;
  readonly random: () => number;
}

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function computeFullJitterDelayMs(options: FullJitterOptions): number {
  const maximum = Math.min(
    options.capMs,
    options.baseMs * 2 ** options.retryIndex,
  );
  return Math.floor(clampRandom(options.random()) * maximum);
}

export function classifyRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUSES.has(status);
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

function clampRandom(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(value, 1 - Number.EPSILON));
}
