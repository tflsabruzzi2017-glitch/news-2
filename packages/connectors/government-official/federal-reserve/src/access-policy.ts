import {
  computeFullJitterDelayMs,
  hasAttemptsRemaining,
  parseRetryAfter,
  type FullJitterOptions,
} from "../../../../infrastructure/src/http/retry-policy.js";

import type { FedEndpointKind } from "./client.js";

export type FedHttpStatusDecision =
  | {
      readonly action: "retry";
      readonly classification: "transient" | "rate_limit";
    }
  | { readonly action: "open_circuit" }
  | { readonly action: "endpoint_incident" }
  | { readonly action: "reconciliation_incident" }
  | { readonly action: "terminal" };

const transientStatuses = new Set([408, 425, 500, 502, 503, 504]);

export function classifyFedHttpStatus(
  status: number,
  endpointKind: FedEndpointKind,
): FedHttpStatusDecision {
  if (status === 429) {
    return { action: "retry", classification: "rate_limit" };
  }
  if (transientStatuses.has(status)) {
    return { action: "retry", classification: "transient" };
  }
  if (status === 403) return { action: "open_circuit" };
  if (status === 404) {
    return endpointKind === "artifact_page"
      ? { action: "reconciliation_incident" }
      : { action: "endpoint_incident" };
  }
  return { action: "terminal" };
}

export function computeFedRetryDelayMs(options: FullJitterOptions): number {
  return computeFullJitterDelayMs(options);
}

export function fedRetryAfterPauseUntil(
  value: string | undefined,
  now: string,
): string | null {
  return parseRetryAfter(value, now);
}

export function fedHasAttemptsRemaining(
  completedAttempts: number,
  maximumAttempts: number,
): boolean {
  return hasAttemptsRemaining(completedAttempts, maximumAttempts);
}
