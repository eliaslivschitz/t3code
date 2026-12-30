import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SettingsThread } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "vite-plus/test";

import {
  hasSettingsThreadFeatureMetadata,
  normalizeSettingsThread,
  searchSettingsThreads,
  settingsThreadDisplayTitle,
  settingsThreadForSkill,
} from "./settingsThreads.ts";

const thread = (
  id: string,
  environmentId: string,
  day: number,
  settingsThread: SettingsThread = {},
) => ({
  id: ThreadId.make(id),
  environmentId: EnvironmentId.make(environmentId),
  title: `Thread ${id}`,
  updatedAt: `2026-12-0${day}T00:00:00.000Z`,
  settingsThread,
});
const threads = [
  thread("old", "pc", 1, { skillName: "adaptive-development" }),
  thread("new", "pc", 3, { skillName: "adaptive-development" }),
  thread("remote", "vps", 5, { skillName: "adaptive-development" }),
  thread("other", "pc", 6, { skillName: "adaptive" }),
  thread("featured", "pc", 8, { featureName: "Voice studio", settingsPage: "voice" }),
  thread("unlinked", "pc", 7),
];

it("opens a skill's newest thread on the skill's own machine, by its exact name", () => {
  const open = (environmentId: string, skill: string, openedFrom?: string) =>
    settingsThreadForSkill(
      threads,
      EnvironmentId.make(environmentId),
      skill,
      openedFrom === undefined ? undefined : ThreadId.make(openedFrom),
    )?.id;
  expect(open("pc", "adaptive-development")).toBe("new");
  expect(open("vps", "adaptive-development")).toBe("remote");
  expect(open("vps", "adaptive")).toBeUndefined();
  expect(open("pc", "Adaptive")).toBeUndefined();
  // The thread it was opened from wins, but only for the skill it names on its own machine.
  expect(open("pc", "adaptive-development", "old")).toBe("old");
  expect(open("pc", "adaptive", "old")).toBe("other");
  expect(open("pc", "adaptive-development", "remote")).toBe("new");
});

it("searches the title, feature name, settings page, linked skill and machine together", () => {
  const search = (query: string) =>
    searchSettingsThreads(
      threads,
      query,
      (id) => (id === "vps" ? "Contabo" : "Legion"),
      (page) => (page === "voice" ? "Dictation" : null),
    ).map((row) => row.id);
  expect(search("contabo adaptive")).toEqual(["remote"]);
  expect(search("thread unlinked")).toEqual(["unlinked"]);
  expect(search("voice dictation")).toEqual(["featured"]);
  expect(search("legion remote")).toEqual([]);
  expect(search("  ")).toHaveLength(threads.length);

  const fallbackSearch = searchSettingsThreads(threads, "voice", () => null).map((row) => row.id);
  expect(fallbackSearch).toEqual(["featured"]);
});

it("normalizes feature metadata, picks display title precedence, and detects metadata", () => {
  expect(
    normalizeSettingsThread({
      featureName: "  Memory  ",
      settingsPage: "memory",
      skillName: "  adaptive-development ",
    }),
  ).toEqual({
    featureName: "Memory",
    settingsPage: "memory",
    skillName: "adaptive-development",
  });
  expect(
    normalizeSettingsThread({
      featureName: "   ",
      settingsPage: "",
      skillName: "\t",
    }),
  ).toEqual({});

  expect(
    settingsThreadDisplayTitle({
      title: "Raw title",
      settingsThread: { featureName: "Memory", skillName: "adaptive-development" },
    }),
  ).toBe("Memory");
  expect(
    settingsThreadDisplayTitle({
      title: "Raw title",
      settingsThread: { skillName: "adaptive-development" },
    }),
  ).toBe("adaptive-development");
  expect(settingsThreadDisplayTitle({ title: "Raw title", settingsThread: {} })).toBe("Raw title");

  expect(hasSettingsThreadFeatureMetadata(null)).toBe(false);
  expect(hasSettingsThreadFeatureMetadata({})).toBe(false);
  expect(hasSettingsThreadFeatureMetadata({ featureName: "Memory" })).toBe(true);
  expect(hasSettingsThreadFeatureMetadata({ settingsPage: "memory" })).toBe(true);
  expect(hasSettingsThreadFeatureMetadata({ skillName: "adaptive-development" })).toBe(true);
});
