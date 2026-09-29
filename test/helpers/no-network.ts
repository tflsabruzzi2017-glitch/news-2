import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const OFFLINE_ERROR =
  "Network access is disabled in deterministic tests. Inject HttpTransport instead.";

for (const liveFlag of [
  "SEC_EDGAR_LIVE_ENABLED",
  "FEDERAL_RESERVE_LIVE_ENABLED",
  "BLS_LIVE_ENABLED",
  "BEA_LIVE_ENABLED",
]) {
  if (process.env[liveFlag] === "true") {
    throw new Error(`${liveFlag} must be disabled in deterministic tests.`);
  }
}

function rejectNetwork(): never {
  throw new Error(OFFLINE_ERROR);
}

async function offlineFetch(): Promise<never> {
  return Promise.reject(new Error(OFFLINE_ERROR));
}

globalThis.fetch = offlineFetch;

http.request = rejectNetwork;
http.get = rejectNetwork;
https.request = rejectNetwork;
https.get = rejectNetwork;
net.connect = rejectNetwork;
net.createConnection = rejectNetwork;
tls.connect = rejectNetwork;
