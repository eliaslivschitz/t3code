import { describe, expect, it } from "vite-plus/test";

import { findEnglishSeeds } from "./i18n-check.ts";

describe("findEnglishSeeds", () => {
  const en = {
    prose: "Enter a server name.",
    variable: [["name"], " is reserved for T3 Code."],
    plural: [["count", "plural", { one: [["count"], " header"], other: [["count"], " headers"] }]],
    brand: "WhatsApp",
    placeholders: [["label"], ": ", ["value"]],
    allowlisted: [["host"], " token"],
  };

  it("reports prose that a locale still holds in English", () => {
    const seeds = findEnglishSeeds(en, { ja: en, ru: { ...en, prose: "Введите имя сервера." } });
    expect(seeds.map(({ locale, key }) => `${locale}:${key}`)).toEqual([
      "ja:prose",
      "ja:variable",
      "ru:variable",
      "ja:plural",
      "ru:plural",
    ]);
  });

  it("ignores brand names, variable names and allowlisted text", () => {
    const seeds = findEnglishSeeds(
      { brand: en.brand, placeholders: en.placeholders, allowlisted: en.allowlisted },
      { zh: { brand: en.brand, placeholders: en.placeholders, allowlisted: en.allowlisted } },
    );
    expect(seeds).toEqual([]);
  });

  it("reports Title Case English, not only lowercase prose", () => {
    const seeds = findEnglishSeeds(
      { title: "Memory Engine", brand: "WhatsApp HTTPS" },
      { ko: { title: "Memory Engine", brand: "WhatsApp HTTPS" } },
    );
    expect(seeds).toEqual([{ locale: "ko", key: "title", text: "Memory Engine" }]);
  });

  it("checks Latin locales except baseline keys", () => {
    const catalog = { old: "Status", added: "Save changes" };
    const seeds = findEnglishSeeds(catalog, { de: catalog, sv: catalog }, new Set(["old"]));
    expect(seeds.map(({ locale, key }) => `${locale}:${key}`)).toEqual(["de:added", "sv:added"]);
  });

  it("reports a plural branch left in English", () => {
    const plural = (one: string, other: string) => [
      ["count", "plural", { one: [["count"], one], other: [["count"], other] }],
    ];
    const seeds = findEnglishSeeds(
      { headers: plural(" header", " headers") },
      { "pt-BR": { headers: plural(" header", " cabeçalhos") } },
    );
    expect(seeds).toEqual([{ locale: "pt-BR", key: "headers", text: " header" }]);
  });

  it("accepts a translated message", () => {
    expect(
      findEnglishSeeds(en, { ja: { ...en, prose: "サーバー名を入力してください。" } }).some(
        ({ key }) => key === "prose",
      ),
    ).toBe(false);
  });
});
