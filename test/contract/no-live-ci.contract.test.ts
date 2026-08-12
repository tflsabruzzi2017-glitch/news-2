import { existsSync, readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
describe("normal CI excludes live SEC access", () => {
  it("keeps live-smoke opt-in out of normal scripts and CI workflows", () => {
    const packageJson = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    for (const [name, command] of Object.entries(packageJson.scripts)) {
      if (name === "sec-edgar:live-smoke") continue;
      expect(command, name).not.toMatch(/live-smoke|SEC_EDGAR_LIVE_ENABLED/u);
    }
    for (const path of globSync(".github/workflows/*.{yml,yaml}")) {
      if (!existsSync(path)) continue;
      const workflow = readFileSync(path, "utf8");
      expect(workflow).not.toMatch(
        /sec-edgar:live-smoke|SEC_EDGAR_LIVE_ENABLED\s*:\s*(?:1|true)/u,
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
});
