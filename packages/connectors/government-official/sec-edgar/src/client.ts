import type {
  Clock,
  HttpHeaders,
  HttpResponse,
  HttpTransport,
  RateLimiter,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import {
  classifyRetryableStatus,
  computeFullJitterDelayMs,
  parseRetryAfter,
} from "./retry.js";
import type { SecOperationalEventSink } from "./observability.js";

export interface SecSharedRequestBudget extends RateLimiter {
  pauseUntil(timestamp: UtcTimestamp): void;
}

export interface SecAccessControl {
  isRequestAllowed(): boolean;
  openCircuit(reason: string, at: UtcTimestamp): void;
}

export interface SecRequestValidators {
  readonly etag: string | null;
  readonly lastModified: string | null;
}

export interface SecEdgarClientOptions {
  readonly sourceId: string;
  readonly userAgent: string;
  readonly requestTimeoutMs: number;
  readonly maximumAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
  readonly maximumRedirects: number;
  readonly transport: HttpTransport;
  readonly budget: SecSharedRequestBudget;
  readonly accessControl: SecAccessControl;
  readonly clock: Clock;
  readonly random: () => number;
  readonly wait: (milliseconds: number) => Promise<void>;
  readonly events?: SecOperationalEventSink;
}

export type SecHttpResult =
  | {
      readonly kind: "success";
      readonly status: 200;
      readonly body: Uint8Array;
      readonly etag: string | null;
      readonly lastModified: string | null;
      readonly receivedAt: UtcTimestamp;
    }
  | {
      readonly kind: "not_modified";
      readonly status: 304;
      readonly etag: string | null;
      readonly lastModified: string | null;
    }
  | {
      readonly kind: "cik_incident";
      readonly status: 404;
      readonly cik: string;
      readonly quarantine: false;
    }
  | { readonly kind: "circuit_open"; readonly status: 403 | null }
  | {
      readonly kind: "dead_letter";
      readonly cik: string;
      readonly attempts: number;
      readonly lastClassification: "transient" | "rate_limit";
      readonly futurePollingEligible: true;
    }
  | {
      readonly kind: "terminal_incident";
      readonly status: number | null;
      readonly reason: string;
    }
  | {
      readonly kind: "snapshot_quarantine";
      readonly status: 200;
      readonly reason: "invalid_content_type" | "invalid_json";
    };

const APPROVED_SEC_HOSTS = new Set(["data.sec.gov", "www.sec.gov"]);

export class SecEdgarClient {
  private readonly options: SecEdgarClientOptions;

  public constructor(options: SecEdgarClientOptions) {
    this.options = options;
  }

  public async getSubmissions(input: {
    readonly cik: string;
    readonly validators: SecRequestValidators | null;
  }): Promise<SecHttpResult> {
    const url = `https://data.sec.gov/submissions/CIK${input.cik}.json`;
    let currentUrl = url;
    let attempt = 0;
    let redirectCount = 0;
    let lastClassification: "transient" | "rate_limit" = "transient";

    while (attempt < this.options.maximumAttempts) {
      if (!this.options.accessControl.isRequestAllowed()) {
        return { kind: "circuit_open", status: null };
      }
      const requestedAt = this.options.clock.now();
      await this.options.budget.acquire({
        sourceId: this.options.sourceId,
        requestedAt,
      });
      attempt += 1;
      let response: HttpResponse;
      try {
        response = await this.options.transport.send({
          method: "GET",
          url: currentUrl,
          timeoutMs: this.options.requestTimeoutMs,
          headers: requestHeaders(this.options.userAgent, input.validators),
        });
      } catch {
        this.options.events?.emit({
          name: "sec_request_outcome",
          at: this.options.clock.now(),
          endpoint: currentUrl,
          status: null,
          attempts: attempt,
        });
        if (attempt >= this.options.maximumAttempts) break;
        await this.waitForRetry(attempt - 1);
        continue;
      }

      if (response.status === 200) {
        this.emitRequest(response, currentUrl, attempt);
        const contentType = readHeader(response.headers, "content-type");
        if (!isJsonContentType(contentType)) {
          return {
            kind: "snapshot_quarantine",
            status: 200,
            reason: "invalid_content_type",
          };
        }
        try {
          JSON.parse(new TextDecoder().decode(response.body));
        } catch {
          return {
            kind: "snapshot_quarantine",
            status: 200,
            reason: "invalid_json",
          };
        }
        return {
          kind: "success",
          status: 200,
          body: response.body,
          etag: readHeader(response.headers, "etag") ?? null,
          lastModified: readHeader(response.headers, "last-modified") ?? null,
          receivedAt: response.receivedAt,
        };
      }
      if (response.status === 304) {
        this.emitRequest(response, currentUrl, attempt);
        return {
          kind: "not_modified",
          status: 304,
          etag:
            readHeader(response.headers, "etag") ??
            input.validators?.etag ??
            null,
          lastModified:
            readHeader(response.headers, "last-modified") ??
            input.validators?.lastModified ??
            null,
        };
      }
      if (response.status === 403) {
        this.emitRequest(response, currentUrl, attempt);
        this.options.accessControl.openCircuit(
          "sec_http_403_access_policy",
          response.receivedAt,
        );
        return { kind: "circuit_open", status: 403 };
      }
      if (response.status === 404) {
        this.emitRequest(response, currentUrl, attempt);
        return {
          kind: "cik_incident",
          status: 404,
          cik: input.cik,
          quarantine: false,
        };
      }
      if (isRedirect(response.status)) {
        const location = readHeader(response.headers, "location");
        if (location === undefined || !isApprovedSecUrl(location)) {
          return {
            kind: "terminal_incident",
            status: response.status,
            reason: "unsafe_redirect",
          };
        }
        redirectCount += 1;
        if (redirectCount > this.options.maximumRedirects) {
          return {
            kind: "terminal_incident",
            status: response.status,
            reason: "redirect_limit",
          };
        }
        currentUrl = location;
        continue;
      }
      if (response.status === 429 || response.status === 503) {
        lastClassification =
          response.status === 429 ? "rate_limit" : "transient";
        const retryAfter = parseRetryAfter(
          readHeader(response.headers, "retry-after"),
          response.receivedAt,
        );
        if (retryAfter !== null) this.options.budget.pauseUntil(retryAfter);
      }
      if (classifyRetryableStatus(response.status)) {
        if (attempt >= this.options.maximumAttempts) break;
        await this.waitForRetry(attempt - 1);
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
      cik: input.cik,
      attempts: attempt,
      lastClassification,
      futurePollingEligible: true,
    };
  }

  private async waitForRetry(retryIndex: number): Promise<void> {
    await this.options.wait(
      computeFullJitterDelayMs({
        retryIndex,
        baseMs: this.options.backoffBaseMs,
        capMs: this.options.backoffCapMs,
        random: this.options.random,
      }),
    );
  }

  private emitRequest(
    response: HttpResponse,
    endpoint: string,
    attempts: number,
  ): void {
    this.options.events?.emit({
      name: "sec_request_outcome",
      at: response.receivedAt,
      endpoint,
      status: response.status,
      attempts,
    });
  }
}

function requestHeaders(
  userAgent: string,
  validators: SecRequestValidators | null,
): HttpHeaders {
  const headers: Record<string, string> = {
    "User-Agent": userAgent,
    Accept: "application/json",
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

function readHeader(headers: HttpHeaders, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function isJsonContentType(value: string | undefined): boolean {
  return (
    value !== undefined &&
    /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/iu.test(value)
  );
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 307 || status === 308;
}

function isApprovedSecUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && APPROVED_SEC_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}
