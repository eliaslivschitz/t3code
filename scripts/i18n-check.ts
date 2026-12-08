#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
// Also fails when a locale catalog still holds the English seed for a message (or one plural branch)
// with English words, unless the key predates the check and is listed in i18n-identical-baseline.json.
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
  "Tailscale",
  "URL",
  "WSL",
  "WhatsApp",
  "iOS",
  "macOS",
]);

// English messages that intentionally stay English in every locale.
// Upstream keeps these English: git and platform terms, and search keywords typed in English.
export const IDENTICAL_ALLOWLIST: ReadonlySet<string> = new Set([
  "(detached HEAD)",
  "API token",
  "bluetooth",
  "live activity",
  "token",
  "webhook",
  "zen",
]);

type Catalog = Readonly<Record<string, unknown>>;

// A GT message is a string or a list of strings, variables (`["name"]`, or
// `["count", "plural", { one: message, … }]`) and elements (`{ c: message }`).
const messageText = (message: unknown): string => {
  if (typeof message === "string") return message;
  if (Array.isArray(message)) {
    return message
      .map((part) => (Array.isArray(part) ? branchesText(part[2]) : messageText(part)))
      .join("");
  }
  if (message === null || typeof message !== "object") return "";
  return "c" in message ? messageText(message.c) : "";
};
const branchesText = (branches: unknown) =>
  branches !== null && typeof branches === "object"
    ? Object.values(branches).map(messageText).join(" ")
    : "";

// The whole text plus each plural branch on its own, keyed by position and branch name, so a
// plural with one branch left in English is still found.
const textParts = (message: unknown, path = ""): Array<readonly [string, string]> => [
  [path, messageText(message)],
  ...(Array.isArray(message)
    ? message.flatMap((part, index) =>
        Array.isArray(part) && part[1] === "plural" && typeof part[2] === "object"
          ? Object.entries(part[2]).flatMap(([name, branch]) =>
              textParts(branch, `${path}${index}.${name}/`),
            )
          : [],
      )
    : []),
];

const isEnglishText = (text: string) =>
  !IDENTICAL_ALLOWLIST.has(text.trim()) &&
  (text.replace(/https?:\/\/\S+/g, "").match(/[A-Za-z]{3,}/g) ?? []).some(
    (word) => !BRAND_WORDS.has(word),
  );

export function findEnglishSeeds(
  en: Catalog,
  locales: Readonly<Record<string, Catalog>>,
  baseline: ReadonlySet<string> = new Set(),
): ReadonlyArray<{ readonly locale: string; readonly key: string; readonly text: string }> {
  const seeds: Array<{ locale: string; key: string; text: string }> = [];
  for (const [key, value] of Object.entries(en)) {
    if (baseline.has(key)) continue;
    const english = textParts(value).filter(([, text]) => isEnglishText(text));
    if (english.length === 0) continue;
    for (const [locale, catalog] of Object.entries(locales)) {
      const translated = new Map(textParts(catalog[key]));
      const seed = english.find(([path, text]) => translated.get(path) === text);
      if (seed) seeds.push({ locale, key, text: seed[1] });
    }
  }
  return seeds;
}

const isMain =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  // `--write-baseline` grandfathers every current English seed; use it only when adopting the check.
  const writeBaseline = process.argv.includes("--write-baseline");
  const baselinePath = NodePath.join(root, BASELINE_PATH);
  const baselines: Readonly<Record<string, ReadonlyArray<string>>> = writeBaseline
    ? {}
    : JSON.parse(NodeFS.readFileSync(baselinePath, "utf8"));
  const nextBaselines: Record<string, ReadonlyArray<string>> = {};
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

    const dir = NodePath.join(root, app, "src/i18n/translations");
    const read = (locale: string): Catalog =>
      JSON.parse(NodeFS.readFileSync(NodePath.join(dir, `${locale}.json`), "utf8"));
    const seeds = findEnglishSeeds(
      read("en"),
      Object.fromEntries(CHECKED_LOCALES.map((locale) => [locale, read(locale)])),
      new Set(baselines[app]),
    );
    if (writeBaseline) {
      nextBaselines[app] = [...new Set(seeds.map(({ key }) => key))].toSorted();
    } else if (seeds.length > 0) {
      failed = true;
      console.error(`${app}: ${seeds.length} message(s) still hold their English seed`);
      for (const seed of seeds) console.error(`  ${seed.locale} ${seed.key}: ${seed.text}`);
    }
  }

  if (writeBaseline) {
    NodeFS.writeFileSync(baselinePath, `${JSON.stringify(nextBaselines, null, 2)}\n`);
    console.log(`Wrote ${BASELINE_PATH}.`);
  }

  if (failed) {
    console.error(
      "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog." +
        "\nText that must stay English goes in IDENTICAL_ALLOWLIST or BRAND_WORDS in scripts/i18n-check.ts.",
    );
    process.exitCode = 1;
  } else {
    console.log(`i18n catalogs match the source and are translated in ${APPS.join(", ")}.`);
  }
}
