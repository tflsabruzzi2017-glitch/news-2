import type { HttpTransport } from "../../../packages/contracts/src/index.js";

import { createNodeFetchHttpTransport } from "./node-fetch-http-transport.js";

interface BlsTransportEnvironmentDependencies {
  readonly createLiveTransport: () => HttpTransport;
}

export function isBlsLiveEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return environment.BLS_LIVE_ENABLED === "true";
}

export function createBlsLiveTransport(): HttpTransport {
  return createNodeFetchHttpTransport();
}

export function createBlsTransportFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: Partial<BlsTransportEnvironmentDependencies> = {},
): HttpTransport {
  if (isBlsLiveEnabled(environment)) {
    return (dependencies.createLiveTransport ?? createBlsLiveTransport)();
  }
  return {
    send: () =>
      Promise.reject(
        new Error(
          "Live BLS transport requires exact explicit opt-in BLS_LIVE_ENABLED=true",
        ),
      ),
  };
}
