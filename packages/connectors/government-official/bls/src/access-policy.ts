import {
  computeFullJitterDelayMs,
  hasAttemptsRemaining,
  parseRetryAfter,
} from "../../../../infrastructure/src/http/retry-policy.js";

import type { BlsEndpointRole } from "./client.js";

export type BlsHttpStatusDecision =
  | {
      readonly action: "retry";
      readonly classification: "transient" | "rate_limit";
    }
  | { readonly action: "open_access_control" }
  | { readonly action: "optional_incident" }
  | { readonly action: "source_incident" }
  | { readonly action: "reconciliation_incident" }
  | { readonly action: "terminal" };

const transientStatuses = new Set([408, 425, 500, 502, 503, 504]);

export function classifyBlsHttpStatus(
  status: number,
  role: BlsEndpointRole,
  independentEvidenceSufficient: boolean,
): BlsHttpStatusDecision {
  if (status === 429) return { action: "retry", classification: "rate_limit" };
  if (transientStatuses.has(status))
    return { action: "retry", classification: "transient" };
  if (status === 403) {
    return role === "optional_representation"
      ? { action: "optional_incident" }
      : { action: "open_access_control" };
  }
  if (status === 404) {
    if (role === "required_discovery") return { action: "source_incident" };
    if (role === "optional_representation")
      return { action: "optional_incident" };
    return independentEvidenceSufficient
      ? { action: "reconciliation_incident" }
      : { action: "terminal" };
  }
  return { action: "terminal" };
}

export { computeFullJitterDelayMs, hasAttemptsRemaining, parseRetryAfter };
