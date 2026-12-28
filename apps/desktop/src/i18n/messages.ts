import * as Effect from "effect/Effect";
import { initializeGT, setLocale } from "gt-i18n";

/**
 * `m` resolves a `msg()` message in the active UI language at call time. Pass numbers as strings
 * so nothing reformats them (a PID of 12345 would print "12,345"). `onLocaleChange` runs its
 * listener after each switch to a different UI language. Import both from here, not from
 * gt-i18n: this module sets GT up, so English renders before a language is applied.
 */
export { m, onLocaleChange } from "gt-i18n";

const DEFAULT_LOCALE = "en";

void initializeGT({ defaultLocale: DEFAULT_LOCALE, locales: [DEFAULT_LOCALE] });

export const applyLanguage = Effect.fn("desktop.i18n.applyLanguage")(function* (_language: string) {
  yield* Effect.promise(() => setLocale(DEFAULT_LOCALE));
});
