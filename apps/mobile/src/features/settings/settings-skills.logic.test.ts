import { expect, it } from "vite-plus/test";

import { readLinkedSkill } from "./settings-skills.logic";

it("reads a linked skill from the app's own params and the web app's link", () => {
  const linked = { skill: "deploy", environmentId: "pc", threadId: "a" };
  expect(readLinkedSkill(linked)).toEqual(linked);
  expect(readLinkedSkill({ skill: "deploy", machine: "pc", thread: "a" })).toEqual(linked);
  expect(readLinkedSkill({ skill: " deploy " })?.skill).toBe("deploy");
});

it("ignores a link whose skill is missing, blank or repeated", () => {
  for (const params of [undefined, {}, { skill: " " }, { skill: ["a", "b"] }]) {
    expect(readLinkedSkill(params)).toBeUndefined();
  }
});
