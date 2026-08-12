import { describe, expect, it } from "vitest";

import {
  buildOfficialSecArchiveUrl,
  createSecSourceItemIdentity,
  SecIdentityError,
} from "../src/identity.js";

describe("SEC source-item identity", () => {
  it.each([
    [
      "320193",
      "0000320193-26-000001",
      "sec_1161beef9fe45295696ee07966e76cdef83458fb26dcb7c7afe29d2ddf5059bc",
    ],
    [
      "0001652044",
      "0001652044-26-000010",
      "sec_e92b63aec50c8933583e4f327d10dfc525367c53982ae57efcf342d3ccc9000c",
    ],
  ])("matches the fixed SHA-256 vector for %s", (cik, accession, expected) => {
    expect(
      createSecSourceItemIdentity({ cik, accessionNumber: accession }),
    ).toBe(expected);
  });

  it("depends only on SEC namespace, normalized CIK, and accession", () => {
    const identity = createSecSourceItemIdentity({
      cik: "320193",
      accessionNumber: "0000320193-26-000001",
      form: "8-K",
      url: "https://example.invalid/not-identity",
      ticker: "AAPL",
      retrievedAt: "2026-08-12T12:00:00.000Z",
      mutableMetadata: { issuerName: "Before" },
      discoveryStrategy: "per_cik_submissions",
    });

    expect(
      createSecSourceItemIdentity({
        cik: "0000320193",
        accessionNumber: "0000320193-26-000001",
        form: "8-K/A",
        url: "https://www.sec.gov/changed",
        ticker: "CHANGED",
        retrievedAt: "2030-01-01T00:00:00.000Z",
        mutableMetadata: { issuerName: "After" },
        discoveryStrategy: "future_recent_filings",
      }),
    ).toBe(identity);
  });

  it.each([
    ["0000000000", "0000000000-26-000001"],
    ["abc", "0000320193-26-000001"],
    ["320193", "320193-26-1"],
    ["320193", "0001652044-26-000001"],
    ["320193", "0000320193-2026-000001"],
  ])("rejects invalid identity components", (cik, accessionNumber) => {
    expect(() => createSecSourceItemIdentity({ cik, accessionNumber })).toThrow(
      SecIdentityError,
    );
  });
});

describe("official SEC archive URL construction", () => {
  it("constructs the canonical HTTPS primary-document URL", () => {
    expect(
      buildOfficialSecArchiveUrl({
        cik: "0000320193",
        accessionNumber: "0000320193-26-000001",
        primaryDocument: "aapl-20260812.htm",
      }),
    ).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/aapl-20260812.htm",
    );
  });

  it.each([
    "",
    ".",
    "..",
    "../secret.htm",
    "folder/file.htm",
    "folder\\file.htm",
    "%2e%2e%2fsecret.htm",
    "file.htm?download=1",
    "file.htm#fragment",
    "https://evil.example/file.htm",
    "//evil.example/file.htm",
    "file%2fchild.htm",
    "file\u0000.htm",
  ])("rejects unsafe primary document %j", (primaryDocument) => {
    expect(() =>
      buildOfficialSecArchiveUrl({
        cik: "320193",
        accessionNumber: "0000320193-26-000001",
        primaryDocument,
      }),
    ).toThrow(SecIdentityError);
  });

  it("rejects accession/CIK mismatch rather than guessing a path", () => {
    expect(() =>
      buildOfficialSecArchiveUrl({
        cik: "320193",
        accessionNumber: "0001652044-26-000010",
        primaryDocument: "filing.htm",
      }),
    ).toThrow(/CIK does not match accession/u);
  });
});
