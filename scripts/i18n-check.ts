#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
// Also fails when a locale catalog still holds the English seed for a message (or one plural or
// select branch) with English words, unless upstream ships that same seed in that locale and
// i18n-identical-baseline.json lists the locale and key.
//
//   node scripts/i18n-check.ts                         check every app
//   node scripts/i18n-check.ts --apps apps/web,...     check only these apps
//   node scripts/i18n-check.ts --no-cache              ignore the last passing run of each app
//   node scripts/i18n-check.ts --write-baseline <ref>  see below
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const APPS = ["apps/web", "apps/mobile", "apps/desktop"];
const CHECKED_LOCALES = ["ja", "ko", "zh", "ru", "de", "es", "fr", "pl", "pt-BR", "sv"];
const BASELINE_PATH = "scripts/i18n-identical-baseline.json";
const CACHE_DIR = "node_modules/.cache/i18n-check";
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json)$/;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const USAGE =
  "Usage: node scripts/i18n-check.ts [--apps <app,...>] [--no-cache] [--write-baseline <upstream-ref>]" +
  `\nApps: ${APPS.join(", ")}. --write-baseline always covers every app.`;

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

// The apps to check, in `APPS` order, or null when `value` names none or an unknown one.
export function selectApps(value: string | undefined): ReadonlyArray<string> | null {
  if (value === undefined) return APPS;
  const names = value.split(",").map((name) => name.trim());
  return names.every((name) => APPS.includes(name))
    ? APPS.filter((app) => names.includes(app))
    : null;
}

// Digests of files several apps share, valid for one snapshot of the tree.
type Digests = Map<string, Promise<string>>;

const sha256 = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

// A key for everything that can decide whether `app` passes, with `baselineText` as the baseline.
// Throws when an input cannot be listed or read.
// gt follows imports and types out of the files it scans and reads every workspace manifest, so
// this takes all code of the app and the packages instead of repeating how gt finds its files.
async function inputsKey(root: string, app: string, baselineText: string, digests: Digests) {
  const cwd = NodePath.join(root, app);
  const config: { readonly src: ReadonlyArray<string> } = JSON.parse(
    NodeFS.readFileSync(NodePath.join(cwd, "gt.config.json"), "utf8"),
  );
  const scannedApps = config.src.flatMap((glob) => {
    const sibling = /^\.\.\/([\w-]+)\//.exec(glob)?.[1];
    return sibling ? [`apps/${sibling}`] : [];
  });
  const directories = [app, ...scannedApps, "packages", "scripts/lib"];
  const { stdout } = await execFile(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...directories],
    { cwd: root, maxBuffer: Number.POSITIVE_INFINITY },
  );
  const listed = stdout.split("\0").flatMap((file) => {
    if (file === "") return [];
    if (CODE_FILE.test(file)) return [file];
    // git lists a link to a directory, or a nested repository, as one entry.
    const directory = NodePath.join(root, file);
    return NodeFS.statSync(directory, { throwIfNoEntry: false })?.isDirectory()
      ? NodeFS.globSync("**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,json}", { cwd: directory }).map(
          (nested) => NodePath.join(file, nested),
        )
      : [];
  });
  // Every list entry in the file, since one that is not a workspace pattern matches no manifest.
  const workspaces = NodeFS.readFileSync(NodePath.join(root, "pnpm-workspace.yaml"), "utf8")
    .matchAll(/^\s*- +["']?([^"'#\s!]+)/gm)
    .map((match) => `${match[1]}/package.json`);
  const configs = NodeFS.globSync(["package.json", "tsconfig*.json", ...workspaces], { cwd: root });
  // gt also scans generated files that git ignores.
  const scanned = NodeFS.globSync(
    [...config.src.filter((glob) => !glob.startsWith("!")), "*.{ts,js,json}"],
    { cwd },
  ).map((file) => NodePath.join(app, file));

  const digest = (file: string) => {
    const known = digests.get(file);
    if (known) return known;
    const next = NodeFS.promises.readFile(NodePath.join(root, file)).then(sha256);
    digests.set(file, next);
    return next;
  };
  const required = [
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "node_modules/.pnpm/lock.yaml",
    `${app}/node_modules/gt/package.json`,
    "scripts/i18n-check.ts",
  ];
  const key = NodeCrypto.createHash("sha256").update(`${process.version}\0${sha256(baselineText)}`);
  for (const file of required) key.update(`\0${file}\0${await digest(file)}`);
  const files = [
    ...new Set([...listed, ...configs, ...scanned].map(NodePath.normalize)),
  ].toSorted();
  for (let start = 0; start < files.length; start += 32) {
    const batch = files.slice(start, start + 32);
    const hashes = await Promise.all(
      batch.map((file) =>
        digest(file).catch((error) => {
          // git still lists a tracked file that was deleted.
          if (error.code === "ENOENT") return "deleted";
          throw error;
        }),
      ),
    );
    for (const [index, file] of batch.entries()) key.update(`\0${file}\0${hashes[index]}`);
  }
  return key.digest("hex");
}

// Write then rename, so a concurrent run never reads half a key.
function writeCacheFile(file: string, key: string) {
  const temp = `${file}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(temp, key);
    NodeFS.renameSync(temp, file);
  } catch (error) {
    NodeFS.rmSync(temp, { force: true });
    throw error;
  }
}

const isMain =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

const parseFlags = () => {
  try {
    const { values } = NodeUtil.parseArgs({
      options: {
        apps: { type: "string", multiple: true },
        "no-cache": { type: "boolean", default: false },
        "write-baseline": { type: "string", multiple: true },
      },
    });
    const apps = selectApps(values.apps?.join(","));
    const [baselineRef = null, ...otherRefs] = values["write-baseline"] ?? [];
    if (apps === null || otherRefs.length > 0) return null;
    if (baselineRef !== null) {
      // A baseline of some apps would drop the entries of the others.
      if (values.apps || baselineRef.trim() === "" || baselineRef.startsWith("-")) return null;
    }
    return { apps, noCache: values["no-cache"], baselineRef };
  } catch {
    return null;
  }
};

if (isMain) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const flags = parseFlags();
  if (flags === null) {
    console.error(USAGE);
    process.exit(1);
  }
  // `--write-baseline <upstream-ref>` grandfathers the English seeds in that ref's catalogs only,
  // so text added on top of it must be translated.
  const { apps, baselineRef } = flags;
  const baselinePath = NodePath.join(root, BASELINE_PATH);
  // Parsed and hashed from one read, so a pass is never cached under a baseline it did not use.
  const readBaseline = () => NodeFS.readFileSync(baselinePath, "utf8");
  const baselineText = baselineRef === null ? readBaseline() : "{}";
  const baselines: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>> =
    JSON.parse(baselineText);

  const cacheFile = (app: string) =>
    NodePath.join(root, CACHE_DIR, `${app.replaceAll("/", "-")}.key`);
  // By app, or null where the inputs cannot be hashed, which leaves the app uncached.
  const snapshot = async (selected: ReadonlyArray<string>, baseline: string) => {
    const digests: Digests = new Map();
    const keys = await Promise.all(
      selected.map((app) => inputsKey(root, app, baseline, digests).catch(() => null)),
    );
    return new Map(selected.map((app, index) => [app, keys[index] ?? null]));
  };
  const useCache = !flags.noCache && baselineRef === null;
  const before = useCache ? await snapshot(apps, baselineText) : new Map<string, string | null>();
  const isCached = (app: string) => {
    try {
      return NodeFS.readFileSync(cacheFile(app), "utf8") === before.get(app);
    } catch {
      return false;
    }
  };

  const checkApp = async (app: string) => {
    // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
    const gtError = await execFile(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--check"],
      { cwd: NodePath.join(root, app), maxBuffer: Number.POSITIVE_INFINITY },
    ).then(
      () => null,
      (error) => `${error.stdout}${error.stderr}` || String(error),
    );

    const dir = `${app}/src/i18n/translations`;
    const read = (locale: string): Catalog => {
      if (baselineRef === null) {
        return JSON.parse(NodeFS.readFileSync(NodePath.join(root, dir, `${locale}.json`), "utf8"));
      }
      return showCatalog(root, baselineRef, `${dir}/${locale}.json`);
    };
    try {
      const seeds = findEnglishSeeds(
        read("en"),
        Object.fromEntries(CHECKED_LOCALES.map((locale) => [locale, read(locale)])),
        Object.fromEntries(
          Object.entries(baselines[app] ?? {}).map(([locale, keys]) => [locale, new Set(keys)]),
        ),
      );
      return { app, gtError, seeds, catalogError: null };
    } catch (error) {
      // Returned, not thrown, so the other apps still finish and report.
      return { app, gtError, seeds: [], catalogError: String(error) };
    }
  };
  const cached = apps.filter(isCached);
  const results = await Promise.all(apps.filter((app) => !cached.includes(app)).map(checkApp));

  for (const app of cached) console.log(`${app}: unchanged since its last passing run`);
  const passed: Array<string> = [];
  for (const { app, gtError, seeds, catalogError } of results) {
    if (gtError !== null) console.error(`${app}: catalogs are out of date\n${gtError}`);
    if (catalogError !== null) console.error(`${app}: cannot read a catalog\n${catalogError}`);
    if (baselineRef === null && seeds.length > 0) {
      console.error(`${app}: ${seeds.length} message(s) still hold their English seed`);
      for (const seed of seeds) console.error(`  ${seed.locale} ${seed.key}: ${seed.text}`);
    }
    if (gtError === null && catalogError === null && (baselineRef !== null || seeds.length === 0)) {
      passed.push(app);
    }
  }

  if (useCache && passed.length > 0) {
    // Hash again, so an edit made during the run is never cached as passing.
    const after = await snapshot(passed, readBaseline());
    for (const app of passed) {
      const key = after.get(app);
      if (!key || key !== before.get(app)) {
        console.warn(
          `${app}: pass not cached, its inputs changed during the run or are unreadable`,
        );
        continue;
      }
      try {
        writeCacheFile(cacheFile(app), key);
      } catch (error) {
        console.warn(`${app}: pass not cached: ${String(error)}`);
      }
    }
  }

  if (baselineRef !== null && results.every(({ catalogError }) => catalogError === null)) {
    const nextBaselines = Object.fromEntries(
      results.map(({ app, seeds }) => [
        app,
        Object.fromEntries(
          CHECKED_LOCALES.flatMap((locale) => {
            const keys = seeds.flatMap((seed) => (seed.locale === locale ? [seed.key] : []));
            return keys.length > 0 ? [[locale, keys.toSorted()] as const] : [];
          }),
        ),
      ]),
    );
    NodeFS.writeFileSync(baselinePath, `${JSON.stringify(nextBaselines, null, 2)}\n`);
    console.log(`Wrote ${BASELINE_PATH} from ${baselineRef}.`);
  }

  if (passed.length < results.length) {
    console.error(
      "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog." +
        "\nText that must stay English goes in IDENTICAL_ALLOWLIST or BRAND_WORDS in scripts/i18n-check.ts;" +
        "\na word one locale spells like English goes in that locale's LOCALE_IDENTICAL entry.",
    );
    process.exitCode = 1;
  } else {
    console.log(`i18n catalogs match the source and are translated in ${apps.join(", ")}.`);
  }
}
