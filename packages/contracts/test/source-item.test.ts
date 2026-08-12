import { describe, expect, expectTypeOf, it } from "vitest";

import { SOURCE_ITEM_CONTRACT_VERSION } from "../src/source-item.js";
import type {
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
} from "../src/source-item.js";

const sourceItem: SourceItem = {
  sourceItemId: "sec_example",
  sourceId: "sec_edgar",
  deliverySourceReferences: ["sec_submissions"],
  providerItemIdentifiers: [
    { namespace: "accession_number", value: "0000000000-26-000001" },
  ],
  canonicalExternalId: "0000000000-26-000001",
  sourceUrl:
    "https://www.sec.gov/Archives/edgar/data/1/000000000026000001/example.htm",
  publishedAt: {
    value: "2026-08-12T12:34:56Z",
    precision: "second",
    timezone: "UTC",
    origin: "sec_acceptance_datetime",
  },
  updatedAt: null,
  effectiveAt: null,
  firstSeenAt: "2026-08-12T12:35:00Z",
  retrievedAt: "2026-08-12T12:35:01Z",
  originalLanguage: null,
  headline: "Example Corp — Form 8-K",
  headlineOrigin: "connector_generated_metadata_label",
  excerpt: null,
  author: null,
  correctionState: "none",
  rightsPolicySnapshotId: "rights_sec_v1",
  contentFingerprint: "content-sha256",
  canonicalUrlFingerprint: "url-sha256",
  processingState: "accepted",
  currentVersionId: "version-1",
};

const version: SourceItemVersion = {
  sourceItemVersionId: "version-1",
  sourceItemId: sourceItem.sourceItemId,
  versionNumber: 1,
  createdAt: "2026-08-12T12:35:01Z",
  publishedAt: sourceItem.publishedAt,
  updatedAt: null,
  effectiveAt: null,
  originalLanguage: null,
  headline: sourceItem.headline,
  headlineOrigin: sourceItem.headlineOrigin,
  excerpt: null,
  author: null,
  correctionState: "none",
  contentFingerprint: sourceItem.contentFingerprint,
};

const observation: SourceItemObservation = {
  observationId: "observation-1",
  sourceItemId: sourceItem.sourceItemId,
  sourceItemVersionId: version.sourceItemVersionId,
  deliveryEndpointId: "sec_submissions",
  providerItemId: "0000000000-26-000001",
  retrievedAt: sourceItem.retrievedAt,
  httpStatus: 200,
  contentFingerprint: sourceItem.contentFingerprint,
  diagnosticMetadataReference: null,
};

describe("canonical source item contracts", () => {
  it("loads the versioned runtime module", () => {
    expect(SOURCE_ITEM_CONTRACT_VERSION).toBe(1);
  });

  it("keeps unevaluated language and optional provider times nullable", () => {
    expect(sourceItem.originalLanguage).toBeNull();
    expect(sourceItem.updatedAt).toBeNull();
    expect(sourceItem.effectiveAt).toBeNull();
    expect(sourceItem.publishedAt?.origin).toBe("sec_acceptance_datetime");
  });

  it("links versions and observations without provider payload fields", () => {
    expect(version.sourceItemId).toBe(sourceItem.sourceItemId);
    expect(observation.sourceItemVersionId).toBe(version.sourceItemVersionId);
    expect(Object.keys(sourceItem)).not.toContain("sentiment");
    expect(Object.keys(sourceItem)).not.toContain("ticker");
    expect(Object.keys(sourceItem)).not.toContain("rawProviderPayload");
  });

  it("exposes readonly arrays and values", () => {
    expectTypeOf(sourceItem.deliverySourceReferences).toEqualTypeOf<
      readonly string[]
    >();
    expectTypeOf(sourceItem.providerItemIdentifiers).toEqualTypeOf<
      readonly { readonly namespace: string; readonly value: string }[]
    >();
  });
});
