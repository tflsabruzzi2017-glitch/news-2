import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimitRequest,
  UtcTimestamp,
} from "../../../packages/contracts/src/index.js";
import { parseBlsAtomSnapshot } from "../../../packages/connectors/government-official/bls/src/atom-parser.js";
import { parseBlsIcsSchedule } from "../../../packages/connectors/government-official/bls/src/calendar.js";
import {
  BlsClient,
  type BlsHttpResult,
  type BlsSharedRequestBudget,
} from "../../../packages/connectors/government-official/bls/src/client.js";
import {
  parseBlsConnectorConfig,
  type BlsConnectorConfig,
} from "../../../packages/connectors/government-official/bls/src/config.js";
import { resolveBlsIdentity } from "../../../packages/connectors/government-official/bls/src/identity.js";
import { mapBlsCanonicalCandidate } from "../../../packages/connectors/government-official/bls/src/mapper.js";
import { parseBlsReleasePage } from "../../../packages/connectors/government-official/bls/src/page-parser.js";
import type {
  BlsAuditDecision,
  BlsPollOutcomeCounts,
} from "../../../packages/connectors/government-official/bls/src/poll-evidence.js";
import {
  isBlsBootstrapEligible,
  resolveBlsPublication,
} from "../../../packages/connectors/government-official/bls/src/publication.js";
import { hash } from "../../../packages/connectors/government-official/bls/src/shared.js";
import type {
  BlsAtomItem,
  BlsResolvedArtifact,
} from "../../../packages/connectors/government-official/bls/src/types.js";
import { SqliteBlsIngestionStore } from "../../../packages/infrastructure/src/sqlite/bls-ingestion-store.js";
import { SqliteBlsSchedulerStore } from "../../../packages/infrastructure/src/sqlite/bls-scheduler-store.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../../packages/infrastructure/src/sqlite/migrate.js";
import {
  SqliteSourceRateLimiter,
  SystemRateLimiterTime,
  type RateLimiterTime,
} from "../../../packages/infrastructure/src/sqlite/rate-limiter.js";

import {
  createBlsLiveTransport,
  createBlsTransportFromEnvironment,
  isBlsLiveEnabled,
} from "./bls-live-transport.js";

export const BLS_CONTROLLED_SMOKE_FIRST_URL =
  "https://www.bls.gov/feed/cpi.rss" as const;
export const BLS_CONTROLLED_SMOKE_ICS_URL =
  "https://www.bls.gov/schedule/news_release/bls.ics" as const;
export const BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS = 4 as const;
export const BLS_CONTROLLED_SMOKE_PIPELINE_ID =
  "bls_production_pipeline_v1" as const;

export type BlsControlledSmokeStage =
  | "cpi_atom"
  | "cpi_archive"
  | "cpi_conditional"
  | "calendar_ics";

export interface BlsControlledSmokeAttemptEvidence {
  readonly schemaVersion: "bls-controlled-smoke-attempt-v1";
  readonly attemptSequence: number;
  readonly stage: BlsControlledSmokeStage;
  readonly requestedUrl: string;
  readonly responseUrl: string;
  readonly logicalFinalUrl: string | null;
  readonly redirectLocation: string | null;
  readonly startedAt: UtcTimestamp;
  readonly completedAt: UtcTimestamp;
  readonly status: number | null;
  readonly contentType: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly retryAfter: string | null;
  readonly safeHeaders: Readonly<Record<string, string>>;
  readonly responseByteCount: number | null;
  readonly responseBodySha256: string | null;
  readonly limiterRequestedAt: UtcTimestamp;
  readonly limiterAcquiredAt: UtcTimestamp;
  readonly retryReason: string | null;
  readonly transportErrorClass: string | null;
}

export interface BlsControlledSmokeDatabaseCounts {
  readonly sourceItems: number;
  readonly sourceItemVersions: number;
  readonly sourceItemObservations: number;
  readonly blsDiscoveryReceipts: number;
  readonly blsReleaseLedger: number;
  readonly blsReleaseMetadata: number;
  readonly blsReleaseRepresentations: number;
  readonly scopeHealth: number;
  readonly checkpoints: number;
  readonly pollRuns: number;
  readonly quarantine: number;
  readonly deadLetters: number;
}

export interface BlsControlledSmokeReport {
  readonly schemaVersion: "bls-controlled-smoke-report-v1";
  readonly pipelineId: typeof BLS_CONTROLLED_SMOKE_PIPELINE_ID;
  readonly decision:
    | "pass"
    | "blocked_access_control"
    | "blocked_rate_limit"
    | "failed";
  readonly classification: string;
  readonly attemptCount: number;
  readonly maximumAttempts: typeof BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS;
  readonly stageOutcomes: {
    readonly cpiAtom: string;
    readonly cpiArchive: string;
    readonly cpiConditional: string;
    readonly calendarIcs: string;
  };
  readonly transportEvidence: readonly BlsControlledSmokeAttemptEvidence[];
  readonly baselineCounts: BlsControlledSmokeDatabaseCounts;
  readonly finalCounts: BlsControlledSmokeDatabaseCounts;
  readonly databaseChecks: {
    readonly foreignKeyViolations: number;
    readonly integrity: string;
    readonly heldLeases: number;
    readonly migrations: readonly string[];
  };
  readonly accessState: {
    readonly ratePauseUntil: UtcTimestamp | null;
    readonly rateStateVersion: number;
    readonly circuitState: "absent" | "closed" | "open" | "half_open";
    readonly circuitPauseUntil: UtcTimestamp | null;
    readonly scopeHealth: readonly {
      readonly scopeKey: string;
      readonly healthStatus: string;
      readonly leaseHeld: boolean;
    }[];
  };
  readonly usedConfiguredDatabase: false;
  readonly temporaryDatabaseRemoved: boolean;
}

export interface BlsControlledSmokeDependencies {
  readonly createLiveTransport: () => HttpTransport;
  readonly createTemporaryDirectory: () => Promise<string>;
  readonly removeTemporaryDirectory: (path: string) => Promise<void>;
  readonly clock: Clock;
  readonly rateLimiterTime: RateLimiterTime;
  readonly random: () => number;
  readonly wait: (milliseconds: number) => Promise<void>;
}

interface LimiterAcquisition {
  readonly sequence: number;
  readonly requestedAt: UtcTimestamp;
  readonly acquiredAt: UtcTimestamp;
}

class BlsSmokeAttemptBudgetExhaustedError extends Error {
  public constructor() {
    super("BLS controlled-smoke global HTTP-attempt budget exhausted");
    this.name = "BlsSmokeAttemptBudgetExhaustedError";
  }
}

class BlsControlledSmokeBudget implements BlsSharedRequestBudget {
  private count = 0;
  private readonly pending: LimiterAcquisition[] = [];

  public constructor(
    private readonly delegate: BlsSharedRequestBudget,
    private readonly clock: Clock,
  ) {}

  public get attemptCount(): number {
    return this.count;
  }

  public get remaining(): number {
    return BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS - this.count;
  }

  public async acquire(request: RateLimitRequest): Promise<void> {
    if (this.count >= BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS) {
      throw new BlsSmokeAttemptBudgetExhaustedError();
    }
    const requestedAt = this.clock.now();
    await this.delegate.acquire(request);
    this.count += 1;
    this.pending.push({
      sequence: this.count,
      requestedAt,
      acquiredAt: this.clock.now(),
    });
  }

  public pauseUntil(timestamp: UtcTimestamp): void {
    this.delegate.pauseUntil(timestamp);
  }

  public takeAcquisition(): LimiterAcquisition {
    const value = this.pending.shift();
    if (value === undefined) {
      throw new Error("BLS smoke transport has no limiter acquisition");
    }
    return value;
  }
}

class BlsControlledSmokeEvidenceTransport implements HttpTransport {
  private stage: BlsControlledSmokeStage | null = null;
  private readonly records: BlsControlledSmokeAttemptEvidence[] = [];
  private readonly nextRetryReason = new Map<BlsControlledSmokeStage, string>();

  public constructor(
    private readonly delegate: HttpTransport,
    private readonly budget: BlsControlledSmokeBudget,
    private readonly clock: Clock,
  ) {}

  public setStage(stage: BlsControlledSmokeStage): void {
    this.stage = stage;
  }

  public evidence(): readonly BlsControlledSmokeAttemptEvidence[] {
    return this.records.map((value) => ({ ...value }));
  }

  public markStageFinal(stage: BlsControlledSmokeStage, url: string): void {
    const index = this.records.findLastIndex((item) => item.stage === stage);
    const record = this.records[index];
    if (record === undefined) return;
    this.records[index] = {
      ...record,
      logicalFinalUrl: sanitizeUrl(url),
    };
  }

  public async send(request: HttpRequest): Promise<HttpResponse> {
    if (this.stage === null) {
      throw new Error("BLS controlled-smoke stage is not set");
    }
    const stage = this.stage;
    const acquisition = this.budget.takeAcquisition();
    const startedAt = this.clock.now();
    const retryReason = this.nextRetryReason.get(stage) ?? null;
    this.nextRetryReason.delete(stage);
    try {
      const response = await this.delegate.send(request);
      const completedAt = this.clock.now();
      const redirectLocation = redirectEvidence(
        header(response.headers, "location"),
        request.url,
      );
      const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
      this.records.push({
        schemaVersion: "bls-controlled-smoke-attempt-v1",
        attemptSequence: acquisition.sequence,
        stage,
        requestedUrl: sanitizeUrl(request.url),
        responseUrl: sanitizeUrl(request.url),
        logicalFinalUrl: isRedirect ? null : sanitizeUrl(request.url),
        redirectLocation,
        startedAt,
        completedAt,
        status: response.status,
        contentType: boundedHeader(response.headers, "content-type"),
        etag: boundedHeader(response.headers, "etag"),
        lastModified: boundedHeader(response.headers, "last-modified"),
        retryAfter: boundedHeader(response.headers, "retry-after"),
        safeHeaders: safeResponseHeaders(response.headers),
        responseByteCount: response.body.byteLength,
        responseBodySha256: digest(response.body),
        limiterRequestedAt: acquisition.requestedAt,
        limiterAcquiredAt: acquisition.acquiredAt,
        retryReason,
        transportErrorClass: null,
      });
      const nextReason = retryReasonFor(response.status);
      if (nextReason !== null) this.nextRetryReason.set(stage, nextReason);
      return response;
    } catch (error: unknown) {
      this.records.push({
        schemaVersion: "bls-controlled-smoke-attempt-v1",
        attemptSequence: acquisition.sequence,
        stage,
        requestedUrl: sanitizeUrl(request.url),
        responseUrl: sanitizeUrl(request.url),
        logicalFinalUrl: null,
        redirectLocation: null,
        startedAt,
        completedAt: this.clock.now(),
        status: null,
        contentType: null,
        etag: null,
        lastModified: null,
        retryAfter: null,
        safeHeaders: {},
        responseByteCount: null,
        responseBodySha256: null,
        limiterRequestedAt: acquisition.requestedAt,
        limiterAcquiredAt: acquisition.acquiredAt,
        retryReason,
        transportErrorClass:
          error instanceof Error ? error.name : "UnknownTransportError",
      });
      this.nextRetryReason.set(stage, "transport_or_timeout");
      throw error;
    }
  }
}

interface SmokeContext {
  readonly config: BlsConnectorConfig;
  readonly database: SqliteDatabase;
  readonly scheduler: SqliteBlsSchedulerStore;
  readonly ingestion: SqliteBlsIngestionStore;
  readonly client: BlsClient;
  readonly budget: BlsControlledSmokeBudget;
  readonly transport: BlsControlledSmokeEvidenceTransport;
  readonly clock: Clock;
  readonly workerId: string;
  readonly baselineCounts: BlsControlledSmokeDatabaseCounts;
}

interface PartialSmokeResult {
  readonly decision: BlsControlledSmokeReport["decision"];
  readonly classification: string;
  readonly stageOutcomes: BlsControlledSmokeReport["stageOutcomes"];
}

export async function runBlsControlledSmoke(
  rawConfig: unknown,
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: Partial<BlsControlledSmokeDependencies> = {},
): Promise<BlsControlledSmokeReport> {
  if (!isBlsLiveEnabled(environment)) {
    throw new Error(
      "BLS controlled smoke requires exact explicit opt-in BLS_LIVE_ENABLED=true",
    );
  }
  const operatorConfig = parseBlsConnectorConfig(rawConfig);
  requireEnabledScope(operatorConfig, "rss:cpi");
  requireEnabledScope(operatorConfig, "calendar:ics");
  const temporaryDirectory = await (
    dependencies.createTemporaryDirectory ?? defaultTemporaryDirectory
  )();
  await chmod(temporaryDirectory, 0o700);
  const temporaryDatabase = join(temporaryDirectory, "bls.sqlite");
  if (existsSync(temporaryDatabase)) {
    throw new Error(
      "BLS controlled-smoke database must not exist before migration",
    );
  }
  if (resolve(temporaryDatabase) === resolve(operatorConfig.sqlitePath)) {
    throw new Error(
      "BLS controlled smoke cannot use configured normal database",
    );
  }
  const rawObject = rawConfig as Readonly<Record<string, unknown>>;
  const config = parseBlsConnectorConfig({
    ...rawObject,
    sqlitePath: temporaryDatabase,
  });
  let database: SqliteDatabase | null = null;
  let report: Omit<BlsControlledSmokeReport, "temporaryDatabaseRemoved">;
  try {
    database = openSqliteDatabase(temporaryDatabase);
    migrateDatabase(database);
    report = await executeSmoke(config, database, environment, dependencies);
  } finally {
    if (database?.isOpen() === true) database.close();
    await (
      dependencies.removeTemporaryDirectory ?? defaultRemoveTemporaryDirectory
    )(temporaryDirectory);
  }
  return {
    ...report,
    temporaryDatabaseRemoved: !existsSync(temporaryDatabase),
  };
}

async function executeSmoke(
  config: BlsConnectorConfig,
  database: SqliteDatabase,
  environment: NodeJS.ProcessEnv,
  dependencies: Partial<BlsControlledSmokeDependencies>,
): Promise<Omit<BlsControlledSmokeReport, "temporaryDatabaseRemoved">> {
  const rateLimiterTime =
    dependencies.rateLimiterTime ?? new SystemRateLimiterTime();
  const clock = dependencies.clock ?? { now: () => rateLimiterTime.now() };
  const scheduler = new SqliteBlsSchedulerStore(database, clock);
  const baselineCounts = databaseCounts(database);
  for (const scopeKey of ["rss:cpi", "calendar:ics"] as const) {
    scheduler.configureScope({
      sourceId: config.sourceId,
      scopeKey,
      targetIntervalSeconds: scopeKey === "rss:cpi" ? 300 : 21_600,
      nextDueAt: clock.now(),
    });
  }
  const delegateBudget = new SqliteSourceRateLimiter(database, {
    sourceId: config.sourceId,
    requestsPerSecond: config.requestRatePerSecond,
    burstCapacity: config.burstCapacity,
    safetyCeilingPerSecond: 1,
    time: rateLimiterTime,
  });
  const budget = new BlsControlledSmokeBudget(delegateBudget, clock);
  const liveTransport = createBlsTransportFromEnvironment(environment, {
    createLiveTransport:
      dependencies.createLiveTransport ?? createBlsLiveTransport,
  });
  const transport = new BlsControlledSmokeEvidenceTransport(
    liveTransport,
    budget,
    clock,
  );
  const client = new BlsClient({
    sourceId: config.sourceId,
    userAgent: config.userAgent,
    requestTimeoutMs: config.requestTimeoutMs,
    maximumAttempts: config.maximumAttempts,
    backoffBaseMs: config.backoffBaseMs,
    backoffCapMs: config.backoffCapMs,
    maximumRedirects: 2,
    transport,
    budget,
    accessControl: {
      isRequestAllowed: () => scheduler.isRequestAllowed(config.sourceId),
      openCircuit: (reason, at) =>
        scheduler.openCircuit(
          config.sourceId,
          reason,
          at,
          new Date(Date.parse(at) + 30 * 60_000).toISOString(),
        ),
    },
    clock,
    random: dependencies.random ?? Math.random,
    wait:
      dependencies.wait ??
      ((milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))),
    rateLimitBehavior: "return_after_pause",
  });
  const context: SmokeContext = {
    config,
    database,
    scheduler,
    ingestion: new SqliteBlsIngestionStore(database),
    client,
    budget,
    transport,
    clock,
    workerId: `bls-controlled-smoke-${String(process.pid)}`,
    baselineCounts,
  };
  let partial: PartialSmokeResult;
  try {
    partial = await executeStages(context);
  } catch (error: unknown) {
    partial = {
      decision: "failed",
      classification:
        error instanceof BlsSmokeAttemptBudgetExhaustedError
          ? "attempt_budget_exhausted"
          : "controlled_smoke_operational_failure",
      stageOutcomes: emptyStageOutcomes(),
    };
  }
  scheduler.releaseWorkerLeases(config.sourceId, context.workerId);
  return {
    schemaVersion: "bls-controlled-smoke-report-v1",
    pipelineId: BLS_CONTROLLED_SMOKE_PIPELINE_ID,
    ...partial,
    attemptCount: budget.attemptCount,
    maximumAttempts: BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS,
    transportEvidence: transport.evidence(),
    baselineCounts,
    finalCounts: databaseCounts(database),
    databaseChecks: databaseChecks(database),
    accessState: accessState(database),
    usedConfiguredDatabase: false,
  };
}

async function executeStages(
  context: SmokeContext,
): Promise<PartialSmokeResult> {
  const outcomes = mutableStageOutcomes();
  const cpiClaim = {
    sourceId: context.config.sourceId,
    scopeKey: "rss:cpi" as const,
    leaseOwner: context.workerId,
  };
  if (
    !context.scheduler.acquireLease({
      ...cpiClaim,
      now: context.clock.now(),
      expiresAt: plus(context.clock.now(), 120_000),
    })
  ) {
    return failure("cpi_scope_not_claimed", outcomes);
  }
  const startedAt = context.clock.now();
  context.transport.setStage("cpi_atom");
  const atom = await context.client.retrieve({
    scopeKey: "rss:cpi",
    endpointRole: "required_discovery",
    url: BLS_CONTROLLED_SMOKE_FIRST_URL,
    validators: context.scheduler.validators(cpiClaim),
  });
  const atomStop = stoppedResult(atom, outcomes, "cpiAtom");
  if (atomStop !== null) {
    context.scheduler.releaseLease(cpiClaim);
    return atomStop;
  }
  if (atom.kind !== "success") {
    context.scheduler.releaseLease(cpiClaim);
    return failure(`cpi_atom_${atom.kind}`, outcomes);
  }
  context.transport.markStageFinal("cpi_atom", atom.finalUrl);
  outcomes.cpiAtom = "success";
  const parsedAtom = parseBlsAtomSnapshot(new TextDecoder().decode(atom.body), {
    sourceId: context.config.sourceId,
    deliveryEndpointId: `${context.config.deliveryEndpointId}:rss:cpi`,
    discoveryStrategy: "bls_program_atom_v1",
    program: "cpi",
    feedUrl: BLS_CONTROLLED_SMOKE_FIRST_URL,
    observedAt: atom.receivedAt,
    retrievedAt: atom.receivedAt,
  });
  if (parsedAtom.kind !== "enumerated" || parsedAtom.items.length === 0) {
    context.scheduler.releaseLease(cpiClaim);
    return failure("cpi_atom_not_enumerable", outcomes);
  }
  const selected = parsedAtom.items[0];
  if (selected === undefined) {
    context.scheduler.releaseLease(cpiClaim);
    return failure("cpi_atom_no_archive", outcomes);
  }
  context.transport.setStage("cpi_archive");
  const page = await context.client.retrieve({
    scopeKey: "rss:cpi",
    endpointRole: "required_release_page",
    url: selected.archiveUrl,
    validators: null,
    independentEvidenceSufficient: false,
  });
  const pageStop = stoppedResult(page, outcomes, "cpiArchive");
  if (pageStop !== null) {
    context.scheduler.releaseLease(cpiClaim);
    return pageStop;
  }
  if (page.kind !== "success") {
    context.scheduler.releaseLease(cpiClaim);
    return failure(`cpi_archive_${page.kind}`, outcomes);
  }
  context.transport.markStageFinal("cpi_archive", page.finalUrl);
  const persisted = persistSelectedCpi(context, selected, page);
  if (persisted.kind === "failed") {
    context.scheduler.releaseLease(cpiClaim);
    return failure(persisted.reason, outcomes);
  }
  outcomes.cpiArchive = persisted.outcome;
  const counts = zeroCounts();
  const audits: BlsAuditDecision[] = [];
  if (
    persisted.outcome === "accepted" ||
    persisted.outcome === "unchanged" ||
    persisted.outcome === "versioned"
  ) {
    counts[persisted.outcome] = 1;
  } else {
    counts.excluded = 1;
    audits.push({
      decisionId: stableId("blsa", selected.atomId),
      scopeKey: "rss:cpi",
      reason: "OUTSIDE_SEVEN_DAY_PUBLICATION_BOOTSTRAP",
      rulesetVersion: "bls-bootstrap-v1",
      configurationFingerprint: context.config.configurationFingerprint,
      safeOfficialReference: sanitizeUrl(selected.archiveUrl),
      firstObservedAt: selected.observedAt,
      lastObservedAt: selected.observedAt,
    });
  }
  completeScope(context, {
    claim: cpiClaim,
    pollRunId: stableId("bls-smoke-poll", `rss:cpi|${startedAt}`),
    scopeKey: "rss:cpi",
    discoveryStrategy: "bls_program_atom_v1",
    startedAt,
    response: atom,
    cursorPayload: {
      responseFingerprint: parsedAtom.responseFingerprint,
      controlledSmokeSelectedArchive: sanitizeUrl(selected.archiveUrl),
    },
    counts,
    audits,
    nextIntervalSeconds: 300,
  });

  const validators = context.scheduler.validators(cpiClaim);
  if (validators.etag !== null || validators.lastModified !== null) {
    if (context.budget.remaining > 0) {
      context.transport.setStage("cpi_conditional");
      const conditional = await context.client.retrieve({
        scopeKey: "rss:cpi",
        endpointRole: "required_discovery",
        url: BLS_CONTROLLED_SMOKE_FIRST_URL,
        validators,
      });
      const conditionalStop = stoppedResult(
        conditional,
        outcomes,
        "cpiConditional",
      );
      if (conditionalStop !== null) return conditionalStop;
      if (conditional.kind === "not_modified") {
        context.transport.markStageFinal(
          "cpi_conditional",
          BLS_CONTROLLED_SMOKE_FIRST_URL,
        );
        outcomes.cpiConditional = "not_modified";
      } else if (conditional.kind === "success") {
        context.transport.markStageFinal(
          "cpi_conditional",
          conditional.finalUrl,
        );
        const parsed = parseBlsAtomSnapshot(
          new TextDecoder().decode(conditional.body),
          {
            sourceId: context.config.sourceId,
            deliveryEndpointId: `${context.config.deliveryEndpointId}:rss:cpi`,
            discoveryStrategy: "bls_program_atom_v1",
            program: "cpi",
            feedUrl: BLS_CONTROLLED_SMOKE_FIRST_URL,
            observedAt: conditional.receivedAt,
            retrievedAt: conditional.receivedAt,
          },
        );
        if (parsed.kind !== "enumerated") {
          return failure("cpi_conditional_snapshot_corrupt", outcomes);
        }
        outcomes.cpiConditional = "success_200";
      } else {
        return failure(`cpi_conditional_${conditional.kind}`, outcomes);
      }
    } else {
      outcomes.cpiConditional = "not_run_budget_exhausted";
    }
  } else {
    outcomes.cpiConditional = "unresolved_no_validators";
  }

  if (context.budget.remaining > 0) {
    const icsResult = await runIcsStage(context, outcomes);
    if (icsResult !== null) return icsResult;
  } else {
    outcomes.calendarIcs = "not_run_budget_exhausted";
  }
  return {
    decision: "pass",
    classification: "controlled_smoke_completed",
    stageOutcomes: outcomes,
  };
}

async function runIcsStage(
  context: SmokeContext,
  outcomes: ReturnType<typeof mutableStageOutcomes>,
): Promise<PartialSmokeResult | null> {
  const claim = {
    sourceId: context.config.sourceId,
    scopeKey: "calendar:ics" as const,
    leaseOwner: context.workerId,
  };
  const startedAt = context.clock.now();
  if (
    !context.scheduler.acquireLease({
      ...claim,
      now: startedAt,
      expiresAt: plus(startedAt, 120_000),
    })
  ) {
    return failure("ics_scope_not_claimed", outcomes);
  }
  context.transport.setStage("calendar_ics");
  const response = await context.client.retrieve({
    scopeKey: "calendar:ics",
    endpointRole: "required_discovery",
    url: BLS_CONTROLLED_SMOKE_ICS_URL,
    validators: context.scheduler.validators(claim),
  });
  const stopped = stoppedResult(response, outcomes, "calendarIcs");
  if (stopped !== null) {
    context.scheduler.releaseLease(claim);
    return stopped;
  }
  if (response.kind !== "success") {
    context.scheduler.releaseLease(claim);
    return failure(`calendar_ics_${response.kind}`, outcomes);
  }
  context.transport.markStageFinal("calendar_ics", response.finalUrl);
  const parsed = parseBlsIcsSchedule(
    new TextDecoder().decode(response.body),
    BLS_CONTROLLED_SMOKE_ICS_URL,
  );
  if (parsed.kind !== "enumerated") {
    context.scheduler.releaseLease(claim);
    return failure("calendar_ics_snapshot_corrupt", outcomes);
  }
  const counts = zeroCounts();
  counts.quarantined = parsed.malformedCount;
  counts.excluded = parsed.events.filter(
    ({ program }) => program === "excluded",
  ).length;
  completeScope(context, {
    claim,
    pollRunId: stableId("bls-smoke-poll", `calendar:ics|${startedAt}`),
    scopeKey: "calendar:ics",
    discoveryStrategy: "bls_schedule_v1",
    startedAt,
    response,
    cursorPayload: {
      scheduledEventCount: parsed.events.length,
      malformedCount: parsed.malformedCount,
    },
    counts,
    audits: [],
    nextIntervalSeconds: 21_600,
  });
  outcomes.calendarIcs = "success";
  return null;
}

function persistSelectedCpi(
  context: SmokeContext,
  item: BlsAtomItem,
  page: Extract<BlsHttpResult, { kind: "success" }>,
):
  | {
      readonly kind: "persisted";
      readonly outcome:
        | "accepted"
        | "unchanged"
        | "versioned"
        | "outside_bootstrap";
    }
  | { readonly kind: "failed"; readonly reason: string } {
  const parsed = parseBlsReleasePage(new TextDecoder().decode(page.body), {
    sourceUrl: page.finalUrl,
    retrievedAt: page.receivedAt,
  });
  if (parsed.kind !== "parsed" || parsed.release.program !== "cpi") {
    return { kind: "failed", reason: "cpi_archive_semantic_mismatch" };
  }
  if (parsed.release.edition === null) {
    return { kind: "failed", reason: "cpi_archive_missing_edition" };
  }
  const evidence = {
    ...parsed.release,
    publicationEvidence: [
      ...parsed.release.publicationEvidence,
      {
        precedence: 2 as const,
        timestamp: item.publicationEvidence,
        evidenceUrl: item.archiveUrl,
      },
    ],
    rawMetadataReferences: [
      ...parsed.release.rawMetadataReferences,
      item.rawMetadataReference,
    ],
  };
  const identity = resolveBlsIdentity(evidence);
  if (identity.kind !== "resolved") {
    return { kind: "failed", reason: identity.reasonCodes.join("|") };
  }
  const existing = context.ingestion.findDiscoveryReceipt(
    context.config.sourceId,
    identity.identity.artifactExternalKey,
  );
  const firstSeenAt =
    existing === null || item.observedAt < existing.firstObservedAt
      ? item.observedAt
      : existing.firstObservedAt;
  const publication = resolveBlsPublication({
    artifactExternalKey: identity.identity.artifactExternalKey,
    firstSeenAt,
    evidence: evidence.publicationEvidence,
  });
  if (publication.kind !== "resolved") {
    return { kind: "failed", reason: publication.reasonCodes.join("|") };
  }
  if (
    !isBlsBootstrapEligible(
      publication.publishedAt,
      context.clock.now(),
      context.config.bootstrapLookbackDays,
    )
  ) {
    return { kind: "persisted", outcome: "outside_bootstrap" };
  }
  const artifact: BlsResolvedArtifact = {
    ...evidence,
    program: "cpi",
    edition: parsed.release.edition,
    resolvedIdentity: identity.identity,
    publication,
  };
  const mapped = mapBlsCanonicalCandidate({
    artifact,
    firstSeenAt,
    rightsPolicySnapshotId: context.config.rightsPolicySnapshotId,
    connectorVersion: context.config.connectorVersion,
  });
  if (mapped.kind !== "mapped") {
    return { kind: "failed", reason: mapped.reasonCodes.join("|") };
  }
  const persisted = context.ingestion.persistAcceptedRelease({
    receiptCandidate: {
      receiptId: stableId("bls-receipt", identity.identity.artifactExternalKey),
      sourceId: context.config.sourceId,
      releaseExternalKey: identity.identity.artifactExternalKey,
      identityBasis: identity.identity.basis,
      identityRuleVersion: identity.identity.ruleVersion,
      firstObservedAt: item.observedAt,
    },
    sourceItem: mapped.sourceItem,
    sourceItemVersion: mapped.sourceItemVersion,
    observation: mapped.observation,
    entityEvidence: mapped.entityEvidence,
    blsMetadata: mapped.blsMetadata,
    representations: mapped.representations,
  });
  return { kind: "persisted", outcome: persisted.decision };
}

function completeScope(
  context: SmokeContext,
  input: {
    readonly claim: {
      readonly sourceId: string;
      readonly scopeKey: "rss:cpi" | "calendar:ics";
      readonly leaseOwner: string;
    };
    readonly pollRunId: string;
    readonly scopeKey: "rss:cpi" | "calendar:ics";
    readonly discoveryStrategy: "bls_program_atom_v1" | "bls_schedule_v1";
    readonly startedAt: UtcTimestamp;
    readonly response: {
      readonly status: 200;
      readonly etag: string | null;
      readonly lastModified: string | null;
    };
    readonly cursorPayload: Readonly<Record<string, unknown>>;
    readonly counts: BlsPollOutcomeCounts;
    readonly audits: readonly BlsAuditDecision[];
    readonly nextIntervalSeconds: number;
  },
): void {
  const completedAt = context.clock.now();
  context.scheduler.recordSuccess({
    claim: input.claim,
    pollRunId: input.pollRunId,
    deliveryEndpointId: `${context.config.deliveryEndpointId}:${input.scopeKey}`,
    discoveryStrategy: input.discoveryStrategy,
    startedAt: input.startedAt,
    completedAt,
    nextDueAt: plus(completedAt, input.nextIntervalSeconds * 1000),
    httpStatus: input.response.status,
    etag: input.response.etag,
    lastModified: input.response.lastModified,
    cursorVersion: 1,
    cursorPayload: input.cursorPayload,
    pollRunEvidence: {
      schemaVersion: "bls-poll-evidence-v1",
      outcomeCounts: input.counts,
      auditDecisions: input.audits,
    },
    connectorVersion: context.config.connectorVersion,
  });
}

function stoppedResult(
  result: BlsHttpResult,
  outcomes: ReturnType<typeof mutableStageOutcomes>,
  key: keyof ReturnType<typeof mutableStageOutcomes>,
): PartialSmokeResult | null {
  if (result.kind === "access_blocked") {
    outcomes[key] = "access_blocked";
    return {
      decision: "blocked_access_control",
      classification:
        "BLS CONTROLLED LIVE SMOKE — BLOCKED BY SOURCE ACCESS CONTROL",
      stageOutcomes: outcomes,
    };
  }
  if (result.kind === "rate_limited") {
    outcomes[key] = "rate_limited";
    return {
      decision: "blocked_rate_limit",
      classification: "BLS CONTROLLED LIVE SMOKE — BLOCKED BY RATE LIMIT",
      stageOutcomes: outcomes,
    };
  }
  if (
    result.kind === "dead_letter" &&
    result.attempts === BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS
  ) {
    outcomes[key] = "attempt_budget_exhausted";
    return {
      decision: "failed",
      classification: "attempt_budget_exhausted",
      stageOutcomes: outcomes,
    };
  }
  return null;
}

function failure(
  classification: string,
  outcomes: ReturnType<typeof mutableStageOutcomes>,
): PartialSmokeResult {
  return { decision: "failed", classification, stageOutcomes: outcomes };
}

function mutableStageOutcomes(): {
  cpiAtom: string;
  cpiArchive: string;
  cpiConditional: string;
  calendarIcs: string;
} {
  return {
    cpiAtom: "not_run",
    cpiArchive: "not_run",
    cpiConditional: "not_run",
    calendarIcs: "not_run",
  };
}

function emptyStageOutcomes(): BlsControlledSmokeReport["stageOutcomes"] {
  return mutableStageOutcomes();
}

function zeroCounts(): {
  accepted: number;
  unchanged: number;
  versioned: number;
  excluded: number;
  quarantined: number;
} {
  return {
    accepted: 0,
    unchanged: 0,
    versioned: 0,
    excluded: 0,
    quarantined: 0,
  };
}

function databaseCounts(
  database: SqliteDatabase,
): BlsControlledSmokeDatabaseCounts {
  return {
    sourceItems: count(database, "source_items", "source_id='bls'"),
    sourceItemVersions: count(
      database,
      "source_item_versions",
      "source_item_id IN (SELECT source_item_id FROM source_items WHERE source_id='bls')",
    ),
    sourceItemObservations: count(
      database,
      "source_item_observations",
      "source_item_id IN (SELECT source_item_id FROM source_items WHERE source_id='bls')",
    ),
    blsDiscoveryReceipts: count(database, "bls_discovery_receipts"),
    blsReleaseLedger: count(database, "bls_release_ledger"),
    blsReleaseMetadata: count(database, "bls_release_metadata"),
    blsReleaseRepresentations: count(database, "bls_release_representations"),
    scopeHealth: count(database, "bls_scope_health", "source_id='bls'"),
    checkpoints: count(database, "connector_checkpoints", "source_id='bls'"),
    pollRuns: count(database, "connector_poll_runs", "source_id='bls'"),
    quarantine: count(database, "quarantine_records", "source_id='bls'"),
    deadLetters: count(database, "dead_letter_jobs", "source_id='bls'"),
  };
}

function databaseChecks(database: SqliteDatabase) {
  return {
    foreignKeyViolations: database.pragmaRows("foreign_key_check").length,
    integrity: String(database.pragmaValue("integrity_check")),
    heldLeases: count(
      database,
      "bls_scope_health",
      "source_id='bls' AND lease_owner IS NOT NULL",
    ),
    migrations: database
      .all<{
        readonly version: string;
      }>("SELECT version FROM schema_migrations ORDER BY version")
      .map(({ version }) => version),
  };
}

function accessState(
  database: SqliteDatabase,
): BlsControlledSmokeReport["accessState"] {
  const rate = database.get<{
    readonly pause_until: UtcTimestamp | null;
    readonly version: number;
  }>(
    "SELECT pause_until, version FROM connector_rate_state WHERE source_id='bls'",
  );
  const circuit = database.get<{
    readonly state: "closed" | "open" | "half_open";
    readonly pause_until: UtcTimestamp | null;
  }>(
    "SELECT state, pause_until FROM connector_circuit_breakers WHERE source_id='bls'",
  );
  return {
    ratePauseUntil: rate?.pause_until ?? null,
    rateStateVersion: rate?.version ?? 0,
    circuitState: circuit?.state ?? "absent",
    circuitPauseUntil: circuit?.pause_until ?? null,
    scopeHealth: database
      .all<{
        readonly scopeKey: string;
        readonly healthStatus: string;
        readonly leaseHeld: number;
      }>(
        `SELECT scope_key scopeKey, health_status healthStatus,
              CASE WHEN lease_owner IS NULL THEN 0 ELSE 1 END leaseHeld
       FROM bls_scope_health WHERE source_id='bls' ORDER BY scope_key`,
      )
      .map((row) => ({
        scopeKey: row.scopeKey,
        healthStatus: row.healthStatus,
        leaseHeld: row.leaseHeld === 1,
      })),
  };
}

function count(
  database: SqliteDatabase,
  table: string,
  where: string | null = null,
): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) count FROM ${table}${where === null ? "" : ` WHERE ${where}`}`,
    )?.count ?? 0
  );
}

function requireEnabledScope(
  config: BlsConnectorConfig,
  scopeKey: "rss:cpi" | "calendar:ics",
): void {
  if (
    !config.scopes.some((scope) => scope.scopeKey === scopeKey && scope.enabled)
  ) {
    throw new Error(`BLS controlled smoke requires enabled ${scopeKey} scope`);
  }
}

function safeResponseHeaders(
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const allowed = ["cache-control", "expires", "age", "date", "server", "via"];
  return Object.fromEntries(
    allowed.flatMap((name) => {
      const value = boundedHeader(headers, name);
      return value === null ? [] : [[name, value]];
    }),
  );
}

function boundedHeader(
  headers: Readonly<Record<string, string>>,
  name: string,
): string | null {
  const value = header(headers, name);
  return value === null ? null : value.slice(0, 512);
}

function header(
  headers: Readonly<Record<string, string>>,
  name: string,
): string | null {
  const target = name.toLowerCase();
  const entry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === target,
  );
  return entry?.[1] ?? null;
}

function redirectEvidence(value: string | null, base: string): string | null {
  if (value === null) return null;
  try {
    return sanitizeUrl(new URL(value, base).toString());
  } catch {
    return rejectedDigest(value);
  }
}

function sanitizeUrl(value: string): string {
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      url.hostname === "www.bls.gov" &&
      url.username === "" &&
      url.password === "" &&
      !url.pathname.split("/").includes("..")
    ) {
      return `${url.origin}${url.pathname}`;
    }
  } catch {
    // Fall through to bounded digest evidence.
  }
  return rejectedDigest(value);
}

function rejectedDigest(value: string): string {
  return `rejected:${hash(value)}`;
}

function digest(value: Uint8Array): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function retryReasonFor(status: number): string | null {
  if ([301, 302, 303, 307, 308].includes(status)) return "redirect";
  if (status === 429) return "rate_limit";
  if (status >= 500 && status <= 599) return "transient_http_5xx";
  return null;
}

function stableId(prefix: string, value: string): string {
  return `${prefix}-${createHash("sha256").update(value).digest("hex")}`;
}

function plus(value: UtcTimestamp, milliseconds: number): UtcTimestamp {
  return new Date(Date.parse(value) + milliseconds).toISOString();
}

async function defaultTemporaryDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), "bls-controlled-smoke-"));
}

async function defaultRemoveTemporaryDirectory(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}
