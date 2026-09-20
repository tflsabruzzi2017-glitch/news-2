import { readFileSync } from "node:fs";

export function blsFixture(path: string): string {
  return readFileSync(
    new URL(`../../../../../test/fixtures/bls/${path}`, import.meta.url),
    "utf8",
  );
}

export const observedAt = "2026-09-20T15:30:00.000Z";
export const retrievedAt = "2026-09-20T15:31:00.000Z";
