import { describe, expect, it } from "vitest";

import { mapSecFiling } from "../src/mapper.js";
import type { SecFilingRow, SecIssuerEvidence } from "../src/types.js";

const row: SecFilingRow = {
  cik: "0000320193",
  subjectCik: "0000320193",
  submittingCik: "0000320193",
  issuerName: "Apple Inc.",
  accessionNumber: "0000320193-26-000001",
  filingDate: "2026-08-11",
  reportDate: "2026-06-30",
  acceptanceDateTime: "2026-08-11T17:45:00.000Z",
  act: "34",
  form: "8-K",
  fileNumber: "001-36743",
  filmNumber: "261000001",
  items: "2.02,9.01",
  size: 12345,
  isXbrl: true,
  isInlineXbrl: true,
  primaryDocument: "aapl-20260811.htm",
  primaryDocumentDescription: "FORM 8-K",
  rawRowFingerprint: `sha256:${"a".repeat(64)}`,
  rawMetadata: { accessionNumber: "0000320193-26-000001", form: "8-K" },
};

const issuer: SecIssuerEvidence = {
  cik: "0000320193",
  name: "Apple Inc.",
  entityType: "operating",
  sic: "3571",
  sicDescription: "Electronic Computers",
  tickers: ["AAPL"],
  exchanges: ["Nasdaq"],
};

function map(overrides: Partial<SecFilingRow> = {}) {
  const mappedRow = { ...row, ...overrides };
  return mapSecFiling({
    row: mappedRow,
    issuer,
    discoveryReceipt: {
      receiptId: "receipt-1",
      sourceId: "sec_edgar",
      cik: mappedRow.cik,
      accessionNumber: mappedRow.accessionNumber,
      firstObservedAt: "2026-08-11T17:45:05.000Z",
    },
    retrievedAt: "2026-08-11T17:45:07.000Z",
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    rightsPolicySnapshotId: "rights:sec-fair-access:v1",
    connectorVersion: "0.1.0",
  });
}

describe("SEC canonical mapping", () => {
  it("maps the approved canonical fields and publication proxy provenance", () => {
    const result = map();

    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") {
      return;
    }
    expect(result.sourceItem).toMatchObject({
      sourceItemId:
        "sec_1161beef9fe45295696ee07966e76cdef83458fb26dcb7c7afe29d2ddf5059bc",
      sourceId: "sec_edgar",
      deliverySourceReferences: ["sec_submissions", "per_cik_submissions"],
      canonicalExternalId: "0000320193-26-000001",
      sourceUrl:
        "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/aapl-20260811.htm",
      publishedAt: {
        value: "2026-08-11T17:45:00Z",
        precision: "second",
        timezone: "UTC",
        origin: "sec_acceptance_datetime",
      },
      firstSeenAt: "2026-08-11T17:45:05.000Z",
      retrievedAt: "2026-08-11T17:45:07.000Z",
      originalLanguage: null,
      updatedAt: null,
      effectiveAt: null,
      headline: "Apple Inc. — Form 8-K",
      headlineOrigin: "connector_generated_metadata_label",
      excerpt: null,
      author: null,
      correctionState: "none",
      rightsPolicySnapshotId: "rights:sec-fair-access:v1",
      processingState: "accepted",
    });
    expect(result.sourceItem.providerItemIdentifiers).toEqual([
      { namespace: "sec_accession_number", value: row.accessionNumber },
      { namespace: "sec_cik", value: row.cik },
    ]);
    expect(result.sourceItem.contentFingerprint).toMatch(
      /^sha256:[a-f0-9]{64}$/u,
    );
    expect(result.sourceItem.canonicalUrlFingerprint).toMatch(
      /^sha256:[a-f0-9]{64}$/u,
    );
    expect(result.sourceItem.currentVersionId).toMatch(/^secv_[a-f0-9]{64}$/u);
    expect(result.sourceItemVersion.publishedAt).toEqual(
      result.sourceItem.publishedAt,
    );
  });

  it("describes acceptanceDateTime as a proxy, never exact dissemination", () => {
    const result = map();
    expect(result.kind).toBe("mapped");
    if (result.kind === "mapped") {
      expect(result.secMetadata.publicationTimeCharacterization).toBe(
        "official_publication_proxy_not_exact_dissemination",
      );
    }
  });

  it("falls back to filing date without inventing time-of-day", () => {
    const result = map({ acceptanceDateTime: null });
    expect(result.kind).toBe("mapped");
    if (result.kind === "mapped") {
      expect(result.sourceItem.publishedAt).toEqual({
        value: "2026-08-11",
        precision: "day",
        timezone: "UTC",
        origin: "sec_filing_date",
      });
    }
  });

  it("quarantines missing publication evidence instead of using retrieval time", () => {
    expect(map({ acceptanceDateTime: null, filingDate: null })).toEqual({
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_TIME"],
    });
  });

  it("keeps reportDate out of effective_at and leaves Step 4.1 unsupported fields null", () => {
    const result = map({ reportDate: "2035-12-31" });
    expect(result.kind).toBe("mapped");
    if (result.kind === "mapped") {
      expect(result.sourceItem).toMatchObject({
        originalLanguage: null,
        updatedAt: null,
        effectiveAt: null,
      });
      expect(result.sourceItemVersion).toMatchObject({
        originalLanguage: null,
        updatedAt: null,
        effectiveAt: null,
      });
      expect(result.secMetadata.reportDate).toBe("2035-12-31");
    }
  });

  it("uses converged discovery receipt time for first_seen_at", () => {
    const result = map();
    expect(result.kind).toBe("mapped");
    if (result.kind === "mapped") {
      expect(result.sourceItem.firstSeenAt).toBe("2026-08-11T17:45:05.000Z");
      expect(result.sourceItem.firstSeenAt).not.toBe(
        result.sourceItem.retrievedAt,
      );
    }
  });

  it("retains all approved SEC-specific fields outside canonical core", () => {
    const result = map();
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") {
      return;
    }
    expect(result.secMetadata).toMatchObject({
      cik: row.cik,
      subjectCik: row.cik,
      submittingCik: row.cik,
      issuerName: row.issuerName,
      accessionNumber: row.accessionNumber,
      filingForm: row.form,
      filingDate: row.filingDate,
      acceptanceDateTime: row.acceptanceDateTime,
      reportDate: row.reportDate,
      primaryDocument: row.primaryDocument,
      primaryDocumentDescription: row.primaryDocumentDescription,
      act: row.act,
      fileNumber: row.fileNumber,
      filmNumber: row.filmNumber,
      items: ["2.02", "9.01"],
      size: row.size,
      isXbrl: row.isXbrl,
      isInlineXbrl: row.isInlineXbrl,
      archiveUrl: result.sourceItem.sourceUrl,
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      connectorVersion: "0.1.0",
      rawRowFingerprint: row.rawRowFingerprint,
    });
    expect(result.secMetadata).not.toHaveProperty(
      "completeSubmissionsResponse",
    );
  });

  it("maps third-party submitter provenance without changing subject identity", () => {
    const result = map({
      accessionNumber: "0001140361-26-025622",
      submittingCik: "0001140361",
      primaryDocument: "aapl-20260813.htm",
    });
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.secMetadata).toMatchObject({
      subjectCik: "0000320193",
      submittingCik: "0001140361",
      archiveUrl:
        "https://www.sec.gov/Archives/edgar/data/320193/000114036126025622/aapl-20260813.htm",
    });
    expect(result.sourceItem.providerItemIdentifiers).toContainEqual({
      namespace: "sec_cik",
      value: "0000320193",
    });
    expect(result.entityEvidence).toContainEqual(
      expect.objectContaining({
        kind: "company",
        namespace: "sec_cik",
        value: "0000320193",
      }),
    );
  });

  it("maps safe ownership relative paths inside the expected accession directory", () => {
    const result = map({
      form: "4",
      primaryDocument: "xslF345X06/wk-form4_123.xml",
    });
    expect(result.kind).toBe("mapped");
    if (result.kind === "mapped") {
      expect(result.sourceItem.sourceUrl).toBe(
        "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/xslF345X06/wk-form4_123.xml",
      );
    }
  });

  it.each([
    [{ cik: "invalid" }, "INVALID_SUBJECT_CIK"],
    [{ accessionNumber: "invalid" }, "INVALID_ACCESSION"],
    [{ primaryDocument: "../escape.xml" }, "INVALID_PRIMARY_DOCUMENT_PATH"],
  ])("returns the specific mapper quarantine reason", (overrides, reason) => {
    expect(map(overrides)).toEqual({
      kind: "quarantine",
      reasonCodes: [reason],
    });
  });

  it("emits ticker and issuer facts as entity evidence, never item identity", () => {
    const first = map();
    const changedIssuer = mapSecFiling({
      row,
      issuer: { ...issuer, name: "Renamed Issuer", tickers: ["NEW"] },
      discoveryReceipt: {
        receiptId: "receipt-1",
        sourceId: "sec_edgar",
        cik: row.cik,
        accessionNumber: row.accessionNumber,
        firstObservedAt: "2026-08-11T17:45:05.000Z",
      },
      retrievedAt: "2026-08-11T17:45:07.000Z",
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "future_strategy",
      rightsPolicySnapshotId: "rights:sec-fair-access:v1",
      connectorVersion: "0.1.0",
    });
    expect(first.kind).toBe("mapped");
    expect(changedIssuer.kind).toBe("mapped");
    if (first.kind === "mapped" && changedIssuer.kind === "mapped") {
      expect(changedIssuer.sourceItem.sourceItemId).toBe(
        first.sourceItem.sourceItemId,
      );
      expect(changedIssuer.entityEvidence).toEqual(
        expect.arrayContaining([
          {
            kind: "company",
            namespace: "sec_cik",
            value: row.cik,
            label: "Renamed Issuer",
          },
          {
            kind: "security",
            namespace: "ticker",
            value: "NEW",
            label: "Renamed Issuer",
          },
        ]),
      );
    }
  });

  it("generates only the approved factual navigation label", () => {
    const result = map({ form: "SC 13D/A" });
    expect(result.kind).toBe("mapped");
    if (result.kind === "mapped") {
      expect(result.sourceItem.headline).toBe("Apple Inc. — Form SC 13D/A");
      expect(result.sourceItem.excerpt).toBeNull();
      expect(result.sourceItem).not.toHaveProperty("summary");
      expect(result.sourceItem).not.toHaveProperty("sentiment");
      expect(result.sourceItem).not.toHaveProperty("importance");
    }
  });
});
