// oxlint-disable effecttsgo/node-builtin-import -- build and release tooling is a plain Node script that runs outside an Effect service.
import { describe, expect, it } from "vite-plus/test";

import * as NodePath from "node:path";

import { findEnglishSeeds, selectApps, showCatalog } from "./i18n-check.ts";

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

  it("exempts a baseline key only in the locale that lists it", () => {
    const catalog = { old: "Save changes", added: "Discard changes" };
    const seeds = findEnglishSeeds(catalog, { de: catalog, ja: catalog }, { de: new Set(["old"]) });
    expect(seeds.map(({ locale, key }) => `${locale}:${key}`)).toEqual([
      "ja:old",
      "de:added",
      "ja:added",
    ]);
  });

  it("accepts a cognate only in the locale that spells it the same", () => {
    const catalog = { label: "Conversation" };
    const seeds = findEnglishSeeds(catalog, { fr: catalog, ja: catalog });
    expect(seeds.map(({ locale, key }) => `${locale}:${key}`)).toEqual(["ja:label"]);
  });

  it("finds an English branch nested inside an element or a select", () => {
    const nested = (prefix: string, other: string) => [
      prefix,
      { t: "b", i: 1, c: [["count", "plural", { one: [["count"], " match"], other }]] },
    ];
    const select = (mr: string) => [
      { t: "Select", i: 1, d: { b: { mr, other: "pull request" }, t: "s" } },
    ];
    const seeds = findEnglishSeeds(
      { nested: nested("Found ", " matches"), select: select("merge request") },
      { de: { nested: nested("Gefunden: ", " Treffer"), select: select("Merge-Request") } },
    );
    expect(seeds).toEqual([
      { locale: "de", key: "nested", text: " match" },
      { locale: "de", key: "select", text: "pull request" },
    ]);
  });

  it("tolerates a variable with a null branch list", () => {
    const files = [["n", "plural", { one: "one file", other: "many files" }]];
    const odd = [["n", "plural", null]];
    expect(findEnglishSeeds({ files, odd }, { ja: { files: odd, odd } })).toEqual([]);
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

  it("finds an English branch when the translation reorders the parts around it", () => {
    const seeds = findEnglishSeeds(
      { items: ["You have ", ["n", "plural", { one: "one item", other: "many items" }]] },
      {
        de: { items: [["n", "plural", { one: "ein Eintrag", other: "many items" }], " vorhanden"] },
      },
    );
    expect(seeds).toEqual([{ locale: "de", key: "items", text: "many items" }]);
  });

  it("accepts a translated message", () => {
    expect(
      findEnglishSeeds(en, { ja: { ...en, prose: "サーバー名を入力してください。" } }).some(
        ({ key }) => key === "prose",
      ),
    ).toBe(false);
  });
});

describe("showCatalog", () => {
  it("fails on a ref git cannot resolve instead of returning an empty catalog", () => {
    const root = NodePath.resolve(import.meta.dirname, "..");
    expect(() =>
      showCatalog(root, "no-such-ref-for-i18n-check", "apps/web/src/i18n/translations/en.json"),
    ).toThrow(/no-such-ref-for-i18n-check/);
  });
});

describe("selectApps", () => {
  it("defaults to every app, keeps only the named ones, and rejects an unknown one", () => {
    expect(selectApps(undefined)).toEqual(["apps/web", "apps/mobile", "apps/desktop"]);
    expect(selectApps("apps/desktop, apps/web")).toEqual(["apps/web", "apps/desktop"]);
    expect(selectApps("apps/web,apps/server")).toBeNull();
    expect(selectApps("")).toBeNull();
  });
});
