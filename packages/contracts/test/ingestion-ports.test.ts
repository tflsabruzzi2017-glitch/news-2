import { describe, expect, it } from "vitest";

import { INGESTION_PORTS_VERSION } from "../src/ingestion-ports.js";
import type {
  CheckpointEnvelope,
  Clock,
  DiscoveredSourceItem,
  DiscoveryPort,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimiter,
} from "../src/ingestion-ports.js";

const discovered: DiscoveredSourceItem = {
  sourceId: "sec_edgar",
  deliveryEndpointId: "sec_submissions",
  discoveryStrategy: "per_cik_submissions",
  scopeKey: "0000000001",
  canonicalExternalId: "0000000000-26-000001",
  providerItemIdentifiers: [
    { namespace: "accession_number", value: "0000000000-26-000001" },
  ],
  identityEvidence: [
    { kind: "legal_entity_identifier", namespace: "cik", value: "0000000001" },
  ],
  sourceUrlEvidence: {
    kind: "present",
    value:
      "https://www.sec.gov/Archives/edgar/data/1/000000000026000001/example.htm",
    origin: "official_archive_url",
  },
  publicationTimeEvidence: [
    {
      value: "2026-08-12T12:34:56Z",
      precision: "second",
      timezone: "UTC",
      origin: "sec_acceptance_datetime",
    },
  ],
  publicationTimeAbsenceReason: null,
  updatedTimeEvidence: {
    kind: "absent",
    reason: "source_does_not_supply_item_update_time",
  },
  effectiveTimeEvidence: {
    kind: "absent",
    reason: "not_evaluated_in_step_4_1",
  },
  originalLanguageEvidence: {
    kind: "absent",
    reason: "not_evaluated",
  },
  headlineEvidence: {
    kind: "present",
    value: "Example Corp — Form 8-K",
    origin: "connector_generated_metadata_label",
  },
  excerptEvidence: { kind: "absent", reason: "not_ingested" },
  authorEvidence: { kind: "absent", reason: "not_supplied" },
  entityEvidence: [
    { kind: "organization", namespace: "cik", value: "0000000001" },
  ],
  observedAt: "2026-08-12T12:35:00Z",
  retrievedAt: "2026-08-12T12:35:01Z",
  rawMetadataReference: "safe-ref-1",
};

const checkpoint: CheckpointEnvelope = {
  sourceId: "sec_edgar",
  discoveryStrategy: "per_cik_submissions",
  scopeKey: "0000000001",
  cursorVersion: 1,
  cursorPayload: { etag: '"example"' },
  lastCompleteRunId: "run-1",
  updatedAt: "2026-08-12T12:35:02Z",
};

describe("provider-neutral ingestion ports", () => {
  it("loads the versioned runtime module", () => {
    expect(INGESTION_PORTS_VERSION).toBe(1);
  });

  it("carries evidence and strategy state without a provider payload", () => {
    expect(discovered.discoveryStrategy).toBe("per_cik_submissions");
    expect(discovered.identityEvidence[0]?.namespace).toBe("cik");
    expect(discovered.originalLanguageEvidence).toEqual({
      kind: "absent",
      reason: "not_evaluated",
    });
    expect(checkpoint.cursorPayload).toEqual({ etag: '"example"' });
  });

  it("supports deterministic substitutes for boundary ports", async () => {
    const discovery: DiscoveryPort = {
      discover: () =>
        Promise.resolve({
          kind: "success",
          records: [discovered],
          checkpointCandidate: checkpoint,
        }),
    };
    const clock: Clock = { now: () => "2026-08-12T12:35:00Z" };
    const limiter: RateLimiter = { acquire: () => Promise.resolve() };
    const transport: HttpTransport = {
      send: (request: HttpRequest): Promise<HttpResponse> =>
        Promise.resolve({
          status: 200,
          headers: {},
          body: new TextEncoder().encode(request.url),
          receivedAt: clock.now(),
        }),
    };

    await limiter.acquire({ sourceId: "sec_edgar", requestedAt: clock.now() });
    const result = await discovery.discover({
      sourceId: "sec_edgar",
      discoveryStrategy: "per_cik_submissions",
      scopeKey: "0000000001",
      checkpoint: null,
    });
    const response = await transport.send({
      method: "GET",
      url: "https://example.invalid/offline",
      headers: {},
      timeoutMs: 1,
    });

    expect(result.kind).toBe("success");
    expect(response.status).toBe(200);
  });
});
