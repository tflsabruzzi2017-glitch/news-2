export {
  computeFullJitterDelayMs,
  parseRetryAfter,
} from "../../../../infrastructure/src/http/retry-policy.js";
export type { FullJitterOptions } from "../../../../infrastructure/src/http/retry-policy.js";

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function classifyRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUSES.has(status);
}
