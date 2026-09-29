import { describe, expect, it } from "vitest";

import { resolveBeaIdentity } from "../src/identity.js";
import { mapBeaCanonicalCandidate } from "../src/mapper.js";
import { parseBeaReleasePage } from "../src/page-parser.js";
import { resolveBeaPublication } from "../src/publication.js";
import { fixture, retrievedAt } from "./helpers.js";

describe("BEA provider-separated canonical mapping candidates", () => {
  it("maps PIO without leaking provider metadata into canonical core", () => {
    const result = mapped(
      "Personal Income and Outlays, July 2026 _ U.S. Bureau of Economic Analysis (BEA).html",
    );
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.sourceItem).toMatchObject({
      sourceId: "bea",
      effectiveAt: null,
      excerpt: null,
      originalLanguage: "en",
    });
    expect(result.beaMetadata.family).toBe("personal_income_outlays");
    expect(JSON.stringify(result.sourceItem)).not.toContain(
      "referencePeriodSet",
    );
  });

  it("preserves BEA ownership and joint BEA/Census trade provenance without duplicate items", () => {
    const monthly = mapped("Monthly Trade.html");
    const annual = mapped("Trade Annual Revision.html");
    expect(monthly.kind).toBe("mapped");
    expect(annual.kind).toBe("mapped");
    if (monthly.kind !== "mapped" || annual.kind !== "mapped") return;
    expect(monthly.beaMetadata).toMatchObject({
      ingestionOwner: "bea",
      jointReleaseOwnerV1: "bea",
      officialPublishers: ["bea", "census"],
      censusReleaseNumber: "26-87",
    });
    expect(monthly.entityEvidence.map(({ value }) => value)).toEqual([
      "bea",
      "census_bureau",
    ]);
    expect(monthly.sourceItem.sourceItemId).not.toBe(
      annual.sourceItem.sourceItemId,
    );
  });

  it("maps one combined GDP release to one SourceItem", () => {
    const result = mapped("GDP Second + Corporate Profits.html");
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.beaMetadata.combinedComponents).toEqual([
      "gross_domestic_product",
      "corporate_profits",
    ]);
    expect(result.canonicalBundle.sourceItem).toBe(result.sourceItem);
  });

  it("maps an explicit correction as a version candidate in the same release identity", () => {
    const result = mapped("Correction example.html");
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.sourceItem.canonicalExternalId).toBe("bea:release:06-18");
    expect(result.sourceItem.correctionState).toBe("corrected");
    expect(result.sourceItem.updatedAt).toMatchObject({
      value: "2006-05-04",
      origin: "bea_explicit_errata_date",
    });
  });
});

function mapped(name: string) {
  const parsed = parseBeaReleasePage(fixture(name), {
    retrievedAt,
    rawMetadataReference: `fixture:${name}`,
  });
  if (parsed.kind !== "parsed") throw new Error("fixture not parsed");
  const identity = resolveBeaIdentity(parsed.page);
  if (identity.kind !== "resolved") throw new Error("identity not resolved");
  const publication = resolveBeaPublication({
    artifactExternalKey: identity.identity.artifactExternalKey,
    firstSeenAt: "2026-09-29T00:00:01.000Z",
    evidence: parsed.page.publicationEvidence,
  });
  if (publication.kind !== "resolved")
    throw new Error("publication not resolved");
  return mapBeaCanonicalCandidate({
    artifact: {
      ...parsed.page,
      resolvedIdentity: identity.identity,
      publication,
    },
    firstSeenAt: publication.firstSeenAt,
    rightsPolicySnapshotId: "rights:bea:v1",
    connectorVersion: "stage-a",
  });
}
