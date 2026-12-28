#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when `gt validate` rejects a message in an app's source. The production builds compile
// every message, so text GT cannot read breaks them. English is the source text and the only UI
// language, so there are no catalogs to compare. Needs no GT credentials or network.
//
//   node scripts/i18n-check.ts            check every message of every app, which takes minutes
//   node scripts/i18n-check.ts <file>...  check only these files, which takes seconds
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const APPS = ["apps/web", "apps/mobile", "apps/desktop"];
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

// The `files` (paths from the repo root, with either slash) that `app` scans for messages, as paths
// from the app. `src` is the list in its gt.config.json, where a glob that starts with `!` excludes.
export function scannedFiles(
  app: string,
  src: ReadonlyArray<string>,
  files: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const scanned = src.filter((glob) => !glob.startsWith("!"));
  const excluded = src.flatMap((glob) => (glob.startsWith("!") ? [glob.slice(1)] : []));
  const matches = (file: string, globs: ReadonlyArray<string>) =>
    globs.some((glob) => NodePath.posix.matchesGlob(file, glob));
  return files
    .map((file) => NodePath.posix.relative(app, file.replaceAll("\\", "/")))
    .filter((file) => matches(file, scanned) && !matches(file, excluded));
}

const isMain =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const files = process.argv.slice(2);
  if (files.some((file) => file.startsWith("-"))) {
    console.error("Usage: node scripts/i18n-check.ts [<file from the repo root>...]");
    process.exit(1);
  }

  // Null when `app` scans none of the named files.
  const checkApp = async (app: string) => {
    const cwd = NodePath.join(root, app);
    const config: { readonly src: ReadonlyArray<string> } = JSON.parse(
      NodeFS.readFileSync(NodePath.join(cwd, "gt.config.json"), "utf8"),
    );
    const scanned = scannedFiles(app, config.src, files);
    if (files.length > 0 && scanned.length === 0) return null;
    // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
    return execFile(process.execPath, ["node_modules/gt/bin/main.js", "validate", ...scanned], {
      cwd,
      maxBuffer: Number.POSITIVE_INFINITY,
    }).then(
      () => ({ app, error: null }),
      (error) => ({ app, error: `${error.stdout}${error.stderr}` || String(error) }),
    );
  };
  const results = (await Promise.all(APPS.map(checkApp))).filter((result) => result !== null);

  const failed = results.filter(({ error }) => error !== null);
  for (const { app, error } of failed) console.error(`${app}: GT cannot read a message\n${error}`);
  if (failed.length > 0) {
    console.error("\nFix each message named above: docs/internals/14_i18n.md has the rules.");
    process.exitCode = 1;
  } else {
    const checked = results.map(({ app }) => app).join(", ");
    console.log(checked ? `GT reads every message in ${checked}.` : "No file holds messages.");
  }
}
