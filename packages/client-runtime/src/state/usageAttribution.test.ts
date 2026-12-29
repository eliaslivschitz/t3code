import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageAttribution } from "@t3tools/contracts/usageAttribution";
import { describe, expect, it } from "vite-plus/test";

import { buildQuotaBreakdown, usageAttributionInput } from "./usageAttribution.ts";

const environmentId = EnvironmentId.make("vps");
const instanceId = ProviderInstanceId.make("claudeAgent");
const now = Date.parse("2026-09-12T12:00:00Z");
const week = {
  id: "seven_day",
  kind: "weekly" as const,
  usedPercent: 50,
  resetsAt: "2026-09-16T00:00:00Z",
  windowDurationMins: 7 * 24 * 60,
};
const query = usageAttributionInput("claude", [week], now);
const bucketOf = (at: string) =>
  Math.floor((Date.parse(at) - Date.parse(query.sinceTime)) / (query.bucketMinutes * 60_000));
const slice = (session: number, at: string, costUsd: number) => ({
  session,
  bucket: bucketOf(at),
  model: "claude-opus",
  costUsd,
  totalTokens: 100,
});
const thread = (id: string, title: string, extra: object = {}) => ({
  threadId: ThreadId.make(id),
  projectId: ProjectId.make("app"),
  title,
  ...extra,
});
const sample = (at: string, usedPercent: number) => ({
  at,
  instanceId,
  windowId: "seven_day",
  usedPercent,
});

const attribution: UsageAttribution = {
  sessions: [
    { sessionId: "a", threadId: ThreadId.make("build"), instanceId },
    { sessionId: "b", threadId: ThreadId.make("helper"), instanceId },
    { sessionId: "c", threadId: ThreadId.make("docs"), instanceId },
  ],
  threads: [
    thread("build", "Build"),
    thread("helper", "Helper", { rootThreadId: ThreadId.make("build"), subagent: true }),
    thread("docs", "Docs"),
  ],
  projects: [{ projectId: ProjectId.make("app"), title: "App" }],
  slices: [
    // Spent before the refill, so it came out of the allowance that was refilled.
    slice(2, "2026-09-10T06:00:00Z", 100),
    slice(0, "2026-09-11T06:00:00Z", 1),
    slice(1, "2026-09-11T07:00:00Z", 1),
    slice(2, "2026-09-11T08:00:00Z", 2),
  ],
  samples: [
    sample("2026-09-10T08:00:00Z", 90),
    sample("2026-09-11T00:00:00Z", 0),
    sample("2026-09-11T12:00:00Z", 40),
  ],
};

const build = (rangeMs: number | null) =>
  buildQuotaBreakdown({
    query,
    sources: [{ environmentId, environmentLabel: "VPS", attribution }],
    window: week,
    instances: null,
    now,
    rangeMs,
    pointCount: 4,
  });

describe("buildQuotaBreakdown", () => {
  it("shares each rise by price since the last refill, subagents under their thread", () => {
    const result = build(null);
    expect(result.projects[0]?.threads).toMatchObject([
      { title: "Build", percent: 20, subagents: 1 },
      { title: "Docs", percent: 20, subagents: 0 },
    ]);
    // The last ten points have no usage behind them here.
    expect(result.elsewherePercent).toBe(10);
    expect(result.points.at(-1)?.used).toBe(50);
  });

  it("counts only what was added inside the range", () => {
    expect(build(3_600_000)).toMatchObject({ percent: 10, elsewherePercent: 10 });
  });

  it("keeps a session's part for each thread, once when two environments read it", () => {
    // Both read one transcript directory; only the first knows the threads that ran the session.
    const at = "2026-09-11T06:00:00Z";
    const moved: UsageAttribution = {
      ...attribution,
      sessions: [
        { sessionId: "a", threadId: ThreadId.make("build"), instanceId },
        { sessionId: "a", threadId: ThreadId.make("docs"), instanceId },
      ],
      slices: [
        { ...slice(0, at, 3), estimatedCostUsd: 3 },
        { ...slice(1, at, 1), unpricedTokens: 5 },
      ],
    };
    const result = buildQuotaBreakdown({
      query,
      sources: [
        {
          environmentId: EnvironmentId.make("pc"),
          environmentLabel: "PC",
          attribution: {
            ...attribution,
            sessions: [{ sessionId: "a" }],
            slices: [slice(0, at, 4)],
            samples: [],
          },
        },
        { environmentId, environmentLabel: "VPS", attribution: moved },
      ],
      window: week,
      instances: null,
      now,
      rangeMs: null,
      pointCount: 4,
    });
    expect(result.projects).toMatchObject([
      {
        costUsd: 4,
        estimated: true,
        partial: true,
        threads: [
          { title: "Build", costUsd: 3, estimated: true, partial: false },
          { title: "Docs", costUsd: 1, estimated: false, partial: true },
        ],
      },
    ]);
  });
});
