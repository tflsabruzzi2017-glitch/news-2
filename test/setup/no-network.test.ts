import { describe, expect, it } from "vitest";
import net from "node:net";

describe("offline test harness", () => {
  it("installs the named fetch guard before tests run", () => {
    expect(globalThis.fetch.name).toBe("offlineFetch");
  });

  it("rejects fetch without opening a connection", async () => {
    await expect(fetch("https://www.sec.gov/")).rejects.toThrow(
      "Network access is disabled in deterministic tests",
    );
  });

  it("blocks raw sockets synchronously", () => {
    expect(() => net.connect({ host: "127.0.0.1", port: 9 })).toThrow(
      "Network access is disabled in deterministic tests",
    );
  });
});
