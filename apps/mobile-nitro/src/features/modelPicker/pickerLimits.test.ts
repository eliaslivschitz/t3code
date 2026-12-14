import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { collectLimitPools, type LimitAccount } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import { compactLimitLines, pickerLimitPools } from "./pickerLimits.ts";

const now = Date.parse("2026-12-14T12:00:00.000Z");

const account = (key: string, windows: ReadonlyArray<ServerProviderUsageWindow>): LimitAccount =>
  ({
    key,
    driver: "claudeAgent",
    displayName: null,
    email: `${key}@example.com`,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: { checkedAt: "2026-12-14T11:59:00.000Z", windows },
  }) as unknown as LimitAccount;

const weekly = (usedPercent: number, resetsAt: string): ServerProviderUsageWindow =>
  ({ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent, resetsAt }) as never;
const fable = (usedPercent: number, resetsAt: string): ServerProviderUsageWindow =>
  ({
    id: "seven_day_fable",
    kind: "weekly",
    label: "Weekly · Fable",
    usedPercent,
    resetsAt,
  }) as never;

describe("pickerLimitPools", () => {
  it("keeps one line per window and counts down to the pool's next reset", () => {
    const pools = collectLimitPools(
      [
        account("a", [
          weekly(74, "2026-12-16T02:00:00.000Z"),
          fable(20, "2026-12-17T00:00:00.000Z"),
        ]),
        // A reset already passed is not the next one.
        account("b", [weekly(50, "2026-12-14T11:00:00.000Z")]),
      ],
      now,
    );
    const claude = pickerLimitPools(pools, now).get("claudeAgent");
    expect(claude?.lines.map((line) => line.label)).toEqual(["Weekly", "Weekly · Fable"]);
    expect(claude?.lines[0]?.resetWindow?.resetsAt).toBe("2026-12-16T02:00:00.000Z");
  });
});

describe("compactLimitLines", () => {
  it("keeps the primary window and the most constrained others, in window order", () => {
    const line = (id: string, remainingPercent: number) => ({
      id,
      label: id,
      remainingPercent,
      paceRemainingPercent: null,
      resetWindow: null,
    });
    const lines = [line("session", 90), line("a", 70), line("b", 5), line("c", 40)];
    expect(compactLimitLines(lines, 3).map(({ id }) => id)).toEqual(["session", "b", "c"]);
  });
});
