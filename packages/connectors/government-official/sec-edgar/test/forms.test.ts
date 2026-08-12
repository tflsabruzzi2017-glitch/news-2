import { describe, expect, it } from "vitest";

import { evaluateExactForm } from "../src/eligibility.js";

describe("exact SEC form eligibility", () => {
  it.each([
    ["8-K", ["8-K"], true],
    ["8-K/A", ["8-K"], false],
    ["10-K/A", ["10-K"], false],
    ["10-Q/A", ["10-Q"], false],
    ["SC 13D/A", ["SC 13D"], false],
    ["SC 13G/A", ["SC 13G"], false],
    ["8-K/A", ["8-K", "8-K/A"], true],
    ["SC 13D/A", ["SC 13D/A"], true],
  ])(
    "matches %s against configuration exactly",
    (form, allowlist, eligible) => {
      expect(evaluateExactForm(form, allowlist, "sha256:allowlist")).toEqual(
        eligible
          ? { kind: "eligible_form", exactForm: form }
          : {
              kind: "filtered_form",
              exactForm: form,
              decision: "filtered_form",
              allowlistFingerprint: "sha256:allowlist",
            },
      );
    },
  );
});
