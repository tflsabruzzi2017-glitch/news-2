import { readFileSync } from "node:fs";

export function fixture(name: string): string {
  return readFileSync(
    new URL(`../../../../../test/fixtures/bea/raw/${name}`, import.meta.url),
    "utf8",
  );
}

export const retrievedAt = "2026-09-29T00:00:00.000Z";
export const observedAt = "2026-09-29T00:00:01.000Z";
