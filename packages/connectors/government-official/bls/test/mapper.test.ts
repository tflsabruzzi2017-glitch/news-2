import { describe, expect, it } from "vitest";

import { resolveBlsIdentity } from "../src/identity.js";
import { mapBlsCanonicalCandidate } from "../src/mapper.js";
import { parseBlsReleasePage } from "../src/page-parser.js";
import { resolveBlsPublication } from "../src/publication.js";
import { convergeBlsReleaseEvidence } from "../src/reconciliation.js";
import type { BlsResolvedArtifact } from "../src/types.js";
import { blsFixture, observedAt, retrievedAt } from "./helpers.js";

describe("BLS canonical mapping candidate", () => {
  it("maps proven provider semantics without changing canonical contracts", () => {
    const artifact = resolvedCpi();
    const result = mapBlsCanonicalCandidate({
      artifact,
      firstSeenAt: observedAt,
      rightsPolicySnapshotId: "bls-public-domain-v1",
      connectorVersion: "bls-stage-a-v1",
    });

    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.sourceItem).toMatchObject({
      sourceId: "bls",
      canonicalExternalId: "bls:usdl:26-1496",
      sourceUrl: "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
      firstSeenAt: observedAt,
      retrievedAt,
      originalLanguage: "en",
      effectiveAt: null,
      publishedAt: {
        origin: "bls_release_header_datetime",
        value: "2026-09-11T12:30:00.000Z",
      },
    });
    expect(result.sourceItem.providerItemIdentifiers).toEqual(
      expect.arrayContaining([
        { namespace: "bls_artifact_external_key", value: "bls:usdl:26-1496" },
        { namespace: "bls_usdl", value: "26-1496" },
      ]),
    );
    expect(result.blsMetadata).toMatchObject({
      program: "cpi",
      referencePeriod: "2026-08",
      edition: "standard",
      rawUsdlValues: ["USDL-26-1496"],
      normalizedUsdl: "26-1496",
    });
    expect(result.canonicalBundle.providerMetadataReference).toMatch(
      /^raw:bls:resolved:sha256:/u,
    );
  });

  it("converges HTML and PDF representations into one item", () => {
    const result = mapBlsCanonicalCandidate({
      artifact: resolvedCpi(),
      firstSeenAt: observedAt,
      rightsPolicySnapshotId: "bls-public-domain-v1",
      connectorVersion: "bls-stage-a-v1",
    });
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.representations.map(({ format }) => format)).toEqual(
      expect.arrayContaining(["html", "pdf"]),
    );
    expect(
      new Set(result.representations.map(() => result.sourceItem.sourceItemId))
        .size,
    ).toBe(1);
  });

  it("keeps provider statistical fields outside canonical core", () => {
    const result = mapBlsCanonicalCandidate({
      artifact: resolvedCpi(),
      firstSeenAt: observedAt,
      rightsPolicySnapshotId: "bls-public-domain-v1",
      connectorVersion: "bls-stage-a-v1",
    });
    expect(result.kind).toBe("mapped");
    if (result.kind !== "mapped") return;
    expect(result.sourceItem).not.toHaveProperty("program");
    expect(result.sourceItem).not.toHaveProperty("referencePeriod");
    expect(result.sourceItem).not.toHaveProperty("edition");
    expect(result.sourceItem).not.toHaveProperty("scheduledFor");
    expect(result.sourceItem).not.toHaveProperty("statisticalValues");
  });

  it("rejects missing rights or mismatched publication identity", () => {
    const artifact = resolvedCpi();
    expect(
      mapBlsCanonicalCandidate({
        artifact,
        firstSeenAt: observedAt,
        rightsPolicySnapshotId: "",
        connectorVersion: "bls-stage-a-v1",
      }),
    ).toEqual({ kind: "quarantine", reasonCodes: ["MISSING_RIGHTS_POLICY"] });
    expect(
      mapBlsCanonicalCandidate({
        artifact: {
          ...artifact,
          publication: {
            ...artifact.publication,
            artifactExternalKey: "bls:wrong",
          },
        },
        firstSeenAt: observedAt,
        rightsPolicySnapshotId: "bls-public-domain-v1",
        connectorVersion: "bls-stage-a-v1",
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["BLS_MAPPING_EVIDENCE_MISMATCH"],
    });
  });
});

function resolvedCpi(): BlsResolvedArtifact {
  const archive = parseBlsReleasePage(blsFixture("derived/cpi-09112026.html"), {
    sourceUrl: "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
    retrievedAt,
  });
  const current = parseBlsReleasePage(
    blsFixture("original/release/cpi-current.html"),
    {
      sourceUrl: "https://www.bls.gov/news.release/cpi.nr0.htm",
      retrievedAt,
    },
  );
  if (archive.kind !== "parsed" || current.kind !== "parsed") {
    throw new Error("fixture did not parse");
  }
  const convergence = convergeBlsReleaseEvidence([
    archive.release,
    current.release,
  ]);
  if (convergence.kind !== "converged") {
    throw new Error("fixture evidence did not converge");
  }
  if (
    convergence.release.program === "excluded" ||
    convergence.release.edition === null
  ) {
    throw new Error("fixture did not resolve an allowlisted release");
  }
  const program = convergence.release.program;
  const edition = convergence.release.edition;
  const identity = resolveBlsIdentity(convergence.release);
  if (identity.kind !== "resolved") throw new Error("identity did not resolve");
  const publication = resolveBlsPublication({
    artifactExternalKey: identity.identity.artifactExternalKey,
    firstSeenAt: observedAt,
    evidence: convergence.release.publicationEvidence ?? [],
  });
  if (publication.kind !== "resolved")
    throw new Error("publication did not resolve");
  return {
    ...convergence.release,
    program,
    edition,
    publicationEvidence: convergence.release.publicationEvidence ?? [],
    representations: convergence.release.representations ?? [],
    originalLanguage: convergence.release.originalLanguage ?? null,
    rawMetadataReferences: convergence.release.rawMetadataReferences ?? [],
    resolvedIdentity: identity.identity,
    publication,
  };
}
