import type {
  Clock,
  HttpHeaders,
  HttpResponse,
  HttpTransport,
  RateLimiter,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type { FedScopeKey } from "./types.js";
import {
  classifyFedHttpStatus,
  computeFedRetryDelayMs,
  fedHasAttemptsRemaining,
  fedRetryAfterPauseUntil,
} from "./access-policy.js";

export interface FedSharedRequestBudget extends RateLimiter {
  pauseUntil(timestamp: UtcTimestamp): void;
}

export interface FedAccessControl {
  isRequestAllowed(): boolean;
  openCircuit(reason: string, at: UtcTimestamp): void;
}

export interface FedRequestValidators {
  readonly etag: string | null;
  readonly lastModified: string | null;
}

export type FedEndpointKind = "rss" | "calendar" | "artifact_page";

export interface FedRetrieveRequest {
  readonly scopeKey: FedScopeKey;
  readonly endpointKind: FedEndpointKind;
  readonly url: string;
  readonly validators: FedRequestValidators | null;
}

export interface FederalReserveClientOptions {
  readonly sourceId: string;
  readonly userAgent: string;
  readonly requestTimeoutMs: number;
  readonly maximumAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
  readonly maximumRedirects: number;
  readonly transport: HttpTransport;
  readonly budget: FedSharedRequestBudget;
  readonly accessControl: FedAccessControl;
  readonly clock: Clock;
  readonly random: () => number;
  readonly wait: (milliseconds: number) => Promise<void>;
}

export type FedHttpResult =
  | {
      readonly kind: "success";
      readonly status: 200;
      readonly body: Uint8Array;
      readonly etag: string | null;
      readonly lastModified: string | null;
      readonly receivedAt: UtcTimestamp;
      readonly finalUrl: string;
    }
  | {
      readonly kind: "not_modified";
      readonly status: 304;
      readonly etag: string | null;
      readonly lastModified: string | null;
      readonly receivedAt: UtcTimestamp;
    }
  | {
      readonly kind: "snapshot_invalid";
      readonly status: 200;
      readonly reason: "invalid_content_type" | "empty_body";
    }
  | {
      readonly kind: "circuit_open";
      readonly status: 403 | null;
    }
  | {
      readonly kind: "endpoint_incident";
      readonly status: 404;
      readonly scopeKey: FedScopeKey;
      readonly quarantine: false;
    }
  | {
      readonly kind: "reconciliation_incident";
      readonly status: 404;
      readonly scopeKey: FedScopeKey;
      readonly existingEvidenceRemainsEligible: true;
      readonly quarantine: false;
    }
  | {
      readonly kind: "dead_letter";
      readonly scopeKey: FedScopeKey;
      readonly attempts: number;
      readonly lastClassification:
        | "transport"
        | "timeout"
        | "transient"
        | "rate_limit";
      readonly futurePollingEligible: true;
    }
  | {
      readonly kind: "terminal_incident";
      readonly status: number | null;
      readonly reason:
        | "unsafe_url"
        | "forbidden_representation_fetch"
        | "unsafe_redirect"
        | "redirect_limit"
        | "terminal_http_status";
    };

const approvedFedHosts = new Set(["www.federalreserve.gov"]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const forbiddenRepresentationExtensions =
  /\.(?:pdf|mp3|mp4|m4a|mov|avi|wav|webm)(?:$|\/)/iu;

export class FederalReserveClient {
  public constructor(private readonly options: FederalReserveClientOptions) {}

  public async retrieve(request: FedRetrieveRequest): Promise<FedHttpResult> {
    const targetIssue = validateTarget(request.url);
    if (targetIssue !== null) {
      return { kind: "terminal_incident", status: null, reason: targetIssue };
    }

    let currentUrl = request.url;
    let attempts = 0;
    let redirects = 0;
    let lastClassification:
      | "transport"
      | "timeout"
      | "transient"
      | "rate_limit" = "transient";
    while (attempts < this.options.maximumAttempts) {
      if (!this.options.accessControl.isRequestAllowed()) {
        return { kind: "circuit_open", status: null };
      }
      await this.options.budget.acquire({
        sourceId: this.options.sourceId,
        requestedAt: this.options.clock.now(),
      });
      attempts += 1;

      let response: HttpResponse;
      try {
        response = await this.options.transport.send({
          method: "GET",
          url: currentUrl,
          timeoutMs: this.options.requestTimeoutMs,
          headers: requestHeaders(
            this.options.userAgent,
            request.endpointKind,
            request.validators,
          ),
        });
      } catch (error: unknown) {
        lastClassification =
          error instanceof Error && error.name === "TimeoutError"
            ? "timeout"
            : "transport";
        if (!fedHasAttemptsRemaining(attempts, this.options.maximumAttempts)) {
          break;
        }
        await this.waitForRetry(attempts - 1);
        continue;
      }

      if (response.status === 200) {
        return validateSuccess(response, request.endpointKind, currentUrl);
      }
      if (response.status === 304) {
        return {
          kind: "not_modified",
          status: 304,
          etag:
            readHeader(response.headers, "etag") ??
            request.validators?.etag ??
            null,
          lastModified:
            readHeader(response.headers, "last-modified") ??
            request.validators?.lastModified ??
            null,
          receivedAt: response.receivedAt,
        };
      }
      if (redirectStatuses.has(response.status)) {
        const location = readHeader(response.headers, "location");
        const nextUrl = resolveRedirect(location, currentUrl);
        if (nextUrl === null || validateTarget(nextUrl) !== null) {
          return {
            kind: "terminal_incident",
            status: response.status,
            reason: "unsafe_redirect",
          };
        }
        redirects += 1;
        if (redirects > this.options.maximumRedirects) {
          return {
            kind: "terminal_incident",
            status: response.status,
            reason: "redirect_limit",
          };
        }
        currentUrl = nextUrl;
        continue;
      }
      const decision = classifyFedHttpStatus(
        response.status,
        request.endpointKind,
      );
      if (decision.action === "open_circuit") {
        this.options.accessControl.openCircuit(
          "fed_http_403_access_policy",
          response.receivedAt,
        );
        return { kind: "circuit_open", status: 403 };
      }
      if (decision.action === "endpoint_incident") {
        return {
          kind: "endpoint_incident",
          status: 404,
          scopeKey: request.scopeKey,
          quarantine: false,
        };
      }
      if (decision.action === "reconciliation_incident") {
        return {
          kind: "reconciliation_incident",
          status: 404,
          scopeKey: request.scopeKey,
          existingEvidenceRemainsEligible: true,
          quarantine: false,
        };
      }
      if (decision.action === "retry") {
        lastClassification = decision.classification;
        if (response.status === 429) {
          const pauseUntil = fedRetryAfterPauseUntil(
            readHeader(response.headers, "retry-after"),
            response.receivedAt,
          );
          if (pauseUntil !== null) this.options.budget.pauseUntil(pauseUntil);
        }
        if (!fedHasAttemptsRemaining(attempts, this.options.maximumAttempts)) {
          break;
        }
        await this.waitForRetry(attempts - 1);
        continue;
      }
      return {
        kind: "terminal_incident",
        status: response.status,
        reason: "terminal_http_status",
      };
    }

    return {
      kind: "dead_letter",
      scopeKey: request.scopeKey,
      attempts,
      lastClassification,
      futurePollingEligible: true,
    };
  }

  private async waitForRetry(retryIndex: number): Promise<void> {
    await this.options.wait(
      computeFedRetryDelayMs({
        retryIndex,
        baseMs: this.options.backoffBaseMs,
        capMs: this.options.backoffCapMs,
        random: this.options.random,
      }),
    );
  }
}

function requestHeaders(
  userAgent: string,
  endpointKind: FedEndpointKind,
  validators: FedRequestValidators | null,
): HttpHeaders {
  const headers: Record<string, string> = {
    "User-Agent": userAgent,
    Accept:
      endpointKind === "rss"
        ? "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8"
        : "text/html, application/xhtml+xml;q=0.9",
    "Accept-Encoding": "gzip, deflate",
  };
  if (validators?.etag !== null && validators?.etag !== undefined) {
    headers["If-None-Match"] = validators.etag;
  }
  if (
    validators?.lastModified !== null &&
    validators?.lastModified !== undefined
  ) {
    headers["If-Modified-Since"] = validators.lastModified;
  }
  return headers;
}

function validateSuccess(
  response: HttpResponse,
  endpointKind: FedEndpointKind,
  finalUrl: string,
): FedHttpResult {
  const contentType = readHeader(response.headers, "content-type");
  if (!validContentType(contentType, endpointKind)) {
    return {
      kind: "snapshot_invalid",
      status: 200,
      reason: "invalid_content_type",
    };
  }
  if (response.body.byteLength === 0) {
    return { kind: "snapshot_invalid", status: 200, reason: "empty_body" };
  }
  return {
    kind: "success",
    status: 200,
    body: response.body,
    etag: readHeader(response.headers, "etag") ?? null,
    lastModified: readHeader(response.headers, "last-modified") ?? null,
    receivedAt: response.receivedAt,
    finalUrl,
  };
}

function validContentType(
  contentType: string | undefined,
  endpointKind: FedEndpointKind,
): boolean {
  if (contentType === undefined) return false;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
  return endpointKind === "rss"
    ? mediaType === "application/rss+xml" ||
        mediaType === "application/xml" ||
        mediaType === "text/xml"
    : mediaType === "text/html" || mediaType === "application/xhtml+xml";
}

function validateTarget(
  rawUrl: string,
): "unsafe_url" | "forbidden_representation_fetch" | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "unsafe_url";
  }
  if (
    url.protocol !== "https:" ||
    !approvedFedHosts.has(url.hostname) ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return "unsafe_url";
  }
  if (forbiddenRepresentationExtensions.test(url.pathname)) {
    return "forbidden_representation_fetch";
  }
  return null;
}

function resolveRedirect(
  location: string | undefined,
  currentUrl: string,
): string | null {
  if (location === undefined) return null;
  try {
    return new URL(location, currentUrl).toString();
  } catch {
    return null;
  }
}

function readHeader(headers: HttpHeaders, name: string): string | undefined {
  const target = name.toLowerCase();
  return Object.entries(headers).find(
    ([key]) => key.toLowerCase() === target,
  )?.[1];
}
