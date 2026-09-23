import { describe, expect, it, vi } from "vitest";

import {
  createBlsTransportFromEnvironment,
  isBlsLiveEnabled,
} from "../../apps/worker/src/bls-live-transport.js";
import { createNodeFetchHttpTransport } from "../../apps/worker/src/node-fetch-http-transport.js";
import type {
  HttpRequest,
  HttpTransport,
} from "../../packages/contracts/src/index.js";

const request: HttpRequest = {
  method: "GET",
  url: "https://www.bls.gov/feed/cpi.rss",
  headers: {
    Accept: "application/atom+xml",
    "If-None-Match": '"cpi-v1"',
    "User-Agent": "US Market News <redacted monitored contact>",
  },
  timeoutMs: 20_000,
};

describe("BLS live transport activation", () => {
  it("is fail-closed unless exact lowercase true is supplied", () => {
    expect(isBlsLiveEnabled({ BLS_LIVE_ENABLED: "true" })).toBe(true);
    for (const value of [undefined, "", "false", "0", "1", "yes", "TRUE"]) {
      const environment =
        value === undefined ? {} : { BLS_LIVE_ENABLED: value };
      expect(isBlsLiveEnabled(environment)).toBe(false);
    }
  });

  it("selects a live-capable transport only for exact opt-in", async () => {
    const live: HttpTransport = {
      send: vi.fn().mockRejectedValue(new Error("not called")),
    };
    const createLiveTransport = vi.fn(() => live);

    expect(
      createBlsTransportFromEnvironment(
        { BLS_LIVE_ENABLED: "true" },
        { createLiveTransport },
      ),
    ).toBe(live);
    for (const value of [undefined, "", "false", "0", "1", "yes", "TRUE"]) {
      const environment =
        value === undefined ? {} : { BLS_LIVE_ENABLED: value };
      const transport = createBlsTransportFromEnvironment(environment, {
        createLiveTransport,
      });
      await expect(transport.send(request)).rejects.toThrow(
        /exact explicit opt-in BLS_LIVE_ENABLED=true/u,
      );
    }
    expect(createLiveTransport).toHaveBeenCalledOnce();
  });

  it("does not perform network activity merely by importing live modules", async () => {
    vi.resetModules();
    const fetchImplementation = vi.fn();
    vi.stubGlobal("fetch", fetchImplementation);
    await import("../../apps/worker/src/bls-live-transport.js");
    await import("../../apps/worker/src/node-fetch-http-transport.js");
    expect(fetchImplementation).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("neutral Node fetch HTTP transport", () => {
  it("uses manual redirects and preserves the response contract without policy", async () => {
    const response = new Response("limited", {
      status: 429,
      headers: {
        "Content-Type": "text/plain",
        ETag: '"cpi-v2"',
        "Last-Modified": "Mon, 21 Sep 2026 12:00:00 GMT",
        Location: "/feed/cpi.rss",
        "Retry-After": "20",
      },
    });
    const fetchImplementation = vi.fn(() => Promise.resolve(response));
    const controller = new AbortController();
    const timeoutSignal = vi.fn(() => controller.signal);
    const transport = createNodeFetchHttpTransport({
      fetchImplementation,
      timeoutSignal,
      now: () => "2026-09-21T12:00:01.000Z",
    });

    await expect(transport.send(request)).resolves.toEqual({
      status: 429,
      headers: {
        "content-type": "text/plain",
        etag: '"cpi-v2"',
        "last-modified": "Mon, 21 Sep 2026 12:00:00 GMT",
        location: "/feed/cpi.rss",
        "retry-after": "20",
      },
      body: new TextEncoder().encode("limited"),
      receivedAt: "2026-09-21T12:00:01.000Z",
    });
    expect(fetchImplementation).toHaveBeenCalledWith(request.url, {
      method: "GET",
      headers: request.headers,
      signal: controller.signal,
      redirect: "manual",
    });
    expect(timeoutSignal).toHaveBeenCalledWith(20_000);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });
});
