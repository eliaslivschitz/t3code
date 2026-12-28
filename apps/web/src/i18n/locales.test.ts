import { describe, expect, it } from "vite-plus/test";

import { resolveWebLocaleSelection } from "./locales";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["he-IL", "en-US"], undefined],
    // An unsupported saved language follows the host, as "system" does.
    ["de", ["en-US"], undefined],
    ["en", ["en-GB"], undefined],
    ["en", ["he-IL"], "en"],
  ] as const)("%s with browser languages %j", (language, browserLocales, formatting) => {
    expect(resolveWebLocaleSelection(language, browserLocales)).toEqual({
      catalogLocale: "en",
      formattingLocale: formatting,
    });
  });
});
