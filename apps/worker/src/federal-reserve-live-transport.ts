import type {
  HttpResponse,
  HttpTransport,
} from "../../../packages/contracts/src/index.js";

export type FederalReserveFetchImplementation = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export interface FederalReserveLiveTransportDependencies {
  readonly fetchImplementation: FederalReserveFetchImplementation;
  readonly timeoutSignal: (milliseconds: number) => AbortSignal;
  readonly now: () => string;
}

export function isFederalReserveLiveEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return environment.FEDERAL_RESERVE_LIVE_ENABLED === "true";
}

export function createFederalReserveLiveTransport(
  dependencies: Partial<FederalReserveLiveTransportDependencies> = {},
): HttpTransport {
  const fetchImplementation =
    dependencies.fetchImplementation ?? globalThis.fetch;
  const timeoutSignal =
    dependencies.timeoutSignal ??
    ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  const now = dependencies.now ?? (() => new Date().toISOString());

  return {
    send: async (request): Promise<HttpResponse> => {
      const response = await fetchImplementation(request.url, {
        method: request.method,
        headers: request.headers,
        signal: timeoutSignal(request.timeoutMs),
        redirect: "manual",
      });
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: new Uint8Array(await response.arrayBuffer()),
        receivedAt: now(),
      };
    },
  };
}
