import { describe, expect, it } from "vitest";

import {
  classifyRetryableStatus,
  computeFullJitterDelayMs,
  parseRetryAfter,
} from "../src/retry.js";

describe("SEC bounded retry policy", () => {
  it("computes injected full jitter within the exponential cap", () => {
    expect(
      computeFullJitterDelayMs({
        retryIndex: 0,
        baseMs: 100,
        capMs: 1_000,
        random: () => 0.5,
      }),
    ).toBe(50);
    expect(
      computeFullJitterDelayMs({
        retryIndex: 3,
        baseMs: 100,
        capMs: 500,
        random: () => 0.5,
      }),
    ).toBe(250);
    expect(
      computeFullJitterDelayMs({
        retryIndex: 5,
        baseMs: 100,
        capMs: 500,
        random: () => 0,
      }),
    ).toBe(0);
    expect(
      computeFullJitterDelayMs({
        retryIndex: 5,
        baseMs: 100,
        capMs: 500,
        random: () => 0.999,
      }),
    ).toBe(499);
  });

  it("classifies only approved transient statuses as retryable", () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(classifyRetryableStatus(status)).toBe(true);
    }
    for (const status of [200, 304, 400, 403, 404, 409, 501]) {
      expect(classifyRetryableStatus(status)).toBe(false);
    }
  });

  it("parses Retry-After seconds and HTTP dates without wall-clock access", () => {
    const now = "2026-08-12T00:00:00.000Z";
    expect(parseRetryAfter("5", now)).toBe("2026-08-12T00:00:05.000Z");
    expect(parseRetryAfter("Wed, 12 Aug 2026 00:00:07 GMT", now)).toBe(
      "2026-08-12T00:00:07.000Z",
    );
    expect(parseRetryAfter("-1", now)).toBeNull();
    expect(parseRetryAfter("not-a-date", now)).toBeNull();
  });
});
