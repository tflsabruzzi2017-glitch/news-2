import { describe, expect, it } from "vitest";

import {
  FED_OPERATIONAL_EVENT_KINDS,
  FedOperationalRecorder,
} from "../src/observability.js";

describe("Federal Reserve operational observability", () => {
  it("accepts only the approved operational event vocabulary", () => {
    expect(FED_OPERATIONAL_EVENT_KINDS).toEqual([
      "request",
      "poll",
      "parse",
      "identity_convergence",
      "outcome",
      "replay",
      "checkpoint",
      "health",
      "circuit",
      "retry",
      "rate_limit",
    ]);
    const recorder = new FedOperationalRecorder();
    recorder.record({
      kind: "outcome",
      sourceId: "federal_reserve_board",
      scopeKey: "press_other",
      at: "2026-08-25T00:00:00.000Z",
      counts: {
        accepted: 1,
        unchanged: 2,
        versioned: 3,
        filtered: 4,
        quarantined: 5,
      },
    });
    recorder.record({
      kind: "replay",
      sourceId: "federal_reserve_board",
      scopeKey: "press_other",
      at: "2026-08-25T00:01:00.000Z",
      targetKind: "filter",
      result: "resolved",
    });
    expect(recorder.snapshot()).toMatchObject({
      eventCount: 2,
      counters: {
        accepted: 1,
        unchanged: 2,
        versioned: 3,
        filtered: 4,
        quarantined: 5,
        replayResolved: 1,
      },
    });
  });

  it("rejects prohibited product-semantics fields at the audit boundary", () => {
    const recorder = new FedOperationalRecorder();
    expect(() =>
      recorder.record({
        kind: "health",
        sourceId: "federal_reserve_board",
        scopeKey: null,
        at: "2026-08-25T00:00:00.000Z",
        status: "healthy",
        materialityScore: 0.9,
      } as never),
    ).toThrow(/prohibited operational field/u);
    expect(JSON.stringify(recorder.snapshot())).not.toMatch(
      /sentiment|materiality|importance|prediction|recommendation|advice|editorialRank/iu,
    );
  });
});
