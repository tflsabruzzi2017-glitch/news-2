import { describe, expect, it } from "vitest";

import { BLS_APPROVED_SCOPES, parseBlsConnectorConfig } from "../src/config.js";
import { targetIntervalForBlsScope } from "../src/scheduler.js";

describe("BLS Stage B configuration and scheduling policy", () => {
  it("materializes exactly seven RSS and three schedule scopes with approved defaults", () => {
    const config = parseBlsConnectorConfig(valid());
    expect(config.scopes).toEqual(BLS_APPROVED_SCOPES);
    expect(config).toMatchObject({
      requestRatePerSecond: 1,
      burstCapacity: 1,
      requestTimeoutMs: 20_000,
      maximumAttempts: 4,
      backoffBaseMs: 1_000,
      backoffCapMs: 30_000,
      ordinaryRssIntervalSeconds: 300,
      releaseWindowRssIntervalSeconds: 60,
      calendarIntervalSeconds: 21_600,
      releaseWindowBeforeMinutes: 10,
      releaseWindowAfterMinutes: 20,
      bootstrapLookbackDays: 7,
      schedulingSemantics: "target_not_guaranteed",
    });
  });

  it("validates identifying User-Agent and exact endpoints", () => {
    expect(() =>
      parseBlsConnectorConfig({ ...valid(), userAgent: "app" }),
    ).toThrow(/User-Agent/u);
    const scopes = BLS_APPROVED_SCOPES.map((scope) =>
      scope.scopeKey === "rss:cpi"
        ? { ...scope, endpoint: "https://example.com/cpi" }
        : scope,
    );
    expect(() => parseBlsConnectorConfig({ ...valid(), scopes })).toThrow(
      /scope/u,
    );
    const disabled = BLS_APPROVED_SCOPES.map((scope) =>
      scope.scopeKey === "calendar:prod2"
        ? { ...scope, enabled: false }
        : scope,
    );
    expect(
      parseBlsConnectorConfig({ ...valid(), scopes: disabled }).scopes.find(
        ({ scopeKey }) => scopeKey === "calendar:prod2",
      )?.enabled,
    ).toBe(false);
  });

  it("uses 60 seconds only inside the explicit release window and never guarantees cadence", () => {
    expect(
      targetIntervalForBlsScope({
        scopeKey: "rss:cpi",
        now: "2026-09-21T12:25:00.000Z",
        scheduledFor: "2026-09-21T12:30:00.000Z",
      }),
    ).toBe(60);
    expect(
      targetIntervalForBlsScope({
        scopeKey: "rss:cpi",
        now: "2026-09-21T12:51:00.000Z",
        scheduledFor: "2026-09-21T12:30:00.000Z",
      }),
    ).toBe(300);
    expect(
      targetIntervalForBlsScope({
        scopeKey: "calendar:release",
        now: "2026-09-21T12:25:00.000Z",
        scheduledFor: null,
      }),
    ).toBe(21_600);
  });
});

function valid() {
  return {
    sourceId: "bls",
    deliveryEndpointId: "bls_official",
    governanceStatus: "approved",
    sourceGovernanceReference: "NEWS_SOURCES.md#bls",
    rightsPolicySnapshotId: "bls-public-domain-v1",
    connectorVersion: "bls-stage-b-v1",
    userAgent: "US Market News ops@example.com",
    sqlitePath: "/tmp/bls.sqlite",
    requestRatePerSecond: 1,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    ordinaryRssIntervalSeconds: 300,
    releaseWindowRssIntervalSeconds: 60,
    calendarIntervalSeconds: 21_600,
    releaseWindowBeforeMinutes: 10,
    releaseWindowAfterMinutes: 20,
    bootstrapLookbackDays: 7,
    scopes: BLS_APPROVED_SCOPES,
  };
}
