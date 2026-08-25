import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimitRequest,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type {
  FedAccessControl,
  FedSharedRequestBudget,
} from "../src/client.js";

export class FakeFedTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  private readonly outcomes: (HttpResponse | Error)[];

  public constructor(outcomes: readonly (HttpResponse | Error)[]) {
    this.outcomes = [...outcomes];
  }

  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const outcome = this.outcomes.shift();
    if (outcome === undefined) throw new Error("No fake Fed transport outcome");
    return outcome instanceof Error
      ? Promise.reject(outcome)
      : Promise.resolve(outcome);
  }
}

export class FakeFedBudget implements FedSharedRequestBudget {
  public readonly acquisitions: RateLimitRequest[] = [];
  public readonly pauses: UtcTimestamp[] = [];

  public acquire(request: RateLimitRequest): Promise<void> {
    this.acquisitions.push(request);
    return Promise.resolve();
  }

  public pauseUntil(timestamp: UtcTimestamp): void {
    this.pauses.push(timestamp);
  }
}

export class FakeFedAccessControl implements FedAccessControl {
  public open = false;
  public readonly opened: {
    readonly reason: string;
    readonly at: UtcTimestamp;
  }[] = [];

  public isRequestAllowed(): boolean {
    return !this.open;
  }

  public openCircuit(reason: string, at: UtcTimestamp): void {
    this.open = true;
    this.opened.push({ reason, at });
  }
}

export class FakeFedClock implements Clock {
  private index = 0;

  public constructor(private readonly values: readonly UtcTimestamp[]) {}

  public now(): UtcTimestamp {
    const value = this.values[Math.min(this.index, this.values.length - 1)];
    this.index += 1;
    if (value === undefined) throw new Error("Fake Fed clock requires a value");
    return value;
  }
}

export function fedResponse(
  status: number,
  headers: Readonly<Record<string, string>> = {},
  body = "",
  receivedAt: UtcTimestamp = "2026-08-25T01:00:00.000Z",
): HttpResponse {
  return {
    status,
    headers,
    body: new TextEncoder().encode(body),
    receivedAt,
  };
}
