import { describe, expect, it } from "vitest";

import { parseBlsAtomSnapshot } from "../src/atom-parser.js";
import { resolveBlsIdentity } from "../src/identity.js";
import { parseBlsReleasePage } from "../src/page-parser.js";
import { resolveBlsPublication } from "../src/publication.js";
import { convergeBlsReleaseEvidence } from "../src/reconciliation.js";
import { blsFixture, observedAt, retrievedAt } from "./helpers.js";

describe("BLS official evidence convergence", () => {
  it.each([
    [
      "empsit",
      "original/release/empsit-current.html",
      "derived/empsit-09042026.html",
      "https://www.bls.gov/news.release/empsit.nr0.htm",
      "https://www.bls.gov/news.release/archives/empsit_09042026.htm",
      "bls:usdl:26-1435",
    ],
    [
      "cpi",
      "original/release/cpi-current.html",
      "derived/cpi-09112026.html",
      "https://www.bls.gov/news.release/cpi.nr0.htm",
      "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
      "bls:usdl:26-1496",
    ],
  ] as const)(
    "converges rotating %s current and stable archive evidence",
    (
      _program,
      currentFile,
      archiveFile,
      currentUrl,
      archiveUrl,
      expectedKey,
    ) => {
      const current = parsePage(currentFile, currentUrl);
      const archive = parsePage(archiveFile, archiveUrl);
      const result = convergeBlsReleaseEvidence([current, archive]);
      expect(result.kind).toBe("converged");
      if (result.kind !== "converged") return;
      expect(resolveBlsIdentity(result.release)).toMatchObject({
        kind: "resolved",
        identity: { artifactExternalKey: expectedKey },
      });
      expect(result.release.archiveUrl).toBe(archiveUrl);
      expect(result.release.currentUrl).toBe(currentUrl);
      expect(result.release.representations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ url: archiveUrl, identityAuthority: true }),
          expect.objectContaining({
            format: "pdf",
            retrievalPolicy: "reference_only",
          }),
        ]),
      );
    },
  );

  it("fails closed when current and archive official identity evidence conflicts", () => {
    const current = parsePage(
      "original/release/cpi-current.html",
      "https://www.bls.gov/news.release/cpi.nr0.htm",
    );
    const archive = parsePage(
      "derived/cpi-09112026.html",
      "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
    );
    expect(
      convergeBlsReleaseEvidence([
        current,
        {
          ...archive,
          usdlEvidence: [
            { raw: "USDL-26-9999", normalized: "26-9999", origin: "page" },
          ],
        },
      ]),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["CURRENT_ARCHIVE_IDENTITY_CONFLICT"],
    });
  });

  it("uses the release header over the production Atom timestamp without using the Atom ID as identity", () => {
    const atom = parseBlsAtomSnapshot(blsFixture("original/rss/cpi.rss"), {
      sourceId: "bls",
      deliveryEndpointId: "bls_atom_cpi",
      discoveryStrategy: "bls_program_atom_v1",
      program: "cpi",
      feedUrl: "https://www.bls.gov/feed/cpi.rss",
      observedAt,
      retrievedAt,
    });
    expect(atom.kind).toBe("enumerated");
    if (atom.kind !== "enumerated") return;
    const item = atom.items[0];
    if (item === undefined) throw new Error("fixture did not enumerate");
    const page = parsePage("derived/cpi-09112026.html", item.archiveUrl);
    const identity = resolveBlsIdentity(page);
    expect(identity.kind).toBe("resolved");
    if (identity.kind !== "resolved") return;
    expect(identity.identity.artifactExternalKey).toBe("bls:usdl:26-1496");
    expect(identity.identity.artifactExternalKey).not.toContain(item.atomId);
    expect(
      resolveBlsPublication({
        artifactExternalKey: identity.identity.artifactExternalKey,
        firstSeenAt: observedAt,
        evidence: [
          ...page.publicationEvidence,
          {
            precedence: 2,
            timestamp: item.publicationEvidence,
            evidenceUrl: item.archiveUrl,
          },
        ],
      }),
    ).toMatchObject({
      kind: "resolved",
      publishedAt: {
        origin: "bls_release_header_datetime",
        value: "2026-09-11T12:30:00.000Z",
      },
    });
  });
});

function parsePage(file: string, sourceUrl: string) {
  const result = parseBlsReleasePage(blsFixture(file), {
    sourceUrl,
    retrievedAt,
  });
  if (result.kind !== "parsed") throw new Error("fixture did not parse");
  return result.release;
}
