import { describe, expect, it } from "vitest";

import { classifyBeaRelease } from "../src/classifier.js";
import { resolveBeaIdentity } from "../src/identity.js";
import { parseBeaReleasePage } from "../src/page-parser.js";
import {
  isBeaBootstrapEligible,
  resolveBeaPublication,
} from "../src/publication.js";
import { resolveBeaCorrection } from "../src/correction.js";
import type { BeaReleaseEvidence } from "../src/types.js";
import { fixture, retrievedAt } from "./helpers.js";

describe("BEA eligibility, identity, publication, and correction semantics", () => {
  it("classifies exact eligible editions and excludes standalone non-allowlisted releases", () => {
    expect(
      classifyBeaRelease("GDP (Advance Estimate), 2nd Quarter 2026").family,
    ).toBe("gdp_advance");
    expect(
      classifyBeaRelease(
        "GDP (Second Estimate) and Corporate Profits, 2nd Quarter 2026",
      ).combinedComponents,
    ).toEqual(["gross_domestic_product", "corporate_profits"]);
    expect(
      classifyBeaRelease("Corporate Profits, 2nd Quarter 2026").family,
    ).toBe("excluded");
  });

  it("prefers release number, then page identity, then complete collision-free composite", () => {
    const releaseNumber = resolveBeaIdentity(evidence());
    const releasePage = resolveBeaIdentity(evidence({ releaseNumber: null }));
    expect(releaseNumber.kind).toBe("resolved");
    expect(
      releaseNumber.kind === "resolved" &&
        releaseNumber.identity.artifactExternalKey,
    ).toBe("bea:release:26-35");
    expect(releasePage.kind === "resolved" && releasePage.identity.basis).toBe(
      "release_page",
    );
    const composite = resolveBeaIdentity(
      evidence({ releaseNumber: null, canonicalUrl: null }),
    );
    expect(composite.kind === "resolved" && composite.identity.basis).toBe(
      "composite",
    );
  });

  it("fails closed on conflicts, incomplete fallback, and fallback collision", () => {
    expect(
      resolveBeaIdentity(evidence({ releaseNumberConflict: true })).kind,
    ).toBe("quarantine");
    expect(
      resolveBeaIdentity(
        evidence({ releaseNumber: null, canonicalUrl: null, edition: null }),
      ).kind,
    ).toBe("quarantine");
    expect(
      resolveBeaIdentity(
        evidence({
          releaseNumber: null,
          canonicalUrl: null,
          multipleCompositeCandidates: true,
        }),
      ).kind,
    ).toBe("quarantine");
  });

  it("does not use mutable or prohibited inputs in identity", () => {
    const base = evidence();
    const identity = resolveBeaIdentity(base);
    for (const changed of [
      { ...base, headline: "changed" },
      { ...base, retrievedAt: "2099-01-01T00:00:00.000Z" },
      {
        ...base,
        discoveryOrder: 999,
        scheduledFor: "2099",
        httpLastModified: "2099",
        ticker: "SPY",
        importance: 100,
        apiObservation: "x",
      },
    ]) {
      expect(resolveBeaIdentity(changed)).toEqual(identity);
    }
  });

  it("applies exact publication precedence and never retrieval/schedule fallbacks", () => {
    const page = parseBeaReleasePage(fixture("GDP Advance.html"), {
      retrievedAt,
      rawMetadataReference: "fixture:gdp-advance",
    });
    expect(page.kind).toBe("parsed");
    if (page.kind !== "parsed") return;
    const rss = {
      precedence: 2 as const,
      timestamp: {
        value: "2026-07-31T12:30:00.000Z",
        precision: "second" as const,
        timezone: "UTC",
        origin: "bea_rss_pubdate",
      },
      evidenceUrl: page.page.canonicalUrl,
    };
    const resolved = resolveBeaPublication({
      artifactExternalKey: "bea:release:26-35",
      firstSeenAt: "2026-07-30T12:31:00.000Z",
      evidence: [...page.page.publicationEvidence, rss],
    });
    expect(resolved.kind === "resolved" && resolved.publishedAt.value).toBe(
      "2026-07-30T12:30:00.000Z",
    );
    expect(
      resolveBeaPublication({
        artifactExternalKey: "x",
        firstSeenAt: retrievedAt,
        evidence: [],
      }).kind,
    ).toBe("quarantine");
    expect(
      isBeaBootstrapEligible(
        {
          value: "2026-09-23",
          precision: "day",
          timezone: "UTC",
          origin: "bea_page_published_date",
        },
        "2026-09-29T23:59:59.000Z",
      ),
    ).toBe(true);
  });

  it("requires explicit official correction relationship evidence", () => {
    const correctionHtml = fixture("Correction example.html");
    expect(resolveBeaCorrection(correctionHtml)).toMatchObject({
      correctionState: "corrected",
      correctedAt: { value: "2006-05-04", origin: "bea_explicit_errata_date" },
    });
    const corrected = parseBeaReleasePage(correctionHtml, {
      retrievedAt,
      rawMetadataReference: "fixture:correction",
    });
    expect(corrected.kind).toBe("parsed");
    if (corrected.kind === "parsed") {
      expect(resolveBeaIdentity(corrected.page)).toMatchObject({
        kind: "resolved",
        identity: { artifactExternalKey: "bea:release:06-18" },
      });
      expect(corrected.page.correction.correctionState).toBe("corrected");
    }
    expect(
      resolveBeaCorrection("Same title and period, changed timestamp"),
    ).toEqual({ correctionState: "none", correctedAt: null, evidence: null });
  });
});

function evidence(
  overrides: Partial<BeaReleaseEvidence> = {},
): BeaReleaseEvidence {
  return {
    family: "gdp_advance",
    edition: "advance",
    referencePeriodSet: ["2026-Q2"],
    releaseNumber: {
      raw: "BEA 26—35",
      normalized: "26-35",
      origin: "release_page",
    },
    releaseNumberConflict: false,
    canonicalUrl:
      "https://www.bea.gov/news/2026/gdp-advance-estimate-2nd-quarter-2026",
    multipleCompositeCandidates: false,
    headline: "GDP (Advance Estimate), 2nd Quarter 2026",
    retrievedAt,
    ...overrides,
  };
}
