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
    [
      "0000320193",
      "0001140361-26-025622",
      "sec_983f1b19f02fa05eace507e754f3258894c027b69b0490eac36d035b18ba6f04",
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

  it("keeps subject CIK in canonical identity when the accession submitter differs", () => {
    const thirdPartyAccession = "0001140361-26-025622";
    const appleIdentity = createSecSourceItemIdentity({
      cik: "0000320193",
      accessionNumber: thirdPartyAccession,
    });

    expect(appleIdentity).toMatch(/^sec_[a-f0-9]{64}$/u);
    expect(
      createSecSourceItemIdentity({
        cik: "0001140361",
        accessionNumber: thirdPartyAccession,
      }),
    ).not.toBe(appleIdentity);
  });

  it.each([
    ["0000000000", "0000000000-26-000001"],
    ["abc", "0000320193-26-000001"],
    ["320193", "320193-26-1"],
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

  it("uses subject CIK as archive owner and accession digits from a third-party submitter", () => {
    expect(
      buildOfficialSecArchiveUrl({
        cik: "0000320193",
        accessionNumber: "0001140361-26-025622",
        primaryDocument: "aapl-20260813.htm",
      }),
    ).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000114036126025622/aapl-20260813.htm",
    );
  });

  it("allows a strictly safe SEC-relative primary-document path", () => {
    expect(
      buildOfficialSecArchiveUrl({
        cik: "0000320193",
        accessionNumber: "0000320193-26-000001",
        primaryDocument: "xslF345X06/wk-form4_123.xml",
      }),
    ).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/xslF345X06/wk-form4_123.xml",
    );
  });

  it.each([
    "",
    ".",
    "..",
    "../secret.htm",
    "folder\\file.htm",
    "/folder/file.htm",
    "folder//file.htm",
    "folder/./file.htm",
    "folder/../file.htm",
    "folder/",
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

  it.each([
    ["abc", "0000320193-26-000001", "filing.htm", "INVALID_SUBJECT_CIK"],
    ["320193", "invalid", "filing.htm", "INVALID_ACCESSION"],
    [
      "320193",
      "0000320193-26-000001",
      "../filing.htm",
      "INVALID_PRIMARY_DOCUMENT_PATH",
    ],
  ])(
    "exposes a specific reason for invalid archive evidence",
    (cik, accessionNumber, primaryDocument, expectedReason) => {
      try {
        buildOfficialSecArchiveUrl({ cik, accessionNumber, primaryDocument });
        throw new Error("Expected SEC identity validation to fail");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(SecIdentityError);
        expect((error as SecIdentityError).reasonCode).toBe(expectedReason);
      }
    },
  );

  it("does not treat a valid subject/submitting CIK mismatch as an error", () => {
    expect(() =>
      buildOfficialSecArchiveUrl({
        cik: "320193",
        accessionNumber: "0001652044-26-000010",
        primaryDocument: "filing.htm",
      }),
    ).not.toThrow();
  });
});
