import type {
  HttpResponse,
  HttpTransport,
} from "../../../packages/contracts/src/index.js";

export type NodeFetchImplementation = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export interface NodeFetchHttpTransportDependencies {
  readonly fetchImplementation: NodeFetchImplementation;
  readonly timeoutSignal: (milliseconds: number) => AbortSignal;
  readonly now: () => string;
}

export function createNodeFetchHttpTransport(
  dependencies: Partial<NodeFetchHttpTransportDependencies> = {},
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
