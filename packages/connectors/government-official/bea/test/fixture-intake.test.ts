import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface Entry {
  filename: string;
  sha256: string;
  size_bytes: number;
  capture_classification: string;
  source_url: string;
  byte_preserved: boolean;
  transport_evidence_status: string;
}

const root = new URL("../../../../../test/fixtures/bea/", import.meta.url);
const manifest = JSON.parse(
  readFileSync(new URL("manifest.json", root), "utf8"),
) as { entries: Entry[]; excluded_input: { filename: string } };

describe("BEA external fixture intake", () => {
  it("preserves all nine raw fixtures byte-for-byte", () => {
    expect(manifest.entries).toHaveLength(9);
    for (const entry of manifest.entries) {
      const raw = readFileSync(new URL(`raw/${entry.filename}`, root));
      expect(statSync(new URL(`raw/${entry.filename}`, root)).size).toBe(
        entry.size_bytes,
      );
      expect(createHash("sha256").update(raw).digest("hex")).toBe(entry.sha256);
      expect(entry.byte_preserved).toBe(true);
    }
  });

  it("retains capture class and defers connector transport claims", () => {
    expect(
      manifest.entries.map(
        ({ capture_classification }) => capture_classification,
      ),
    ).toContain("authentic_raw_xml_manual_capture");
    expect(
      manifest.entries.filter(
        ({ capture_classification }) =>
          capture_classification === "authentic_browser_saved_html",
      ),
    ).toHaveLength(8);
    expect(
      manifest.entries.every(
        ({ transport_evidence_status }) =>
          transport_evidence_status === "not_established_by_fixture",
      ),
    ).toBe(true);
    expect(manifest.excluded_input.filename).toBe(
      "Personal Income and Outlays.html",
    );
  });

  it("contains only approved official BEA source provenance", () => {
    for (const entry of manifest.entries) {
      const url = new URL(entry.source_url);
      expect(url.protocol).toBe("https:");
      expect(["www.bea.gov", "apps.bea.gov"]).toContain(url.hostname);
    }
  });
});
