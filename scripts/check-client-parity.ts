// oxlint-disable effecttsgo/global-console -- build and release tooling is a plain Node script that runs outside an Effect service.
// oxlint-disable effecttsgo/node-builtin-import -- standalone CLI parity check using node builtins.
// Diff-scoped anti-drift guardrail ensuring new client-runtime exports, new
// contracts endpoints/RPCs used by web, and mobile navigation tabs stay in sync
// across Desktop/Web and Mobile. Pre-existing upstream differences are ignored.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

export interface ParityViolation {
  readonly rule: "A" | "B" | "C";
  readonly file: string;
  readonly symbol: string;
  readonly message: string;
}

export interface DesktopOnlyCheck {
  readonly valid: boolean;
  readonly reason?: string;
}

const DESKTOP_ONLY_PATTERN = /\/\/\s*desktop-only:\s*(.+)$/;
const MIN_DESKTOP_ONLY_REASON_LENGTH = 10;

export function hasDesktopOnlyAnnotation(
  sourceLines: ReadonlyArray<string>,
  lineIndex: number,
): DesktopOnlyCheck {
  // Check the target line, preceding comment lines, and if inside a multi-line
  // `export { ... }` block, also check comments directly above `export {`.
  const scanCommentsUpFrom = (startLine: number): DesktopOnlyCheck | null => {
    const floor = Math.max(0, startLine - 3);
    for (let i = startLine; i >= floor; i--) {
      const line = sourceLines[i] ?? "";
      const match = DESKTOP_ONLY_PATTERN.exec(line);
      if (match) {
        const reason = match[1]?.trim() ?? "";
        return { valid: reason.length >= MIN_DESKTOP_ONLY_REASON_LENGTH, reason };
      }
      if (i < startLine && line.trim() !== "" && !line.trim().startsWith("//")) {
        break;
      }
    }
    return null;
  };

  const direct = scanCommentsUpFrom(lineIndex);
  if (direct) return direct;

  // Walk upward to find an enclosing `export {` header line (up to 60 lines).
  const searchFloor = Math.max(0, lineIndex - 60);
  for (let i = lineIndex - 1; i >= searchFloor; i--) {
    const trimmed = (sourceLines[i] ?? "").trim();
    if (/^export\s*\{/.test(trimmed)) {
      const aboveHeader = scanCommentsUpFrom(i);
      if (aboveHeader) return aboveHeader;
      break;
    }
    if (trimmed.includes("}") || trimmed.endsWith(";")) break;
  }
  return { valid: false };
}

export function extractExportedSymbolsFromLine(line: string): ReadonlyArray<string> {
  const trimmed = line.trim();
  if (!trimmed.startsWith("export ")) return [];

  const braceMatch = /^export\s+(?!type\s*\{)\{([^}]+)\}/.exec(trimmed);
  if (braceMatch) {
    return (braceMatch[1] ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !part.startsWith("type "))
      .map((part) => {
        const asMatch = /\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(part);
        return asMatch ? asMatch[1]! : part;
      })
      .filter((name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name));
  }

  const declMatch =
    /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function|class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
      trimmed,
    );
  if (declMatch?.[1]) {
    return [declMatch[1]];
  }

  return [];
}

export function extractAddedIndexExports(
  sourceLines: ReadonlyArray<string>,
  addedLineIndices: ReadonlySet<number>,
): ReadonlyArray<{ readonly symbol: string; readonly lineIndex: number }> {
  const results: Array<{ readonly symbol: string; readonly lineIndex: number }> = [];
  const seen = new Set<string>();
  const source = sourceLines.join("\n");

  // 1. Multi-line or single-line `export { ... }` blocks
  const blockPattern = /export\s+(?!type\s*\{)\{([\s\S]*?)\}/g;
  for (const match of source.matchAll(blockPattern)) {
    const body = match[1] ?? "";
    const bodyStartOffset = (match.index ?? 0) + match[0].indexOf("{") + 1;
    let cursor = 0;
    for (const rawPart of body.split(",")) {
      const partOffset = bodyStartOffset + cursor;
      cursor += rawPart.length + 1;
      const trimmed = rawPart.trim();
      if (!trimmed || trimmed.startsWith("type ")) continue;
      // Strip inline comments
      const withoutComment = trimmed.replace(/\/\/.*$/, "").trim();
      if (!withoutComment || withoutComment.startsWith("type ")) continue;
      const asMatch = /\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(withoutComment);
      const symbol = asMatch ? asMatch[1]! : withoutComment;
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(symbol)) continue;
      const symIdx = rawPart.indexOf(trimmed);
      const lineIndex = source.slice(0, partOffset + Math.max(0, symIdx)).split("\n").length - 1;
      if (!addedLineIndices.has(lineIndex)) continue;
      if (!seen.has(symbol)) {
        seen.add(symbol);
        results.push({ symbol, lineIndex });
      }
    }
  }

  // 2. Direct single-line declarations on added lines (`export const/function/class ...`)
  for (const lineIndex of [...addedLineIndices].sort((a, b) => a - b)) {
    const line = sourceLines[lineIndex] ?? "";
    for (const symbol of extractExportedSymbolsFromLine(line)) {
      if (!seen.has(symbol)) {
        seen.add(symbol);
        results.push({ symbol, lineIndex });
      }
    }
  }

  return results;
}

/**
 * Parse unified diff (`git diff -U0`) and return 0-based line indices in the new
 * file for every added line, keyed by repo-relative POSIX path.
 */
export function parseAddedLinesByFile(diffText: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  let currentFile: string | null = null;
  let newLine = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice("+++ b/".length);
      if (!result.has(currentFile)) result.set(currentFile, new Set());
      continue;
    }
    if (rawLine.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      const hunkMatch = /\+(\d+)(?:,(\d+))?/.exec(rawLine);
      if (hunkMatch) {
        newLine = Number(hunkMatch[1]);
      }
      continue;
    }
    if (!currentFile) continue;
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      result.get(currentFile)!.add(newLine - 1);
      newLine += 1;
    } else if (!rawLine.startsWith("-") && !rawLine.startsWith("\\")) {
      newLine += 1;
    }
  }
  return result;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isSymbolImportedInFiles(
  symbol: string,
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
  moduleHint?: string,
): boolean {
  const symPattern = new RegExp(`\\b${escapeRegex(symbol)}\\b`);
  for (const file of files) {
    // Substring search is much cheaper than the regex and rejects almost every file.
    if (!file.content.includes(symbol) || !symPattern.test(file.content)) continue;
    if (!moduleHint || file.content.includes(moduleHint)) {
      return true;
    }
  }
  return false;
}

export interface RuleAInput {
  readonly addedIndexExports: ReadonlyArray<{
    readonly file: string;
    readonly moduleSubpath: string;
    readonly symbol: string;
    readonly lineIndex: number;
    readonly sourceLines: ReadonlyArray<string>;
  }>;
  readonly webFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  readonly mobileFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}

/**
 * Rule A: Any new export in `packages/client-runtime/src/** /index.ts` imported by
 * `apps/web/src` must also be imported by `apps/mobile/src` OR have
 * `// desktop-only: <reason (10+ chars)>`.
 */
export function checkRuleA(input: RuleAInput): ReadonlyArray<ParityViolation> {
  const violations: Array<ParityViolation> = [];
  for (const entry of input.addedIndexExports) {
    const usedInWeb = isSymbolImportedInFiles(entry.symbol, input.webFiles, entry.moduleSubpath);
    if (!usedInWeb) continue;

    const usedInMobile = isSymbolImportedInFiles(
      entry.symbol,
      input.mobileFiles,
      entry.moduleSubpath,
    );
    if (usedInMobile) continue;

    const annotation = hasDesktopOnlyAnnotation(entry.sourceLines, entry.lineIndex);
    if (annotation.valid) continue;

    violations.push({
      rule: "A",
      file: entry.file,
      symbol: entry.symbol,
      message:
        `New client-runtime export "${entry.symbol}" in ${entry.file} is imported by apps/web/src ` +
        `but not by apps/mobile/src. Implement mobile parity or add "// desktop-only: <reason (10+ chars)>" ` +
        `on/above the export.`,
    });
  }
  return violations;
}

export function extractContractSymbolsFromAddedLines(
  sourceLines: ReadonlyArray<string>,
  addedLineIndices: ReadonlySet<number>,
): ReadonlyArray<{ readonly symbol: string; readonly lineIndex: number }> {
  const found: Array<{ readonly symbol: string; readonly lineIndex: number }> = [];
  const seen = new Set<string>();

  for (const lineIndex of [...addedLineIndices].sort((a, b) => a - b)) {
    const line = sourceLines[lineIndex] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    // Effect HttpApiEndpoint.(get|post|put|patch|delete)("endpointName", ...)
    const httpEndpointMatch =
      /HttpApiEndpoint\.(?:get|post|put|patch|delete)\(\s*["']([A-Za-z0-9_.-]+)["']/.exec(trimmed);
    if (httpEndpointMatch?.[1] && !seen.has(httpEndpointMatch[1])) {
      seen.add(httpEndpointMatch[1]);
      found.push({ symbol: httpEndpointMatch[1], lineIndex });
      continue;
    }

    // Effect Rpc.make(WS_METHODS.fooBar, ...) or Rpc.make("foo.bar", ...)
    const rpcMakeMatch =
      /Rpc\.make\(\s*(?:WS_METHODS\.([A-Za-z0-9_]+)|["']([A-Za-z0-9_.-]+)["'])/.exec(trimmed);
    const rpcName = rpcMakeMatch?.[1] ?? rpcMakeMatch?.[2];
    if (rpcName && !seen.has(rpcName)) {
      seen.add(rpcName);
      found.push({ symbol: rpcName, lineIndex });
    }
  }
  return found;
}

export interface RuleBInput {
  readonly contractFiles: ReadonlyArray<{
    readonly file: string;
    readonly sourceLines: ReadonlyArray<string>;
    readonly addedLineIndices: ReadonlySet<number>;
  }>;
  readonly webChanged: boolean;
  readonly webFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  readonly mobileFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  readonly clientRuntimeFiles?: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}

/**
 * Rule B: Any new endpoint/RPC in `packages/contracts/src/{environmentHttp,rpc}.ts`
 * used by `apps/web/src` (directly or via `packages/client-runtime`) must also be
 * used by `apps/mobile/src` OR carry `// desktop-only: <reason (10+ chars)>`.
 */
export function checkRuleB(input: RuleBInput): ReadonlyArray<ParityViolation> {
  if (!input.webChanged) return [];

  const runtimeFiles = input.clientRuntimeFiles ?? [];
  const violations: Array<ParityViolation> = [];
  for (const contract of input.contractFiles) {
    const addedSymbols = extractContractSymbolsFromAddedLines(
      contract.sourceLines,
      contract.addedLineIndices,
    );
    for (const { symbol, lineIndex } of addedSymbols) {
      // Find symbols that reference this endpoint/RPC (either directly or via a client-runtime helper)
      const directWeb = isSymbolImportedInFiles(symbol, input.webFiles);
      const directMobile = isSymbolImportedInFiles(symbol, input.mobileFiles);
      if (directMobile) continue;

      const wrapperExports = runtimeFiles
        .filter((f) => isSymbolImportedInFiles(symbol, [f]))
        .flatMap((f) => f.content.split(/\r?\n/).flatMap((l) => extractExportedSymbolsFromLine(l)));
      if (!directWeb && !wrapperExports.some((w) => isSymbolImportedInFiles(w, input.webFiles))) {
        continue;
      }
      if (wrapperExports.some((w) => isSymbolImportedInFiles(w, input.mobileFiles))) continue;

      const annotation = hasDesktopOnlyAnnotation(contract.sourceLines, lineIndex);
      if (annotation.valid) continue;

      violations.push({
        rule: "B",
        file: contract.file,
        symbol,
        message:
          `New contract endpoint/RPC "${symbol}" in ${contract.file} is used by apps/web/src ` +
          `but not by apps/mobile/src. Implement mobile parity or add "// desktop-only: <reason (10+ chars)>".`,
      });
    }
  }
  return violations;
}

export interface RuleCInput {
  readonly navigationTabOrderSource: string;
  readonly navigationTabsSource: string;
  readonly kotlinNavigationSource: string;
  readonly appSymbolIosSource: string;
  readonly appSymbolAndroidSource: string;
  readonly podspecSource: string;
  readonly iosIconPngFiles: ReadonlyArray<string>;
}

export function extractNavigationTabs(navigationTabOrderSource: string): ReadonlyArray<string> {
  const tabs: Array<string> = [];
  const arrayMatch = /export\s+const\s+NAVIGATION_TAB_ORDER\s*=\s*\[([\s\S]*?)\]\s*as\s+const/.exec(
    navigationTabOrderSource,
  );
  if (arrayMatch?.[1]) {
    for (const match of arrayMatch[1].matchAll(/["']([A-Za-z0-9_]+)["']/g)) {
      if (match[1]) tabs.push(match[1]);
    }
  }
  const unlistedMatch = /type\s+UnlistedTab\s*=\s*([^;]+);/.exec(navigationTabOrderSource);
  if (unlistedMatch?.[1]) {
    for (const match of unlistedMatch[1].matchAll(/["']([A-Za-z0-9_]+)["']/g)) {
      if (match[1] && !tabs.includes(match[1])) tabs.push(match[1]);
    }
  }
  return tabs;
}

function globMatches(pattern: string, candidate: string): boolean {
  const regex = new RegExp(
    "^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") + "$",
  );
  return regex.test(candidate);
}

/** Rule C: every NavigationTab needs a Kotlin tab arm, a NAVIGATION_TAB_ICONS symbol, and a podspec glob per custom PNG. */
export function checkRuleC(input: RuleCInput): ReadonlyArray<ParityViolation> {
  const violations: Array<ParityViolation> = [];
  const tabs = extractNavigationTabs(input.navigationTabOrderSource);

  const iconPainterBlock =
    /private\s+fun\s+tabIconPainter\([\s\S]*?when\s*\(tab\)\s*\{([\s\S]*?)\}/.exec(
      input.kotlinNavigationSource,
    )?.[1] ?? "";
  const tabTitleBlock =
    /private\s+fun\s+tabTitle\([\s\S]*?when\s*\(tab\)\s*\{([\s\S]*?)\}/.exec(
      input.kotlinNavigationSource,
    )?.[1] ?? "";
  const navIconsBlock =
    /export\s+const\s+NAVIGATION_TAB_ICONS\s*=\s*\{([\s\S]*?)\}/.exec(
      input.navigationTabsSource,
    )?.[1] ?? "";

  for (const tab of tabs) {
    const kotlinArm = new RegExp(`"${escapeRegex(tab)}"\\s*->\\s*R\\.drawable\\.([A-Za-z0-9_]+)`);
    const armMatch = kotlinArm.exec(iconPainterBlock);
    if (!armMatch) {
      violations.push({
        rule: "C",
        file: "apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3WorkspaceNavigationModule.kt",
        symbol: tab,
        message: `NavigationTab "${tab}" is missing an explicit arm in tabIconPainter() (would silently fall back to R.drawable.t3_settings).`,
      });
    } else if (armMatch[1] === "t3_settings") {
      violations.push({
        rule: "C",
        file: "apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3WorkspaceNavigationModule.kt",
        symbol: tab,
        message: `NavigationTab "${tab}" maps to R.drawable.t3_settings instead of a dedicated drawable.`,
      });
    }

    const titleArm = new RegExp(`"${escapeRegex(tab)}"\\s*->`);
    if (!titleArm.test(tabTitleBlock)) {
      violations.push({
        rule: "C",
        file: "apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3WorkspaceNavigationModule.kt",
        symbol: tab,
        message: `NavigationTab "${tab}" is missing an explicit arm in tabTitle().`,
      });
    }

    const iconEntry = new RegExp(`\\b${escapeRegex(tab)}\\s*:\\s*([^,\n]+)`).exec(navIconsBlock);
    if (!iconEntry) {
      violations.push({
        rule: "C",
        file: "apps/mobile/src/features/layout/workspace/navigation-tabs.ts",
        symbol: tab,
        message: `NavigationTab "${tab}" is missing from NAVIGATION_TAB_ICONS.`,
      });
    } else {
      const value = iconEntry[1]!.trim();
      const literalMatch = /^["']([^"']+)["']$/.exec(value);
      if (literalMatch?.[1]) {
        const symbolName = literalMatch[1];
        const symbolKeyPattern = new RegExp(
          `(?:["']${escapeRegex(symbolName)}["']|\\b${escapeRegex(symbolName)}\\b)\\s*:`,
        );
        if (!symbolKeyPattern.test(input.appSymbolAndroidSource)) {
          violations.push({
            rule: "C",
            file: "apps/mobile/src/components/ui/AppSymbol.android.tsx",
            symbol: symbolName,
            message: `NavigationTab "${tab}" uses AppSymbol "${symbolName}" which is not mapped in AppSymbol.android.tsx.`,
          });
        }
      }
    }
  }

  // Verify every custom PNG icon in iOS Resources/Icons is covered by a glob in T3NativeControls.podspec
  const podspecGlobs = [...input.podspecSource.matchAll(/['"](Resources\/Icons\/[^'"]+)['"]/g)]
    .map((m) => m[1]!)
    .filter(Boolean);
  for (const pngRelPath of input.iosIconPngFiles) {
    const normalized = pngRelPath.replace(/\\/g, "/");
    if (!podspecGlobs.some((glob) => globMatches(glob, normalized))) {
      violations.push({
        rule: "C",
        file: "apps/mobile/modules/t3-native-controls/ios/T3NativeControls.podspec",
        symbol: normalized,
        message: `Custom iOS icon "${normalized}" is not matched by any resource_bundles glob in T3NativeControls.podspec.`,
      });
    }
  }

  // Ensure custom non-SF icon names in AppSymbol.tsx are also mapped in AppSymbol.android.tsx
  const customIconsBlock =
    /const\s+CUSTOM_ICONS\s*=\s*\{([\s\S]*?)\};/.exec(input.appSymbolIosSource)?.[1] ?? "";
  for (const match of customIconsBlock.matchAll(/^\s*(?:["']([^"']+)["']|([A-Za-z0-9_]+))\s*:/gm)) {
    const iconName = match[1] ?? match[2];
    if (!iconName) continue;
    const keyPattern = new RegExp(
      `(?:["']${escapeRegex(iconName)}["']|\\b${escapeRegex(iconName)}\\b)\\s*:`,
    );
    if (!keyPattern.test(input.appSymbolAndroidSource)) {
      violations.push({
        rule: "C",
        file: "apps/mobile/src/components/ui/AppSymbol.android.tsx",
        symbol: iconName,
        message: `Custom icon "${iconName}" in AppSymbol.tsx is missing from AppSymbol.android.tsx.`,
      });
    }
  }

  return violations;
}

async function collectSourceFiles(
  root: string,
  relDir: string,
): Promise<ReadonlyArray<{ readonly path: string; readonly content: string }>> {
  const baseDir = NodePath.join(root, relDir);
  if (!NodeFS.existsSync(baseDir)) return [];
  const paths: Array<string> = [];
  const stack = [baseDir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "build" || entry.name === "dist") {
        continue;
      }
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (/\.(?:ts|tsx|mts|cts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        paths.push(fullPath);
      }
    }
  }

  const results: Array<{ readonly path: string; readonly content: string }> = [];
  const pending = paths.values();
  // Bounded so thousands of files do not exhaust the open file limit.
  await Promise.all(
    Array.from({ length: 32 }, async () => {
      for (const fullPath of pending) {
        results.push({
          path: NodePath.relative(root, fullPath).replace(/\\/g, "/"),
          content: await NodeFS.promises.readFile(fullPath, "utf8"),
        });
      }
    }),
  );
  return results;
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function runGit(root: string, args: ReadonlyArray<string>): Promise<string> {
  // GIT_LITERAL_PATHSPECS in the environment would make the index.ts glob match nothing.
  const gitArgs = ["-c", "core.quotePath=false", "--no-literal-pathspecs", ...args];
  const { stdout } = await execFile("git", gitArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

async function listUntrackedFiles(
  root: string,
  pathspecs: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> {
  const output = await runGit(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    ...pathspecs,
  ]);
  return output.split(/\r?\n/).filter(Boolean);
}

async function hasWebChanges(root: string, base: string): Promise<boolean> {
  const [diffFiles, untrackedFiles] = await Promise.all([
    runGit(root, ["diff", "--name-only", "--no-renames", base, "--", "apps/web/src/"]),
    listUntrackedFiles(root, ["apps/web/src/"]),
  ]);
  return diffFiles !== "" || untrackedFiles.length > 0;
}

async function resolveDefaultBase(root: string): Promise<string> {
  const remotes = (await runGit(root, ["remote"])).split(/\r?\n/).filter(Boolean);
  let best: { base: string; ahead: number } | undefined;
  for (const remote of remotes) {
    try {
      const base = (
        await runGit(root, ["merge-base", "HEAD", `refs/remotes/${remote}/main`])
      ).trim();
      const ahead = Number(await runGit(root, ["rev-list", "--count", `${base}..HEAD`]));
      if (!best || ahead < best.ahead) best = { base, ahead };
    } catch {
      // remote without main ref
    }
  }
  return best?.base ?? "HEAD";
}

function moduleSubpathForClientRuntimeIndex(relPath: string): string {
  // packages/client-runtime/src/voice-input/index.ts -> @t3tools/client-runtime/voice-input
  const match = /^packages\/client-runtime\/src\/(.+)\/index\.ts$/.exec(relPath);
  if (match?.[1]) return `@t3tools/client-runtime/${match[1]}`;
  return "@t3tools/client-runtime";
}

const CONTRACT_FILES = [
  "packages/contracts/src/environmentHttp.ts",
  "packages/contracts/src/rpc.ts",
];
const PARITY_PATHSPECS = [":(glob)packages/client-runtime/src/**/index.ts", ...CONTRACT_FILES];

export async function runClientParityCheck(
  root: string,
  baseRef?: string,
): Promise<ReadonlyArray<ParityViolation>> {
  const base = baseRef ?? (await resolveDefaultBase(root));
  const [diffText, untrackedFiles] = await Promise.all([
    runGit(root, ["diff", "-U0", "--no-renames", base, "--", ...PARITY_PATHSPECS]),
    listUntrackedFiles(root, PARITY_PATHSPECS),
  ]);
  const addedLinesByFile = parseAddedLinesByFile(diffText);

  // Treat every line of an untracked file as added.
  for (const file of untrackedFiles) {
    const full = NodePath.join(root, file);
    if (!NodeFS.existsSync(full) || !NodeFS.statSync(full).isFile()) continue;
    const lines = NodeFS.readFileSync(full, "utf8").split(/\r?\n/);
    addedLinesByFile.set(file, new Set(lines.map((_, idx) => idx)));
  }

  // Rule A
  const addedIndexExports: Array<RuleAInput["addedIndexExports"][number]> = [];
  for (const [file, addedLines] of addedLinesByFile) {
    if (!/^packages\/client-runtime\/src\/(?:.+\/)?index\.ts$/.test(file)) continue;
    const full = NodePath.join(root, file);
    if (!NodeFS.existsSync(full)) continue;
    const sourceLines = NodeFS.readFileSync(full, "utf8").split(/\r?\n/);
    const moduleSubpath = moduleSubpathForClientRuntimeIndex(file);
    for (const { symbol, lineIndex } of extractAddedIndexExports(sourceLines, addedLines)) {
      addedIndexExports.push({ file, moduleSubpath, symbol, lineIndex, sourceLines });
    }
  }

  // Rule B
  const contractFiles = CONTRACT_FILES.filter(
    (file) => addedLinesByFile.has(file) && NodeFS.existsSync(NodePath.join(root, file)),
  ).map((file) => ({
    file,
    sourceLines: NodeFS.readFileSync(NodePath.join(root, file), "utf8").split(/\r?\n/),
    addedLineIndices: addedLinesByFile.get(file)!,
  }));
  const webChanged =
    contractFiles.some(
      (c) => extractContractSymbolsFromAddedLines(c.sourceLines, c.addedLineIndices).length > 0,
    ) && (await hasWebChanges(root, base));

  const needsClientFiles = addedIndexExports.length > 0 || webChanged;
  const [webFiles, mobileFiles, clientRuntimeFiles] = await Promise.all([
    needsClientFiles ? collectSourceFiles(root, "apps/web/src") : [],
    needsClientFiles ? collectSourceFiles(root, "apps/mobile/src") : [],
    webChanged ? collectSourceFiles(root, "packages/client-runtime/src") : [],
  ]);
  const ruleAViolations = checkRuleA({ addedIndexExports, webFiles, mobileFiles });
  const ruleBViolations = checkRuleB({
    contractFiles,
    webChanged,
    webFiles,
    mobileFiles,
    clientRuntimeFiles,
  });

  // Rule C (always runs — fast static consistency check on mobile nav tabs & icons)
  const readRel = (rel: string) => NodeFS.readFileSync(NodePath.join(root, rel), "utf8");
  const iosIconsDir = NodePath.join(
    root,
    "apps/mobile/modules/t3-native-controls/ios/Resources/Icons",
  );
  const iosIconPngFiles = NodeFS.existsSync(iosIconsDir)
    ? NodeFS.readdirSync(iosIconsDir)
        .filter((f) => f.endsWith(".png"))
        .map((f) => `Resources/Icons/${f}`)
    : [];

  const ruleCViolations = checkRuleC({
    navigationTabOrderSource: readRel(
      "apps/mobile/src/features/layout/workspace/navigation-tab-order.ts",
    ),
    navigationTabsSource: readRel("apps/mobile/src/features/layout/workspace/navigation-tabs.ts"),
    kotlinNavigationSource: readRel(
      "apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3WorkspaceNavigationModule.kt",
    ),
    appSymbolIosSource: readRel("apps/mobile/src/components/ui/AppSymbol.tsx"),
    appSymbolAndroidSource: readRel("apps/mobile/src/components/ui/AppSymbol.android.tsx"),
    podspecSource: readRel("apps/mobile/modules/t3-native-controls/ios/T3NativeControls.podspec"),
    iosIconPngFiles,
  });

  return [...ruleAViolations, ...ruleBViolations, ...ruleCViolations];
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
  const baseArgIndex = process.argv.indexOf("--base");
  const baseRef = baseArgIndex >= 0 ? process.argv[baseArgIndex + 1] : undefined;
  const violations = await runClientParityCheck(root, baseRef);
  if (violations.length === 0) {
    console.log("check-client-parity: OK");
  } else {
    console.error(`check-client-parity: ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  [Rule ${v.rule}] ${v.file} (${v.symbol}): ${v.message}`);
    }
    process.exitCode = 1;
  }
}
