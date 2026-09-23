import type {
  Clock,
  HttpHeaders,
  HttpResponse,
  HttpTransport,
  RateLimiter,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import {
  classifyBlsHttpStatus,
  computeFullJitterDelayMs,
  hasAttemptsRemaining,
  parseRetryAfter,
} from "./access-policy.js";

export type BlsScopeKey =
  | `rss:${"empsit" | "cpi" | "ppi" | "jolts" | "eci" | "prod2" | "ximpim"}`
  | "calendar:release"
  | "calendar:ics"
  | "calendar:prod2";

export type BlsEndpointRole =
  | "required_discovery"
  | "required_release_page"
  | "optional_representation";

export interface BlsSharedRequestBudget extends RateLimiter {
  pauseUntil(timestamp: UtcTimestamp): void;
}

export interface BlsAccessControl {
  isRequestAllowed(): boolean;
  openCircuit(reason: string, at: UtcTimestamp): void;
}

export interface BlsRequestValidators {
  readonly etag: string | null;
  readonly lastModified: string | null;
}

export interface BlsRetrieveRequest {
  readonly scopeKey: BlsScopeKey;
  readonly endpointRole: BlsEndpointRole;
  readonly url: string;
  readonly validators: BlsRequestValidators | null;
  readonly independentEvidenceSufficient?: boolean;
}

export interface BlsClientOptions {
  readonly sourceId: string;
  readonly userAgent: string;
  readonly requestTimeoutMs: number;
  readonly maximumAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
  readonly maximumRedirects: number;
  readonly transport: HttpTransport;
  readonly budget: BlsSharedRequestBudget;
  readonly accessControl: BlsAccessControl;
  readonly clock: Clock;
  readonly random: () => number;
  readonly wait: (milliseconds: number) => Promise<void>;
  readonly rateLimitBehavior?: "retry" | "return_after_pause";
}

export type BlsHttpResult =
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
  | { readonly kind: "access_blocked"; readonly status: 403 | null }
  | {
      readonly kind: "rate_limited";
      readonly status: 429;
      readonly retryAt: UtcTimestamp;
    }
  | { readonly kind: "source_incident"; readonly status: 404 }
  | {
      readonly kind: "reconciliation_incident";
      readonly status: 404;
      readonly existingEvidenceRemainsEligible: true;
    }
  | { readonly kind: "optional_incident"; readonly status: 403 | 404 }
  | {
      readonly kind: "dead_letter";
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
        | "unsafe_redirect"
        | "redirect_limit"
        | "invalid_content_type"
        | "empty_body"
        | "terminal_http_status";
    };

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export class BlsClient {
  public constructor(private readonly options: BlsClientOptions) {}

  public async retrieve(request: BlsRetrieveRequest): Promise<BlsHttpResult> {
    if (!isApprovedTarget(request.url, request.endpointRole)) {
      return { kind: "terminal_incident", status: null, reason: "unsafe_url" };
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
      if (!this.options.accessControl.isRequestAllowed())
        return { kind: "access_blocked", status: null };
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
            request.validators,
            request.scopeKey,
            request.endpointRole,
          ),
        });
      } catch (error: unknown) {
        lastClassification =
          error instanceof Error && error.name === "TimeoutError"
            ? "timeout"
            : "transport";
        if (!hasAttemptsRemaining(attempts, this.options.maximumAttempts))
          break;
        await this.retryWait(attempts - 1);
        continue;
      }
      if (response.status === 200) {
        const contentType = readHeader(response.headers, "content-type");
        if (
          !validContentType(contentType, request.scopeKey, request.endpointRole)
        ) {
          return {
            kind: "terminal_incident",
            status: 200,
            reason: "invalid_content_type",
          };
        }
        if (response.body.byteLength === 0)
          return {
            kind: "terminal_incident",
            status: 200,
            reason: "empty_body",
          };
        return {
          kind: "success",
          status: 200,
          body: response.body,
          etag: readHeader(response.headers, "etag"),
          lastModified: readHeader(response.headers, "last-modified"),
          receivedAt: response.receivedAt,
          finalUrl: currentUrl,
        };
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
        const next = resolveRedirect(
          readHeader(response.headers, "location"),
          currentUrl,
        );
        if (next === null || !isApprovedTarget(next, request.endpointRole))
          return {
            kind: "terminal_incident",
            status: response.status,
            reason: "unsafe_redirect",
          };
        redirects += 1;
        if (redirects > this.options.maximumRedirects)
          return {
            kind: "terminal_incident",
            status: response.status,
            reason: "redirect_limit",
          };
        currentUrl = next;
        continue;
      }
      const decision = classifyBlsHttpStatus(
        response.status,
        request.endpointRole,
        request.independentEvidenceSufficient ?? false,
      );
      if (decision.action === "open_access_control") {
        this.options.accessControl.openCircuit(
          "bls_required_surface_http_403",
          response.receivedAt,
        );
        return { kind: "access_blocked", status: 403 };
      }
      if (decision.action === "optional_incident")
        return {
          kind: "optional_incident",
          status: response.status as 403 | 404,
        };
      if (decision.action === "source_incident")
        return { kind: "source_incident", status: 404 };
      if (decision.action === "reconciliation_incident")
        return {
          kind: "reconciliation_incident",
          status: 404,
          existingEvidenceRemainsEligible: true,
        };
      if (decision.action === "terminal")
        return {
          kind: "terminal_incident",
          status: response.status,
          reason: "terminal_http_status",
        };
      lastClassification = decision.classification;
      if (decision.classification === "rate_limit") {
        const now = this.options.clock.now();
        const pause =
          parseRetryAfter(
            readHeader(response.headers, "retry-after") ?? undefined,
            now,
          ) ?? new Date(Date.parse(now) + 60_000).toISOString();
        this.options.budget.pauseUntil(pause);
        if (this.options.rateLimitBehavior === "return_after_pause") {
          return { kind: "rate_limited", status: 429, retryAt: pause };
        }
      }
      if (!hasAttemptsRemaining(attempts, this.options.maximumAttempts)) break;
      await this.retryWait(attempts - 1);
    }
    return {
      kind: "dead_letter",
      attempts,
      lastClassification,
      futurePollingEligible: true,
    };
  }

  private retryWait(retryIndex: number): Promise<void> {
    return this.options.wait(
      computeFullJitterDelayMs({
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
  validators: BlsRequestValidators | null,
  scopeKey: BlsScopeKey,
  role: BlsEndpointRole,
): HttpHeaders {
  const headers: Record<string, string> = {
    "user-agent": userAgent,
    accept: acceptedMediaTypes(scopeKey, role),
  };
  if (validators?.etag !== null && validators?.etag !== undefined)
    headers["if-none-match"] = validators.etag;
  if (
    validators?.lastModified !== null &&
    validators?.lastModified !== undefined
  )
    headers["if-modified-since"] = validators.lastModified;
  return headers;
}

function isApprovedTarget(value: string, role: BlsEndpointRole): boolean {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "www.bls.gov" ||
      url.username !== "" ||
      url.password !== ""
    )
      return false;
    if (url.pathname.split("/").includes("..")) return false;
    if (
      role === "optional_representation" &&
      /\.(?:pdf|xlsx?|csv|zip)$/iu.test(url.pathname)
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

function validContentType(
  value: string | null,
  scopeKey: BlsScopeKey,
  role: BlsEndpointRole,
): boolean {
  if (value === null) return false;
  const mediaType = value.split(";", 1)[0]?.trim().toLowerCase();
  if (role !== "required_discovery")
    return mediaType === "text/html" || mediaType === "application/xhtml+xml";
  if (scopeKey.startsWith("rss:"))
    return (
      mediaType === "application/atom+xml" ||
      mediaType === "application/xml" ||
      mediaType === "text/xml"
    );
  if (scopeKey === "calendar:ics") return mediaType === "text/calendar";
  return mediaType === "text/html" || mediaType === "application/xhtml+xml";
}

function acceptedMediaTypes(
  scopeKey: BlsScopeKey,
  role: BlsEndpointRole,
): string {
  if (role !== "required_discovery")
    return "text/html, application/xhtml+xml;q=0.9";
  if (scopeKey.startsWith("rss:"))
    return "application/atom+xml, application/xml;q=0.9, text/xml;q=0.8";
  if (scopeKey === "calendar:ics") return "text/calendar";
  return "text/html, application/xhtml+xml;q=0.9";
}

function resolveRedirect(location: string | null, base: string): string | null {
  if (location === null) return null;
  try {
    return new URL(location, base).toString();
  } catch {
    return null;
  }
}

function readHeader(headers: HttpHeaders, name: string): string | null {
  const found = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  );
  return found?.[1] ?? null;
}
