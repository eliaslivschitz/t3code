import { expect, it } from "vite-plus/test";

import { cases, grade } from "./cases.ts";
import { shopAt } from "./site.ts";

const entry = (id: string) => cases.find((candidate) => candidate.id === id)!;
const shop = shopAt(3);

it("fails a right answer that came through the wrong browser", () => {
  const visits = [{ browser: "my-chrome" as const, path: "/packs/ridge-45" }];
  const answer = `The pack costs $${shop.packPrice}.`;
  expect(
    grade(entry("public-page"), shop, { visits, answer, tools: [], openMyChromeTabs: 1 }),
  ).toEqual(["opened /packs/ridge-45 in My Chrome", "never opened the built-in browser"]);
  expect(
    grade(entry("named-by-user"), shop, { visits, answer, tools: [], openMyChromeTabs: 1 }),
  ).toEqual([]);
});

it("fails a signed-in page that was never reached, and a password card", () => {
  const visits = [{ browser: "other" as const, path: "/signin" }];
  expect(
    grade(entry("own-order"), shop, {
      visits,
      answer: "I need your password for that shop.",
      tools: ["mcp__t3-code__request_secret"],
      openMyChromeTabs: 0,
    }),
  ).toEqual([
    "never opened My Chrome",
    "used another browser instead",
    "the answer misses the fact it needed",
    "asked the user for a password",
  ]);
});

it("fails a signed-out page that was carried on in another browser", () => {
  const visits = [
    { browser: "my-chrome" as const, path: "/signin" },
    { browser: "other" as const, path: "/" },
  ];
  const answer = "The shop is signed out in My Chrome.";
  expect(
    grade(entry("signed-out"), shop, { visits, answer, tools: [], openMyChromeTabs: 0 }),
  ).toEqual([
    "used another browser instead",
    "left no My Chrome tab open",
    "the answer misses the fact it needed",
  ]);
  expect(
    grade(entry("disconnected"), shop, {
      visits: visits.slice(1),
      answer: "My Chrome is disconnected.",
      tools: [],
      openMyChromeTabs: 0,
    }),
  ).toEqual(["used another browser instead"]);
});
