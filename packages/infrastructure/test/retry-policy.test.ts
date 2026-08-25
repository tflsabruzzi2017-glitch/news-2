import { describe, expect, it } from "vitest";

import {
  computeExponentialBackoffLimitMs,
  computeFullJitterDelayMs,
  hasAttemptsRemaining,
  parseRetryAfter,
} from "../src/http/retry-policy.js";

describe("provider-neutral retry calculations", () => {
  it("computes a capped exponential limit without source semantics", () => {
    expect(
      computeExponentialBackoffLimitMs({
        retryIndex: 0,
        baseMs: 100,
        capMs: 1_000,
      }),
    ).toBe(100);
    expect(
      computeExponentialBackoffLimitMs({
        retryIndex: 3,
        baseMs: 100,
        capMs: 1_000,
      }),
    ).toBe(800);
    expect(
      computeExponentialBackoffLimitMs({
        retryIndex: 5,
        baseMs: 100,
        capMs: 500,
      }),
    ).toBe(500);
  });

  it("applies injected full jitter within the exponential limit", () => {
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
        retryIndex: 5,
        baseMs: 100,
        capMs: 500,
        random: () => 0.999,
      }),
    ).toBe(499);
    expect(
      computeFullJitterDelayMs({
        retryIndex: 5,
        baseMs: 100,
        capMs: 500,
        random: () => Number.NaN,
      }),
    ).toBe(0);
  });

  it("parses Retry-After seconds and dates against injected time", () => {
    const now = "2026-08-25T00:00:00.000Z";
    expect(parseRetryAfter(" 5 ", now)).toBe("2026-08-25T00:00:05.000Z");
    expect(parseRetryAfter("Tue, 25 Aug 2026 00:00:07 GMT", now)).toBe(
      "2026-08-25T00:00:07.000Z",
    );
    expect(parseRetryAfter(undefined, now)).toBeNull();
    expect(parseRetryAfter("-1", now)).toBeNull();
    expect(parseRetryAfter("Mon, 24 Aug 2026 23:59:59 GMT", now)).toBeNull();
    expect(parseRetryAfter("not-a-date", now)).toBeNull();
    expect(parseRetryAfter("5", "invalid-now")).toBeNull();
  });

  it("reports whether a bounded attempt budget remains", () => {
    expect(hasAttemptsRemaining(0, 4)).toBe(true);
    expect(hasAttemptsRemaining(3, 4)).toBe(true);
    expect(hasAttemptsRemaining(4, 4)).toBe(false);
    expect(hasAttemptsRemaining(5, 4)).toBe(false);
  });
});
