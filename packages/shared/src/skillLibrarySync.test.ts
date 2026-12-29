import type { SkillLibraryEntry } from "@t3tools/contracts/agentTools";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  isNewerSkillEntry,
  isValidPersonalSkillName,
  isValidSkillRelativePath,
  planSkillLibrarySync,
} from "./skillLibrarySync.ts";

const env = (id: string) => EnvironmentId.make(id);

const entry = (overrides: Partial<SkillLibraryEntry> & { name: string }): SkillLibraryEntry => ({
  state: "active",
  updatedAt: "2026-12-29T10:00:00.000Z",
  digest: "aaa",
  totalBytes: 120,
  fileCount: 1,
  syncable: true,
  ...overrides,
});

describe("skillLibrarySync", () => {
  it("validates personal skill names and relative paths", () => {
    expect(isValidPersonalSkillName("better-motion")).toBe(true);
    expect(isValidPersonalSkillName(".hidden")).toBe(false);
    expect(isValidPersonalSkillName("plugin:skill")).toBe(false);
    expect(isValidPersonalSkillName("../escape")).toBe(false);

    expect(isValidSkillRelativePath("SKILL.md")).toBe(true);
    expect(isValidSkillRelativePath("scripts/run.py")).toBe(true);
    expect(isValidSkillRelativePath("../secret")).toBe(false);
    expect(isValidSkillRelativePath("/etc/passwd")).toBe(false);
    expect(isValidSkillRelativePath(".git/config")).toBe(false);
    expect(isValidSkillRelativePath("node_modules/x/index.js")).toBe(false);
  });

  it("syncs two-way between primaries and never lets secondaries push", () => {
    const vps = env("vps");
    const legion = env("legion");
    const laptop = env("laptop");

    const transfers = planSkillLibrarySync([
      {
        environmentId: vps,
        role: "primary",
        canRead: true,
        canWrite: true,
        entries: [
          entry({ name: "alpha", digest: "v2", updatedAt: "2026-12-29T12:00:00.000Z" }),
          entry({
            name: "shared",
            digest: "same",
            state: "trash",
            updatedAt: "2026-12-29T12:00:00.000Z",
          }),
        ],
      },
      {
        environmentId: legion,
        role: "primary",
        canRead: true,
        canWrite: true,
        entries: [
          entry({ name: "alpha", digest: "v1", updatedAt: "2026-12-29T11:00:00.000Z" }),
          entry({ name: "beta", digest: "b1", updatedAt: "2026-12-29T12:00:00.000Z" }),
          entry({
            name: "shared",
            digest: "same",
            state: "active",
            updatedAt: "2026-12-29T10:00:00.000Z",
          }),
        ],
      },
      {
        environmentId: laptop,
        role: "secondary",
        canRead: true,
        canWrite: true,
        entries: [
          entry({ name: "alpha", digest: "laptop-newer", updatedAt: "2026-12-29T15:00:00.000Z" }),
          entry({ name: "secondary-only", digest: "s1", updatedAt: "2026-12-29T15:00:00.000Z" }),
        ],
      },
    ]);

    // VPS -> Legion: alpha (newer content) and shared (state-only trash move)
    expect(transfers).toContainEqual({
      fromEnvironmentId: vps,
      toEnvironmentId: legion,
      entry: expect.objectContaining({ name: "alpha", digest: "v2" }),
      stateOnly: false,
    });
    expect(transfers).toContainEqual({
      fromEnvironmentId: vps,
      toEnvironmentId: legion,
      entry: expect.objectContaining({ name: "shared", state: "trash" }),
      stateOnly: true,
    });
    // Legion -> VPS: beta
    expect(transfers).toContainEqual({
      fromEnvironmentId: legion,
      toEnvironmentId: vps,
      entry: expect.objectContaining({ name: "beta", digest: "b1" }),
      stateOnly: false,
    });
    // Primaries -> Secondary: beta and shared, never secondary -> primary
    expect(transfers).toContainEqual({
      fromEnvironmentId: legion,
      toEnvironmentId: laptop,
      entry: expect.objectContaining({ name: "beta" }),
      stateOnly: false,
    });
    expect(transfers.some((t) => t.fromEnvironmentId === laptop)).toBe(false);
    expect(transfers.some((t) => t.entry.name === "secondary-only")).toBe(false);
  });

  it("skips non-syncable oversized skills and breaks equal-timestamp ties deterministically", () => {
    const a = env("a");
    const b = env("b");
    const transfers = planSkillLibrarySync([
      {
        environmentId: a,
        role: "primary",
        canRead: true,
        canWrite: true,
        entries: [entry({ name: "heavy-video", syncable: false, totalBytes: 5_000_000 })],
      },
      {
        environmentId: b,
        role: "secondary",
        canRead: true,
        canWrite: true,
        entries: [],
      },
    ]);
    expect(transfers).toEqual([]);

    const active = entry({ name: "x", state: "active", digest: "111" });
    const trashed = entry({ name: "x", state: "trash", digest: "111" });
    expect(isNewerSkillEntry(trashed, active)).toBe(true);
    expect(isNewerSkillEntry(active, trashed)).toBe(false);
  });
});
