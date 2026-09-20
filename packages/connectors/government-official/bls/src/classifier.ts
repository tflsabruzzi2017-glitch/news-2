import { createHash } from "node:crypto";

import {
  BLS_PROGRAM_KEYS,
  type BlsProgramClassification,
  type BlsProgramKey,
} from "./types.js";

export const BLS_ALLOWLIST_VERSION = "bls-v1-release-allowlist-v1" as const;

export function blsAllowlistFingerprint(): string {
  return `sha256:${createHash("sha256")
    .update(`${BLS_ALLOWLIST_VERSION}|${BLS_PROGRAM_KEYS.join("|")}`)
    .digest("hex")}`;
}

export function classifyBlsRelease(input: {
  readonly program: BlsProgramClassification;
  readonly discoveredProgram: string;
}):
  | {
      readonly kind: "allowlisted";
      readonly program: BlsProgramKey;
      readonly rulesetVersion: typeof BLS_ALLOWLIST_VERSION;
      readonly configurationFingerprint: string;
    }
  | {
      readonly kind: "excluded";
      readonly reason: "NON_ALLOWLISTED_FAMILY";
      readonly rulesetVersion: typeof BLS_ALLOWLIST_VERSION;
      readonly configurationFingerprint: string;
    }
  | {
      readonly kind: "provenance_inconsistency";
      readonly reason: "PROGRAM_SCOPE_CONFLICT";
    } {
  if (input.program === "excluded") {
    return {
      kind: "excluded",
      reason: "NON_ALLOWLISTED_FAMILY",
      rulesetVersion: BLS_ALLOWLIST_VERSION,
      configurationFingerprint: blsAllowlistFingerprint(),
    };
  }
  if (input.discoveredProgram !== input.program) {
    return {
      kind: "provenance_inconsistency",
      reason: "PROGRAM_SCOPE_CONFLICT",
    };
  }
  return {
    kind: "allowlisted",
    program: input.program,
    rulesetVersion: BLS_ALLOWLIST_VERSION,
    configurationFingerprint: blsAllowlistFingerprint(),
  };
}
