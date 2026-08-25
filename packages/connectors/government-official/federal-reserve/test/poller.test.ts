import { describe, expect, it } from "vitest";

import type { FedHttpResult } from "../src/client.js";
import { FederalReservePoller } from "../src/poller.js";

describe("Federal Reserve poller status composition", () => {
  it.each([
    ["not_modified", "completed_not_modified"],
    ["endpoint_incident", "endpoint_incident"],
    ["circuit_open", "circuit_open"],
    ["dead_letter", "dead_letter"],
  ] as const)("maps %s without parsing a body", async (httpKind, expected) => {
    const calls: string[] = [];
    const poller = new FederalReservePoller({
      config: config(),
      scheduler: {
        claimScope: () => ({
          kind: "claimed",
          claim: {
            sourceId: "federal_reserve_board",
            scopeKey: "press_monetary",
            leaseOwner: "worker",
          },
        }),
        validators: () => ({ etag: '"one"', lastModified: null }),
        complete: () => calls.push("complete"),
        endpointIncident: () => calls.push("endpoint"),
        deadLetter: () => calls.push("dead-letter-health"),
        release: () => calls.push("release"),
      },
      client: { retrieve: () => Promise.resolve(http(httpKind)) },
      discovery: {
        discover: () => Promise.reject(new Error("must not parse")),
      },
      ingestion: {
        findCurrentPublishedAt: () => null,
        persistAcceptedArtifact: () => ({
          decision: "accepted",
          versionNumber: 1,
          receipt: {} as never,
        }),
        persistFilteredOtherAnnouncement: () => undefined,
        persistArtifactQuarantine: () => undefined,
        persistDeadLetter: () => calls.push("dead-letter-record"),
        persistSnapshotQuarantine: () => calls.push("quarantine"),
      },
      clock: { now: () => "2026-08-25T00:00:00.000Z" },
      idFactory: (kind) => `${kind}-1`,
    });
    const result = await poller.pollScope("press_monetary", "worker");
    expect(result.kind).toBe(expected);
    if (httpKind === "not_modified") expect(calls).toEqual(["complete"]);
    if (httpKind === "endpoint_incident") expect(calls).toEqual(["endpoint"]);
    if (httpKind === "circuit_open") expect(calls).toEqual(["release"]);
    if (httpKind === "dead_letter") {
      expect(calls).toEqual(["dead-letter-record", "dead-letter-health"]);
    }
  });
});

function config() {
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_board",
    connectorVersion: "0.1.0",
    rightsPolicySnapshotId: "rights:fed:v1",
    bootstrapLookbackDays: 7,
    configurationFingerprint: "sha256:config",
    otherAnnouncementsRuleset: {
      version: "fed-other:v1",
      governanceReference: "registry:fed-other:v1",
      defaultDecision: "filter" as const,
      rules: [],
      rulesetFingerprint: "sha256:rules",
    },
    scopes: [
      {
        scopeKey: "press_monetary" as const,
        endpoint: "https://www.federalreserve.gov/feeds/press_monetary.xml",
        enabled: true,
        accessMethod: "rss" as const,
        defaultDecision: "include_all_valid" as const,
      },
    ],
  };
}

function http(kind: string): FedHttpResult {
  if (kind === "not_modified") {
    return {
      kind,
      status: 304,
      etag: '"one"',
      lastModified: null,
      receivedAt: "2026-08-25T00:00:00.000Z",
    };
  }
  if (kind === "endpoint_incident") {
    return {
      kind,
      status: 404,
      scopeKey: "press_monetary",
      quarantine: false,
    };
  }
  if (kind === "circuit_open") return { kind, status: 403 };
  return {
    kind: "dead_letter",
    scopeKey: "press_monetary",
    attempts: 4,
    lastClassification: "transient",
    futurePollingEligible: true,
  };
}
