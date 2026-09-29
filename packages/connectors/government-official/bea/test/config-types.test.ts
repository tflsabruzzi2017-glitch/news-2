import { describe, expect, it } from "vitest";

import {
  BEA_STAGE_A_SCOPE,
  BEA_V1_ALLOWLIST,
  beaAllowlistFingerprint,
} from "../src/config.js";

describe("BEA Stage A contracts and allowlist", () => {
  it("contains exactly the frozen six release artifacts", () => {
    expect(BEA_V1_ALLOWLIST).toEqual([
      "gdp_advance",
      "gdp_second",
      "gdp_third",
      "personal_income_outlays",
      "international_trade_monthly",
      "international_trade_annual_revision",
    ]);
    expect(beaAllowlistFingerprint()).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });

  it("declares the offline-only Stage A boundary", () => {
    expect(BEA_STAGE_A_SCOPE).toEqual({
      liveAccess: false,
      transport: false,
      persistence: false,
      scheduler: false,
      migration: false,
      censusImplementation: false,
    });
  });
});
