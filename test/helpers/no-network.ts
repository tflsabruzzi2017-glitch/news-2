import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const OFFLINE_ERROR =
  "Network access is disabled in deterministic tests. Inject HttpTransport instead.";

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
