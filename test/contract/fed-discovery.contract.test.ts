import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { FedDiscoveryAdapter } from "../../packages/connectors/government-official/federal-reserve/src/discovery.js";

describe("Federal Reserve discovery contract", () => {
  it("emits resolved stable identity while retaining delivery identifiers as evidence", async () => {
    const xml = await readFile(
      new URL(
        "../fixtures/federal-reserve/rss/press_monetary.xml",
        import.meta.url,
      ),
      "utf8",
    );
    const result = await new FedDiscoveryAdapter({
      retrieve: () => Promise.reject(new Error("page retrieval not expected")),
    }).discover({
      sourceId: "federal_reserve_board",
      deliveryEndpointId: "fed_press_monetary",
      discoveryStrategy: "fed_rss",
      scopeKey: "press_monetary",
      endpoint: "https://www.federalreserve.gov/feeds/press_monetary.xml",
      body: xml,
      observedAt: "2026-08-25T00:00:00.000Z",
      retrievedAt: "2026-08-25T00:00:01.000Z",
      asOf: "2026-08-25T00:00:00.000Z",
      currentYear: 2026,
      bootstrapLookbackDays: 7,
      currentPublication: () => null,
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const resolved = result.outcomes.find(({ kind }) => kind === "resolved");
    expect(resolved?.kind).toBe("resolved");
    if (resolved?.kind !== "resolved") return;
    expect(resolved.artifact.resolvedIdentity.artifactExternalKey).toMatch(
      /^fed:official:/u,
    );
    expect(resolved.artifact.discoveryEvidence[0]).toMatchObject({
      kind: "rss",
      entryGuid: "FRB:press:monetary20260819a",
    });
    expect(
      resolved.artifact.resolvedIdentity.artifactExternalKey,
    ).not.toContain("FRB:press:monetary20260819a");
  });

  it("has no persistence, scheduling, or canonical schema dependency", async () => {
    const source = await readFile(
      new URL(
        "../../packages/connectors/government-official/federal-reserve/src/discovery.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).not.toMatch(/Sqlite|INSERT INTO|source_items|scheduler/iu);
  });
});
