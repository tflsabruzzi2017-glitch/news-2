import { hash, stableStringify } from "./shared.js";
import { BEA_FAMILIES } from "./types.js";

export const BEA_V1_ALLOWLIST = BEA_FAMILIES;
export const BEA_ALLOWLIST_VERSION = "bea-v1-allowlist-2026-09-29" as const;
export const BEA_STAGE_A_SCOPE = Object.freeze({
  liveAccess: false,
  transport: false,
  persistence: false,
  scheduler: false,
  migration: false,
  censusImplementation: false,
});

export function beaAllowlistFingerprint(): string {
  return hash(
    stableStringify({
      version: BEA_ALLOWLIST_VERSION,
      families: BEA_V1_ALLOWLIST,
    }),
  );
}
