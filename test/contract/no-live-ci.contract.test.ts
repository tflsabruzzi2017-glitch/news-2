import { existsSync, readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertFederalReserveLiveAccessDisabled } from "../../apps/worker/src/federal-reserve-composition.js";

describe("normal CI excludes live SEC and Federal Reserve access", () => {
  it("keeps live-smoke opt-in out of normal scripts and CI workflows", () => {
    const packageJson = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    for (const [name, command] of Object.entries(packageJson.scripts)) {
      if (name === "sec-edgar:live-smoke") continue;
      expect(command, name).not.toMatch(
        /live-smoke|SEC_EDGAR_LIVE_ENABLED|FEDERAL_RESERVE_LIVE_ENABLED/u,
      );
    }
    for (const path of globSync(".github/workflows/*.{yml,yaml}")) {
      if (!existsSync(path)) continue;
      const workflow = readFileSync(path, "utf8");
      expect(workflow).not.toMatch(
        /(?:sec-edgar|federal-reserve):live-smoke|(?:SEC_EDGAR|FEDERAL_RESERVE)_LIVE_ENABLED\s*:\s*(?:1|true)/u,
      );
    }
  });
  it("retains the deterministic network guard in every normal Vitest project", () => {
    const config = readFileSync(
      new URL("../../vitest.config.ts", import.meta.url),
      "utf8",
    );
    expect(config).toContain('setupFiles: ["./test/helpers/no-network.ts"]');
    expect(config).toContain('"**/live-smoke/**"');
  });

  it("keeps Federal Reserve live transport fail-closed in normal runtime", () => {
    expect(() => assertFederalReserveLiveAccessDisabled({})).not.toThrow();
    expect(() =>
      assertFederalReserveLiveAccessDisabled({
        FEDERAL_RESERVE_LIVE_ENABLED: "true",
      }),
    ).toThrow(/fail-closed/u);
    expect(() =>
      assertFederalReserveLiveAccessDisabled({
        FEDERAL_RESERVE_LIVE_ENABLED: "false",
      }),
    ).toThrow(/fail-closed/u);
    const source = readFileSync(
      new URL(
        "../../apps/worker/src/federal-reserve-composition.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).not.toMatch(/\bfetch\s*\(|node:https|node:http/u);
  });

  it("keeps the Fed live checklist documentary and outside executable scripts", () => {
    const checklist = readFileSync(
      new URL(
        "../../docs/connectors/federal-reserve-live-smoke-checklist.md",
        import.meta.url,
      ),
      "utf8",
    );
    expect(checklist).toContain("separate approval");
    expect(checklist).toContain("FEDERAL_RESERVE_LIVE_ENABLED");
    expect(checklist).toContain("Do not execute");
  });
});
