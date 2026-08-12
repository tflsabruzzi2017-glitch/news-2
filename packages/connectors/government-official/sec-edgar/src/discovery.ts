import type {
  Clock,
  ProvenancedTimestamp,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type {
  SecEdgarClient,
  SecHttpResult,
  SecRequestValidators,
} from "./client.js";
import {
  parseHistoricalSubmissionFileReferences,
  parseSecSubmissionsSnapshot,
} from "./parser.js";
import { parseAcceptanceDateTime, parseFilingDate } from "./eligibility.js";
import type {
  SecFilingRow,
  SecHistoricalSubmissionFileReference,
  SecIssuerEvidence,
  SecMalformedRow,
} from "./types.js";

export interface SecDiscoveredFiling {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: string;
  readonly identityEvidence: {
    readonly cik: string;
    readonly accessionNumber: string;
  };
  readonly issuerEvidence: SecIssuerEvidence;
  readonly filing: SecFilingRow;
  readonly publicationTimeEvidence: ProvenancedTimestamp | null;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
  readonly rawMetadataReference: string;
}

export interface SecDiscoveryProducer {
  produce(): Promise<readonly SecDiscoveredFiling[]>;
}

export type SecDiscoveryResult =
  | {
      readonly kind: "discovered";
      readonly status: 200;
      readonly filings: readonly SecDiscoveredFiling[];
      readonly malformedRows: readonly SecMalformedRow[];
      readonly historicalFileReferences: readonly SecHistoricalSubmissionFileReference[];
      readonly responseFingerprint: string;
      readonly etag: string | null;
      readonly lastModified: string | null;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly responseFingerprint: string;
      readonly reasonCodes: readonly string[];
      readonly status: 200;
    }
  | Exclude<SecHttpResult, { readonly kind: "success" }>;

export class PerCikSubmissionsDiscovery {
  private readonly client: SecEdgarClient;
  private readonly options: {
    readonly sourceId: string;
    readonly deliveryEndpointId: string;
    readonly discoveryStrategy: string;
    readonly clock: Clock;
  };

  public constructor(
    client: SecEdgarClient,
    options: {
      readonly sourceId: string;
      readonly deliveryEndpointId: string;
      readonly discoveryStrategy: string;
      readonly clock: Clock;
    },
  ) {
    this.client = client;
    this.options = options;
  }

  public async discover(input: {
    readonly cik: string;
    readonly validators: SecRequestValidators | null;
  }): Promise<SecDiscoveryResult> {
    const observedAt = this.options.clock.now();
    const response = await this.client.getSubmissions(input);
    if (response.kind !== "success") return response;
    const payload = JSON.parse(
      new TextDecoder().decode(response.body),
    ) as unknown;
    const parsed = parseSecSubmissionsSnapshot(payload);
    if (parsed.kind === "snapshot_corrupt") {
      return { ...parsed, status: 200 };
    }
    return {
      kind: "discovered",
      status: 200,
      filings: parsed.rows.map((filing) => ({
        sourceId: this.options.sourceId,
        deliveryEndpointId: this.options.deliveryEndpointId,
        discoveryStrategy: this.options.discoveryStrategy,
        scopeKey: filing.cik,
        identityEvidence: {
          cik: filing.cik,
          accessionNumber: filing.accessionNumber,
        },
        issuerEvidence: parsed.issuer,
        filing,
        publicationTimeEvidence:
          parseAcceptanceDateTime(filing.acceptanceDateTime) ??
          parseFilingDate(filing.filingDate),
        observedAt,
        retrievedAt: response.receivedAt,
        rawMetadataReference: filing.rawRowFingerprint,
      })),
      malformedRows: parsed.malformedRows,
      historicalFileReferences:
        parseHistoricalSubmissionFileReferences(payload),
      responseFingerprint: parsed.responseFingerprint,
      etag: response.etag,
      lastModified: response.lastModified,
    };
  }
}
