import { describe, expect, it } from "vitest";

import {
  BLS_POLL_EVIDENCE_MAX_BYTES,
  BLS_POLL_EVIDENCE_MAX_DECISIONS,
  parseBlsPollEvidence,
  serializeBlsPollEvidence,
} from "../src/poll-evidence.js";

describe("bls-poll-evidence-v1", () => {
  it("round-trips a deterministic bounded provider-specific envelope and legacy rows", () => {
    const input = {
      schemaVersion: "bls-poll-evidence-v1" as const,
      outcomeCounts: {
        accepted: 1,
        unchanged: 2,
        versioned: 0,
        excluded: 1,
        quarantined: 0,
      },
      auditDecisions: [
        {
          decisionId: "d1",
          scopeKey: "rss:cpi",
          reason: "NON_ALLOWLISTED_FAMILY",
          rulesetVersion: "v1",
          configurationFingerprint: "sha256:x",
          safeOfficialReference: "https://www.bls.gov/feed/cpi.rss",
          firstObservedAt: "2026-09-21T12:00:00.000Z",
          lastObservedAt: "2026-09-21T12:00:00.000Z",
        },
      ],
    };
    const serialized = serializeBlsPollEvidence(input);
    expect(Buffer.byteLength(serialized)).toBeLessThan(
      BLS_POLL_EVIDENCE_MAX_BYTES,
    );
    expect(parseBlsPollEvidence(serialized)).toEqual(input);
    expect(parseBlsPollEvidence("{}")).toEqual({});
  });

  it("accepts exactly 256 decisions and fails closed above the count bound without truncation", () => {
    const decision = {
      decisionId: "d",
      scopeKey: "rss:cpi",
      reason: "NON_ALLOWLISTED_FAMILY",
      rulesetVersion: "v1",
      configurationFingerprint: "sha256:x",
      safeOfficialReference: null,
      firstObservedAt: "2026-09-21T12:00:00.000Z",
      lastObservedAt: "2026-09-21T12:00:00.000Z",
    };
    const base = {
      schemaVersion: "bls-poll-evidence-v1" as const,
      outcomeCounts: {
        accepted: 0,
        unchanged: 0,
        versioned: 0,
        excluded: 0,
        quarantined: 0,
      },
    };
    expect(() =>
      serializeBlsPollEvidence({
        ...base,
        auditDecisions: Array.from(
          { length: BLS_POLL_EVIDENCE_MAX_DECISIONS },
          (_, index) => ({ ...decision, decisionId: `d${String(index)}` }),
        ),
      }),
    ).not.toThrow();
    expect(() =>
      serializeBlsPollEvidence({
        ...base,
        auditDecisions: Array.from(
          { length: BLS_POLL_EVIDENCE_MAX_DECISIONS + 1 },
          (_, index) => ({ ...decision, decisionId: `d${String(index)}` }),
        ),
      }),
    ).toThrow(/decision limit/u);
  });

  it("fails closed above 128 KiB", () => {
    const huge = "x".repeat(BLS_POLL_EVIDENCE_MAX_BYTES);
    expect(() =>
      serializeBlsPollEvidence({
        schemaVersion: "bls-poll-evidence-v1",
        outcomeCounts: {
          accepted: 0,
          unchanged: 0,
          versioned: 0,
          excluded: 1,
          quarantined: 0,
        },
        auditDecisions: [
          {
            decisionId: "d",
            scopeKey: "rss:cpi",
            reason: huge,
            rulesetVersion: "v1",
            configurationFingerprint: "sha256:x",
            safeOfficialReference: null,
            firstObservedAt: "2026-09-21T12:00:00.000Z",
            lastObservedAt: "2026-09-21T12:00:00.000Z",
          },
        ],
      }),
    ).toThrow(/byte limit/u);
  });
});
