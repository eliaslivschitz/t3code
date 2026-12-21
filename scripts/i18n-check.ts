#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
// Also fails when a locale catalog still holds the English seed for a message (or one plural or
// select branch) with English words, unless upstream ships that same seed in that locale and
// i18n-identical-baseline.json lists the locale and key.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const APPS = ["apps/web", "apps/mobile", "apps/desktop"];
const CHECKED_LOCALES = ["ja", "ko", "zh", "ru", "de", "es", "fr", "pl", "pt-BR", "sv"];
const BASELINE_PATH = "scripts/i18n-identical-baseline.json";

// Words that read the same in every locale. Text whose only words of three or more letters are
// listed here may stay identical to English.
export const BRAND_WORDS: ReadonlySet<string> = new Set([
  "API",
  "Android",
  "Bluetooth",
  "CPU",
  "CPUs",
  "ChatGPT",
  "Claude",
  "Codex",
  "Gemini",
  "GiB",
  "Git",
  "GitHub",
  "HTML",
  "HTTPS",
  "Honcho",
  "JSON",
  "Linux",
  "Lobu",
  "MCP",
  "OpenWA",
  "PDF",
  "PID",
  "Swagger",
  "Tailscale",
  "URL",
  "WSL",
  "WhatsApp",
  "iOS",
  "macOS",
]);

// English messages that intentionally stay English in every locale.
// Upstream keeps these English: git and platform terms, and search keywords typed in English.
// The fork keeps its feature and product names English too.
export const IDENTICAL_ALLOWLIST: ReadonlySet<string> = new Set([
  "(detached HEAD)",
  "API token",
  "ERes2Net Base",
  "ERes2Net Large",
  "ERes2Net V2",
  "ChatGPT Live",
  "Gemini Decision 2",
  "Gemini Live",
  "Magic Composer",
  "Top Git",
  "bluetooth",
  "live activity",
  "magic composer",
  "token",
  "top git",
  "webhook",
  "zen",
]);

// Words a locale spells exactly as English does. Unlike the lists above, each applies only to
// its own locale, so a cognate never exempts the same text in another language.
export const LOCALE_IDENTICAL: Readonly<Record<string, ReadonlySet<string>>> = {
  de: new Set(["Apps", "Commit", "Minimal", "Original", "Release", "Status", "Tokens"]),
  es: new Set(["Commit", "Hex (local)", "Original", "Tokens", "Total"]),
  fr: new Set([
    "Commit",
    "Configuration",
    "Conversation",
    "Hex (local)",
    "Minimal",
    "Original",
    "Page",
    "Participants",
    "Sessions",
    "Tokens",
    "Total",
    "instructions",
    "secret",
  ]),
  pl: new Set(["Commit"]),
  "pt-BR": new Set(["Commit", "Hex (local)", "Original", "Status", "Tokens", "Total"]),
  sv: new Set(["Commit", "Minimal", "Original", "Release", "Status", "explicit"]),
};

type Catalog = Readonly<Record<string, unknown>>;
// Per locale, the keys whose English seed predates the check.
type Baseline = Readonly<Record<string, ReadonlySet<string>>>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// A GT message is a string or a list of strings, variables (`["name"]`, or
// `["count", "plural" | "select", { one: message, … }]`) and elements (`{ c: message }`, or
// `{ d: { b: { one: message, … } } }` for `<Plural>` and `<Branch>`).
const messageText = (message: unknown): string => {
  if (typeof message === "string") return message;
  if (Array.isArray(message)) {
    return message
      .map((part) => (Array.isArray(part) ? branchesText(part[2]) : messageText(part)))
      .join("");
  }
  if (!isRecord(message)) return "";
  return [messageText(message.c), branchesText(isRecord(message.d) ? message.d.b : null)].join("");
};
const branchesText = (branches: unknown) =>
  isRecord(branches) ? Object.values(branches).map(messageText).join(" ") : "";

// Every plural or select branch, however deeply nested, keyed by its variable name or element id
// and category rather than by position, since a translation may reorder the parts around it.
const branchParts = (message: unknown, path: string): Array<readonly [string, string]> => {
  if (Array.isArray(message)) {
    return message.flatMap((part) =>
      Array.isArray(part)
        ? branchEntries(part[2], `${path}${String(part[0])}.`)
        : branchParts(part, `${path}${isRecord(part) ? String(part.i) : ""}.`),
    );
  }
  if (!isRecord(message)) return [];
  return [
    ...branchParts(message.c, `${path}c.`),
    ...branchEntries(isRecord(message.d) ? message.d.b : null, `${path}d.`),
  ];
};
const branchEntries = (branches: unknown, path: string) =>
  isRecord(branches)
    ? Object.entries(branches).flatMap(([name, branch]) => textParts(branch, `${path}${name}/`))
    : [];

// The whole text plus each branch on its own, so a message with one branch left in English is
// still found.
const textParts = (message: unknown, path = ""): Array<readonly [string, string]> => [
  [path, messageText(message)],
  ...branchParts(message, path),
];

const isEnglishText = (text: string) =>
  !IDENTICAL_ALLOWLIST.has(text.trim()) &&
  (text.replace(/https?:\/\/\S+/g, "").match(/[A-Za-z]{3,}/g) ?? []).some(
    (word) => !BRAND_WORDS.has(word),
  );

export function findEnglishSeeds(
  en: Catalog,
  locales: Readonly<Record<string, Catalog>>,
  baseline: Baseline = {},
): ReadonlyArray<{ readonly locale: string; readonly key: string; readonly text: string }> {
  const seeds: Array<{ locale: string; key: string; text: string }> = [];
  for (const [key, value] of Object.entries(en)) {
    const english = textParts(value).filter(([, text]) => isEnglishText(text));
    if (english.length === 0) continue;
    for (const [locale, catalog] of Object.entries(locales)) {
      if (baseline[locale]?.has(key)) continue;
      const translated = new Map(textParts(catalog[key]));
      const seed = english.find(
        ([path, text]) =>
          translated.get(path) === text && !LOCALE_IDENTICAL[locale]?.has(text.trim()),
      );
      if (seed) seeds.push({ locale, key, text: seed[1] });
    }
  }
  return seeds;
}

// A catalog as committed in `ref`. Throws rather than returning an empty catalog, so a mistyped
// ref cannot write an empty baseline.
export function showCatalog(root: string, ref: string, file: string): Catalog {
  const show = NodeChildProcess.spawnSync("git", ["show", `${ref}:${file}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (show.status !== 0) {
    throw new Error(`git show ${ref}:${file} failed: ${show.stderr.trim() || show.error}`);
  }
  return JSON.parse(show.stdout);
}

const isMain =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  // `--write-baseline <upstream-ref>` grandfathers the English seeds in that ref's catalogs only,
  // so text added on top of it must be translated.
  const baselineFlag = process.argv.indexOf("--write-baseline");
  const baselineRef = baselineFlag === -1 ? null : process.argv[baselineFlag + 1];
  if (baselineRef === undefined || baselineRef?.startsWith("-")) {
    console.error("Usage: node scripts/i18n-check.ts [--write-baseline <upstream-ref>]");
    process.exit(1);
  }
  const baselinePath = NodePath.join(root, BASELINE_PATH);
  const baselines: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>> =
    baselineRef === null ? JSON.parse(NodeFS.readFileSync(baselinePath, "utf8")) : {};
  const nextBaselines: Record<string, Record<string, ReadonlyArray<string>>> = {};
  let failed = false;

  for (const app of APPS) {
    // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
    const gt = NodeChildProcess.spawnSync(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--check"],
      { cwd: NodePath.join(root, app), encoding: "utf8" },
    );
    if (gt.status !== 0) {
      failed = true;
      console.error(`${app}: catalogs are out of date\n${gt.stdout}${gt.stderr}`);
    }

    const dir = `${app}/src/i18n/translations`;
    const read = (locale: string): Catalog => {
      if (baselineRef === null) {
        return JSON.parse(NodeFS.readFileSync(NodePath.join(root, dir, `${locale}.json`), "utf8"));
      }
      return showCatalog(root, baselineRef, `${dir}/${locale}.json`);
    };
    const seeds = findEnglishSeeds(
      read("en"),
      Object.fromEntries(CHECKED_LOCALES.map((locale) => [locale, read(locale)])),
      Object.fromEntries(
        Object.entries(baselines[app] ?? {}).map(([locale, keys]) => [locale, new Set(keys)]),
      ),
    );
    if (baselineRef !== null) {
      nextBaselines[app] = Object.fromEntries(
        CHECKED_LOCALES.flatMap((locale) => {
          const keys = seeds.flatMap((seed) => (seed.locale === locale ? [seed.key] : []));
          return keys.length > 0 ? [[locale, keys.toSorted()] as const] : [];
        }),
      );
    } else if (seeds.length > 0) {
      failed = true;
      console.error(`${app}: ${seeds.length} message(s) still hold their English seed`);
      for (const seed of seeds) console.error(`  ${seed.locale} ${seed.key}: ${seed.text}`);
    }
  }

  if (baselineRef !== null) {
    NodeFS.writeFileSync(baselinePath, `${JSON.stringify(nextBaselines, null, 2)}\n`);
    console.log(`Wrote ${BASELINE_PATH} from ${baselineRef}.`);
  }

  if (failed) {
    console.error(
      "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog." +
        "\nText that must stay English goes in IDENTICAL_ALLOWLIST or BRAND_WORDS in scripts/i18n-check.ts;" +
        "\na word one locale spells like English goes in that locale's LOCALE_IDENTICAL entry.",
    );
    process.exitCode = 1;
  } else {
    console.log(`i18n catalogs match the source and are translated in ${APPS.join(", ")}.`);
  }
}
