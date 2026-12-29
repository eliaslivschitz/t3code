import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { searchSettingsThreads, settingsThreadForSkill } from "./settingsThreads.ts";

const thread = (id: string, environmentId: string, day: number, skillName?: string) => ({
  id: ThreadId.make(id),
  environmentId: EnvironmentId.make(environmentId),
  title: `Thread ${id}`,
  updatedAt: `2026-12-0${day}T00:00:00.000Z`,
  settingsThread: skillName === undefined ? {} : { skillName },
});
const threads = [
  thread("old", "pc", 1, "adaptive-development"),
  thread("new", "pc", 3, "adaptive-development"),
  thread("remote", "vps", 5, "adaptive-development"),
  thread("other", "pc", 6, "adaptive"),
  thread("unlinked", "pc", 7),
];

it("opens a skill's newest thread on the skill's own machine, by its exact name", () => {
  const open = (environmentId: string, skill: string) =>
    settingsThreadForSkill(threads, EnvironmentId.make(environmentId), skill)?.id;
  expect(open("pc", "adaptive-development")).toBe("new");
  expect(open("vps", "adaptive-development")).toBe("remote");
  expect(open("vps", "adaptive")).toBeUndefined();
  expect(open("pc", "Adaptive")).toBeUndefined();
});

it("searches the title, the linked skill and the machine together", () => {
  const search = (query: string) =>
    searchSettingsThreads(threads, query, (id) => (id === "vps" ? "Contabo" : "Legion")).map(
      (row) => row.id,
    );
  expect(search("contabo adaptive")).toEqual(["remote"]);
  expect(search("thread unlinked")).toEqual(["unlinked"]);
  expect(search("legion remote")).toEqual([]);
  expect(search("  ")).toHaveLength(threads.length);
});
