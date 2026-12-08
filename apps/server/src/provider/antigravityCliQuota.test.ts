import { describe, expect, it } from "vite-plus/test";

import {
  antigravityQuotaFromUsageJson,
  externalAgyCandidates,
  pathIsInside,
  selectExternalAgy,
} from "./antigravityCliQuota.ts";

const checkedAt = "2026-12-06T15:00:00.000Z";

describe("antigravity CLI quota", () => {
  it("maps percentage windows and drops the epoch reset", () => {
    const limits = antigravityQuotaFromUsageJson(
      {
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-weekly",
                    name: "Weekly Limit Remaining",
                    window: "weekly",
                    remaining_fraction: 0.97,
                    reset_time: "2026-12-13T09:39:33Z",
                  },
                  {
                    id: "gemini-5h",
                    name: "Five Hour Limit Remaining",
                    window: "5h",
                    remaining_fraction: 0.9,
                    reset_time: "2026-12-06T14:39:33Z",
                  },
                ],
              },
              {
                name: "Claude and GPT models",
                buckets: [
                  {
                    id: "3p-weekly",
                    name: "Weekly Limit Remaining",
                    window: "weekly",
                    remaining_fraction: 1,
                    reset_time: "1970-01-01T00:00:00Z",
                  },
                ],
              },
            ],
          },
        },
      },
      checkedAt,
    );
    expect(limits?.windows).toEqual([
      {
        id: "gemini-5h",
        kind: "session",
        label: "Gemini · 5h",
        usedPercent: 10,
        windowDurationMins: 300,
        resetsAt: "2026-12-06T14:39:33.000Z",
      },
      {
        id: "3p-weekly",
        kind: "weekly",
        label: "Claude/GPT · Weekly",
        usedPercent: 0,
        windowDurationMins: 10080,
      },
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Gemini · Weekly",
        usedPercent: 3,
        windowDurationMins: 10080,
        resetsAt: "2026-12-13T09:39:33.000Z",
      },
    ]);
  });

  it("ignores a report that is not the usage command", () => {
    expect(antigravityQuotaFromUsageJson({ status: "SUCCESS" }, checkedAt)).toBeNull();
  });

  it("skips the managed runtime even when it is the first agy on PATH", () => {
    const managed =
      "C:\\Users\\elias\\.t3\\tools\\antigravity-acp\\win32-x64\\versions\\abc\\agy.exe";
    expect(pathIsInside(managed, "C:\\Users\\elias\\.t3\\tools\\antigravity-acp", true)).toBe(true);
    expect(
      selectExternalAgy(
        [
          { path: managed, realPath: managed },
          {
            path: "C:\\Users\\elias\\AppData\\Local\\agy\\bin\\agy.exe",
            realPath: "C:\\Users\\elias\\AppData\\Local\\agy\\bin\\agy.exe",
          },
        ],
        "C:\\Users\\elias\\.t3\\tools\\antigravity-acp",
        true,
      ),
    ).toBe("C:\\Users\\elias\\AppData\\Local\\agy\\bin\\agy.exe");
  });

  it("looks beside the user install after PATH", () => {
    expect(
      externalAgyCandidates({
        platform: "win32",
        pathValue: "C:\\Windows;C:\\agy-bin",
        localAppData: "C:\\Users\\elias\\AppData\\Local",
        home: "C:\\Users\\elias",
      }),
    ).toEqual([
      "C:\\Windows\\agy.exe",
      "C:\\agy-bin\\agy.exe",
      "C:\\Users\\elias\\AppData\\Local\\agy\\bin\\agy.exe",
    ]);
  });
});
