import type {
  DeadLetterJob,
  QuarantineRecord,
  ReplayRequest,
} from "./failure-contracts.js";
import type {
  CanonicalPersistenceBundle,
  EntityEvidence,
  ProvenancedTimestamp,
  ProviderItemIdentifier,
  UtcTimestamp,
} from "./source-item.js";

export const INGESTION_PORTS_VERSION = 1 as const;

export type CursorPayload = Readonly<Record<string, unknown>>;

export type EvidenceValue<T> =
  | {
      readonly kind: "present";
      readonly value: T;
      readonly origin: string;
    }
  | {
      readonly kind: "absent";
      readonly reason: string;
    };

export interface CheckpointEnvelope {
  readonly sourceId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: string;
  readonly cursorVersion: number;
  readonly cursorPayload: CursorPayload;
  readonly lastCompleteRunId: string;
  readonly updatedAt: UtcTimestamp;
}

export interface DiscoveredSourceItem {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: string;
  readonly canonicalExternalId: string | null;
  readonly providerItemIdentifiers: readonly ProviderItemIdentifier[];
  readonly identityEvidence: readonly EntityEvidence[];
  readonly sourceUrlEvidence: EvidenceValue<string>;
  readonly publicationTimeEvidence: readonly ProvenancedTimestamp[];
  readonly publicationTimeAbsenceReason: string | null;
  readonly updatedTimeEvidence: EvidenceValue<ProvenancedTimestamp>;
  readonly effectiveTimeEvidence: EvidenceValue<ProvenancedTimestamp>;
  readonly originalLanguageEvidence: EvidenceValue<string>;
  readonly headlineEvidence: EvidenceValue<string>;
  readonly excerptEvidence: EvidenceValue<string>;
  readonly authorEvidence: EvidenceValue<string>;
  readonly entityEvidence: readonly EntityEvidence[];
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
  readonly rawMetadataReference: string | null;
}

export interface DiscoveryRequest {
  readonly sourceId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: string;
  readonly checkpoint: CheckpointEnvelope | null;
}

export type DiscoveryResult =
  | {
      readonly kind: "success";
      readonly records: readonly DiscoveredSourceItem[];
      readonly checkpointCandidate: CheckpointEnvelope | null;
    }
  | {
      readonly kind: "not_modified";
      readonly checkpointCandidate: CheckpointEnvelope;
    };

export interface DiscoveryPort {
  discover(request: DiscoveryRequest): Promise<DiscoveryResult>;
}

export interface SourceItemRepository {
  persist(bundle: CanonicalPersistenceBundle): Promise<void>;
  findById(sourceItemId: string): Promise<CanonicalPersistenceBundle | null>;
}

export interface IdentityLedgerKey {
  readonly sourceId: string;
  readonly scopeKey: string;
  readonly canonicalExternalId: string;
}

export interface IdentityLedgerEntry {
  readonly key: IdentityLedgerKey;
  readonly sourceItemId: string | null;
  readonly contentFingerprint: string;
  readonly decision: string;
  readonly firstObservedAt: UtcTimestamp;
  readonly lastObservedAt: UtcTimestamp;
}

export interface IdentityLedger {
  find(key: IdentityLedgerKey): Promise<IdentityLedgerEntry | null>;
  persist(entry: IdentityLedgerEntry): Promise<void>;
}

export interface CheckpointRepository {
  find(
    sourceId: string,
    discoveryStrategy: string,
    scopeKey: string,
  ): Promise<CheckpointEnvelope | null>;
  persist(checkpoint: CheckpointEnvelope): Promise<void>;
}

export interface QuarantineRepository {
  persist(record: QuarantineRecord): Promise<void>;
  replay(request: ReplayRequest): Promise<void>;
}

export interface DeadLetterRepository {
  persist(job: DeadLetterJob): Promise<void>;
  replay(request: ReplayRequest): Promise<void>;
}

export interface Clock {
  now(): UtcTimestamp;
}

export interface RateLimitRequest {
  readonly sourceId: string;
  readonly requestedAt: UtcTimestamp;
}

export interface RateLimiter {
  acquire(request: RateLimitRequest): Promise<void>;
}

export type HttpHeaders = Readonly<Record<string, string>>;

export interface HttpRequest {
  readonly method: "GET";
  readonly url: string;
  readonly headers: HttpHeaders;
  readonly timeoutMs: number;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: HttpHeaders;
  readonly body: Uint8Array;
  readonly receivedAt: UtcTimestamp;
}

export interface HttpTransport {
  send(request: HttpRequest): Promise<HttpResponse>;
}
