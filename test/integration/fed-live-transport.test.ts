import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createFederalReserveTransportFromEnvironment } from "../../apps/worker/src/federal-reserve-composition.js";
import {
  createFederalReserveLiveTransport,
  isFederalReserveLiveEnabled,
} from "../../apps/worker/src/federal-reserve-live-transport.js";
import type {
  HttpRequest,
  HttpTransport,
} from "../../packages/contracts/src/ingestion-ports.js";

const request: HttpRequest = {
  method: "GET",
  url: "https://www.federalreserve.gov/feeds/press_monetary.xml",
  headers: {
    Accept: "application/rss+xml",
    "If-None-Match": '"fed-etag"',
    "If-Modified-Since": "Tue, 25 Aug 2026 00:00:00 GMT",
    "User-Agent": "US Market News <redacted@example.com>",
  },
  timeoutMs: 20_000,
};

describe("Federal Reserve live transport activation", () => {
  it("selects live transport only for exact lowercase true", async () => {
    const liveTransport: HttpTransport = {
      send: vi.fn().mockRejectedValue(new Error("not called")),
    };
    const createLiveTransport = vi.fn(() => liveTransport);

    await expect(
      createFederalReserveTransportFromEnvironment(
        { FEDERAL_RESERVE_LIVE_ENABLED: "true" },
        { createLiveTransport },
      ),
    ).resolves.toBe(liveTransport);
    expect(createLiveTransport).toHaveBeenCalledOnce();

    for (const value of [undefined, "", "false", "0", "1", "yes", "TRUE"]) {
      const environment =
        value === undefined ? {} : { FEDERAL_RESERVE_LIVE_ENABLED: value };
      const rejected = await createFederalReserveTransportFromEnvironment(
        environment,
        { createLiveTransport },
      );
      await expect(rejected.send(request)).rejects.toThrow(
        /requires exact explicit opt-in/u,
      );
    }
    expect(createLiveTransport).toHaveBeenCalledOnce();
  });

  it("keeps fixture transport unchanged when live is not exactly enabled", async () => {
    const directory = await mkdtemp(join(tmpdir(), "fed-live-selector-"));
    const fixturePath = join(directory, "responses.json");
    await writeFile(
      fixturePath,
      JSON.stringify({
        responses: {
          [request.url]: {
            status: 200,
            headers: {
              "content-type": "application/rss+xml",
              etag: '"fixture"',
            },
            body: "<rss/>",
          },
        },
      }),
    );
    const createLiveTransport = vi.fn();

    for (const value of [undefined, "", "false", "TRUE"]) {
      const transport = await createFederalReserveTransportFromEnvironment(
        {
          FEDERAL_RESERVE_OFFLINE_FIXTURE: fixturePath,
          ...(value === undefined
            ? {}
            : { FEDERAL_RESERVE_LIVE_ENABLED: value }),
        },
        { createLiveTransport },
      );
      await expect(transport.send(request)).resolves.toMatchObject({
        status: 200,
        headers: { etag: '"fixture"' },
      });
    }
    expect(createLiveTransport).not.toHaveBeenCalled();
  });

  it("rejects ambiguous simultaneous fixture and exact live activation", async () => {
    await expect(
      createFederalReserveTransportFromEnvironment({
        FEDERAL_RESERVE_LIVE_ENABLED: "true",
        FEDERAL_RESERVE_OFFLINE_FIXTURE: "/tmp/must-not-be-read.json",
      }),
    ).rejects.toThrow(/cannot be enabled together/u);
  });

  it("defines exact activation without case or truthy normalization", () => {
    expect(
      isFederalReserveLiveEnabled({ FEDERAL_RESERVE_LIVE_ENABLED: "true" }),
    ).toBe(true);
    for (const value of [undefined, "", "false", "0", "1", "yes", "TRUE"]) {
      expect(
        isFederalReserveLiveEnabled(
          value === undefined ? {} : { FEDERAL_RESERVE_LIVE_ENABLED: value },
        ),
      ).toBe(false);
    }
  });
});

describe("Federal Reserve Node fetch transport", () => {
  it("performs no network activity merely by importing the module", async () => {
    vi.resetModules();
    const fetchImplementation = vi.fn();
    vi.stubGlobal("fetch", fetchImplementation);
    await import("../../apps/worker/src/federal-reserve-live-transport.js");
    expect(fetchImplementation).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("maps method, request headers, response headers, body, and receipt time", async () => {
    const response = new Response("<rss/>", {
      status: 302,
      headers: {
        "Content-Type": "application/rss+xml",
        ETag: '"new-etag"',
        "Last-Modified": "Tue, 25 Aug 2026 01:00:00 GMT",
        Location: "/feeds/press_monetary.xml",
        "Retry-After": "2",
        "X-Official-Evidence": "retained",
      },
    });
    const fetchImplementation = vi.fn(() => Promise.resolve(response));
    const timeoutController = new AbortController();
    const timeoutSignal = vi.fn(() => timeoutController.signal);
    const transport = createFederalReserveLiveTransport({
      fetchImplementation,
      timeoutSignal,
      now: () => "2026-08-25T01:02:03.000Z",
    });

    await expect(transport.send(request)).resolves.toEqual({
      status: 302,
      headers: {
        "content-type": "application/rss+xml",
        etag: '"new-etag"',
        "last-modified": "Tue, 25 Aug 2026 01:00:00 GMT",
        location: "/feeds/press_monetary.xml",
        "retry-after": "2",
        "x-official-evidence": "retained",
      },
      body: new TextEncoder().encode("<rss/>"),
      receivedAt: "2026-08-25T01:02:03.000Z",
    });
    expect(timeoutSignal).toHaveBeenCalledWith(20_000);
    expect(fetchImplementation).toHaveBeenCalledWith(request.url, {
      method: "GET",
      headers: request.headers,
      signal: timeoutController.signal,
      redirect: "manual",
    });
  });

  it("propagates deterministic abort/timeout rejection", async () => {
    const timeoutController = new AbortController();
    const timeout = new DOMException("request timed out", "TimeoutError");
    const fetchImplementation = vi.fn(
      (_url: string, init: RequestInit): Promise<Response> =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(timeout));
        }),
    );
    const transport = createFederalReserveLiveTransport({
      fetchImplementation,
      timeoutSignal: () => timeoutController.signal,
      now: () => "2026-08-25T01:02:03.000Z",
    });
    const pending = transport.send(request);
    timeoutController.abort(timeout);
    await expect(pending).rejects.toBe(timeout);
  });

  it("returns statuses unchanged and contains no retry or rate-limit policy", async () => {
    const fetchImplementation = vi.fn(() =>
      Promise.resolve(
        new Response("limited", {
          status: 429,
          headers: { "Retry-After": "5", "Content-Type": "text/plain" },
        }),
      ),
    );
    const transport = createFederalReserveLiveTransport({
      fetchImplementation,
      timeoutSignal: () => new AbortController().signal,
      now: () => "2026-08-25T01:02:03.000Z",
    });

    await expect(transport.send(request)).resolves.toMatchObject({
      status: 429,
      headers: { "retry-after": "5" },
    });
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });
});
