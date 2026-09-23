import { existsSync, readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isFederalReserveLiveEnabled } from "../../apps/worker/src/federal-reserve-live-transport.js";
import { isBlsLiveEnabled } from "../../apps/worker/src/bls-live-transport.js";

describe("normal CI excludes live official-source access", () => {
  it("keeps live-smoke opt-in out of normal scripts and CI workflows", () => {
    const packageJson = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    for (const [name, command] of Object.entries(packageJson.scripts)) {
      if (name === "sec-edgar:live-smoke") continue;
      expect(command, name).not.toMatch(
        /live-smoke|SEC_EDGAR_LIVE_ENABLED|FEDERAL_RESERVE_LIVE_ENABLED|BLS_LIVE_ENABLED|BEA_LIVE_ENABLED|CENSUS_LIVE_ENABLED/u,
      );
    }
    for (const path of globSync(".github/workflows/*.{yml,yaml}")) {
      if (!existsSync(path)) continue;
      const workflow = readFileSync(path, "utf8");
      expect(workflow).not.toMatch(
        /(?:sec-edgar|federal-reserve|bls|bea|census):live-smoke|(?:SEC_EDGAR|FEDERAL_RESERVE|BLS|BEA|CENSUS)_LIVE_ENABLED\s*:\s*(?:1|true)/u,
      );
    }
  });

  it("keeps BLS, BEA, and Census live flags absent throughout Stage C", () => {
    expect(process.env.BLS_LIVE_ENABLED).toBeUndefined();
    expect(process.env.BEA_LIVE_ENABLED).toBeUndefined();
    expect(process.env.CENSUS_LIVE_ENABLED).toBeUndefined();
    const blsComposition = readFileSync(
      new URL("../../apps/worker/src/bls-composition.ts", import.meta.url),
      "utf8",
    );
    expect(blsComposition).not.toMatch(
      /BLS_LIVE_ENABLED|fetch\(|node:https|node:http/u,
    );
  });
  it("keeps the D0.5 BLS gate exact and outside normal scripts", () => {
    expect(isBlsLiveEnabled({ BLS_LIVE_ENABLED: "true" })).toBe(true);
    for (const value of ["", "false", "0", "1", "yes", "TRUE"]) {
      expect(isBlsLiveEnabled({ BLS_LIVE_ENABLED: value })).toBe(false);
    }
    const cli = readFileSync(
      new URL("../../apps/worker/src/bls-cli.ts", import.meta.url),
      "utf8",
    );
    expect(cli).toContain('command === "controlled-smoke"');
    expect(cli).not.toMatch(/setInterval|cron/iu);
  });
  it("retains the deterministic network guard in every normal Vitest project", () => {
    const config = readFileSync(
      new URL("../../vitest.config.ts", import.meta.url),
      "utf8",
    );
    expect(config).toContain('setupFiles: ["./test/helpers/no-network.ts"]');
    expect(config).toContain('"**/live-smoke/**"');
  });

  it("keeps Federal Reserve live transport fail-closed without exact opt-in", () => {
    expect(isFederalReserveLiveEnabled({})).toBe(false);
    expect(
      isFederalReserveLiveEnabled({ FEDERAL_RESERVE_LIVE_ENABLED: "true" }),
    ).toBe(true);
    for (const value of ["", "false", "0", "1", "yes", "TRUE"]) {
      expect(
        isFederalReserveLiveEnabled({
          FEDERAL_RESERVE_LIVE_ENABLED: value,
        }),
      ).toBe(false);
    }
    const source = readFileSync(
      new URL(
        "../../apps/worker/src/federal-reserve-composition.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).not.toMatch(/node:https|node:http/u);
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
