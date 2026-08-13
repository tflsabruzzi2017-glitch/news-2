import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseSecSubmissionsSnapshot } from "../src/parser.js";

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(
      new URL(
        `../../../../../test/fixtures/sec-edgar/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as unknown;
}

describe("SEC submissions snapshot parser", () => {
  it.each([
    ["domestic-company", ["8-K", "10-K", "10-Q"]],
    ["foreign-issuer", ["6-K", "20-F"]],
    ["registration-statements", ["S-1", "S-3"]],
    ["proxy-filing", ["DEF 14A"]],
    ["beneficial-ownership", ["SC 13D", "SC 13G"]],
    ["ownership-forms", ["3", "4", "5"]],
    ["third-party-submitter", ["8-K"]],
  ])("enumerates representative %s filings", (name, expectedForms) => {
    const result = parseSecSubmissionsSnapshot(fixture(name));

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") {
      return;
    }
    expect(result.rows.map((row) => row.form)).toEqual(expectedForms);
    expect(result.malformedRows).toEqual([]);
    expect(result.responseFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(
      result.rows.every((row) =>
        /^sha256:[a-f0-9]{64}$/u.test(row.rawRowFingerprint),
      ),
    ).toBe(true);
  });

  it("preserves a third-party submitting CIK separately from the subject CIK", () => {
    const result = parseSecSubmissionsSnapshot(
      fixture("third-party-submitter"),
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.issuer.cik).toBe("0000320193");
    expect(result.rows[0]).toMatchObject({
      cik: "0000320193",
      subjectCik: "0000320193",
      submittingCik: "0001140361",
      accessionNumber: "0001140361-26-025622",
    });
  });

  it("preserves safe SEC-relative ownership primary-document paths", () => {
    const result = parseSecSubmissionsSnapshot(fixture("ownership-forms"));
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.rows.map((row) => row.primaryDocument)).toEqual([
      "xslF345X06/form3.xml",
      "xslF345X06/form4.xml",
      "xslF345X06/form5.xml",
    ]);
  });

  it("retains issuer evidence once without copying the full snapshot per row", () => {
    const result = parseSecSubmissionsSnapshot(fixture("domestic-company"));
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") {
      return;
    }

    expect(result.issuer).toEqual({
      cik: "0000320193",
      name: "Apple Inc.",
      entityType: "operating",
      sic: "3571",
      sicDescription: "Electronic Computers",
      tickers: ["AAPL"],
      exchanges: ["Nasdaq"],
    });
    expect(result.rows[0]?.rawMetadata).not.toHaveProperty("filings");
    expect(result.rows[0]?.rawMetadata).not.toHaveProperty("tickers");
    expect(JSON.stringify(result.rows[0]?.rawMetadata)).not.toContain(
      "0000320193-26-000002",
    );
  });

  it("isolates a malformed row while preserving other enumerable rows", () => {
    const snapshot = fixture("domestic-company") as {
      filings: { recent: { accessionNumber: unknown[]; size: unknown[] } };
    };
    snapshot.filings.recent.accessionNumber[1] = "malformed";
    snapshot.filings.recent.size[1] = "not-a-number";

    const result = parseSecSubmissionsSnapshot(snapshot);

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") {
      return;
    }
    expect(result.rows).toHaveLength(2);
    expect(result.malformedRows).toHaveLength(1);
    expect(result.malformedRows[0]?.index).toBe(1);
    expect(result.malformedRows[0]?.reasonCodes).toContain("INVALID_ACCESSION");
    expect(result.malformedRows[0]?.reasonCodes).toContain("INVALID_SIZE");
  });

  it.each([
    [null, "INVALID_ROOT"],
    [{ cik: "320193", name: "Apple", filings: {} }, "INVALID_RECENT_FILINGS"],
  ])("classifies non-enumerable root corruption", (snapshot, reasonCode) => {
    const result = parseSecSubmissionsSnapshot(snapshot);
    expect(result.kind).toBe("snapshot_corrupt");
    if (result.kind === "snapshot_corrupt") {
      expect(result.reasonCodes).toContain(reasonCode);
      expect(result.responseFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
    }
  });

  it("classifies incompatible recent-array lengths as snapshot corruption", () => {
    const snapshot = fixture("domestic-company") as {
      filings: { recent: { form: unknown[] } };
    };
    snapshot.filings.recent.form.pop();

    const result = parseSecSubmissionsSnapshot(snapshot);

    expect(result.kind).toBe("snapshot_corrupt");
    if (result.kind === "snapshot_corrupt") {
      expect(result.reasonCodes).toEqual(["INCOMPATIBLE_RECENT_ARRAY_LENGTHS"]);
      expect(result.responseFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
    }
  });

  it("classifies missing root CIK/name as snapshot corruption", () => {
    const snapshot = fixture("domestic-company") as {
      cik?: unknown;
      name?: unknown;
    };
    delete snapshot.cik;
    delete snapshot.name;

    const result = parseSecSubmissionsSnapshot(snapshot);
    expect(result.kind).toBe("snapshot_corrupt");
    if (result.kind === "snapshot_corrupt") {
      expect(result.reasonCodes).toEqual(
        expect.arrayContaining(["INVALID_ROOT_CIK", "INVALID_ISSUER_NAME"]),
      );
    }
  });
});
