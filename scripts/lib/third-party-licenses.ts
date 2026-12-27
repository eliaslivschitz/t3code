// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Vite's build plugin runs before an Effect runtime exists.

import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeModule from "node:module";

import type { Plugin } from "vite-plus";

const THIRD_PARTY_LICENSES_FILE_NAME = "third-party-licenses.json";
const SPDX_LICENSE_LIST_VERSION = "v3.28.0";
const SPDX_LICENSE_LIST_REVISION = "c4a7237ec8f4654e867546f9f409749300f1bf4c";
const SPDX_TEMPLATE_DIRECTORY = "third-party-licenses/spdx";

export interface ThirdPartyLicenseEntry {
  readonly bundles: ReadonlyArray<string>;
  readonly kind: "custom" | "package";
  readonly license: string;
  readonly name: string;
  readonly noticeText: string;
  readonly sourceUrl: string | null;
  readonly version: string | null;
}

export interface ThirdPartyLicenseManifest {
  readonly schemaVersion: 1;
  readonly entries: ReadonlyArray<ThirdPartyLicenseEntry>;
}

export interface ThirdPartyLicensePackageManifest {
  readonly bundle: string;
  readonly path: string | URL;
}

export interface ThirdPartyLicensesPluginOptions {
  readonly configFile?: string | URL;
  readonly packageManifests: ReadonlyArray<ThirdPartyLicensePackageManifest>;
  readonly bundleName: string;
}

interface GeneratedNoticeConfigEntry {
  readonly copyrights?: ReadonlyArray<string>;
  readonly licenseId: string;
  readonly preamble?: ReadonlyArray<string>;
}

interface PackageJson {
  readonly bin?: unknown;
  readonly browser?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly exports?: unknown;
  readonly homepage?: unknown;
  readonly license?: unknown;
  readonly licenses?: unknown;
  readonly main?: unknown;
  readonly module?: unknown;
  readonly name?: unknown;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly "react-native"?: unknown;
  readonly repository?: unknown;
  readonly sass?: unknown;
  readonly style?: unknown;
  readonly types?: unknown;
  readonly typings?: unknown;
  readonly version?: unknown;
}

interface CustomNoticeConfigEntry {
  readonly bundles?: ReadonlyArray<string>;
  readonly includeInBundles?: ReadonlyArray<string>;
  readonly license: string;
  readonly name: string;
  readonly generatedNotices?: ReadonlyArray<GeneratedNoticeConfigEntry>;
  readonly noticeFiles?: ReadonlyArray<string>;
  readonly sourceUrl?: string;
  readonly version?: string;
}

interface PackageNoticeOverrideConfigEntry {
  readonly generatedNotices?: ReadonlyArray<GeneratedNoticeConfigEntry>;
  readonly license?: string;
  readonly name?: string;
  readonly noticeFile?: string;
  readonly repositoryUrl?: string;
  readonly sourceUrl?: string;
  readonly version?: string;
}

interface ThirdPartyLicensesConfig {
  readonly customNotices: ReadonlyArray<CustomNoticeConfigEntry>;
  readonly packageOverrides: ReadonlyArray<PackageNoticeOverrideConfigEntry>;
}

interface SpdxLicenseDetails {
  readonly licenseId: string;
  readonly licenseText: string;
}

interface CollectedPackage {
  readonly bundles: Set<string>;
  readonly packageJson: PackageJson;
  readonly packageRoot: string;
}

interface PackageCollection {
  readonly byIdentity: Map<string, CollectedPackage>;
}

const EMPTY_CONFIG: ThirdPartyLicensesConfig = {
  customNotices: [],
  packageOverrides: [],
};

const NOTICE_FILE_PATTERN = /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i;
const NOTICE_TEXT_EXTENSIONS = new Set([
  "",
  ".0bsd",
  ".agpl",
  ".apache2",
  ".bsd",
  ".gpl",
  ".isc",
  ".lgpl",
  ".markdown",
  ".md",
  ".mit",
  ".mpl",
  ".mpl2",
  ".rst",
  ".txt",
  ".unlicense",
]);
const FIRST_PARTY_PACKAGE_PREFIX = "@t3tools/";

const MAX_FILE_SYSTEM_OPERATIONS = 32;
let activeFileSystemOperations = 0;
const waitingFileSystemOperations: Array<() => void> = [];

/** Wrap single operations only: one that waits for another limited one can deadlock. */
async function limitFileSystem<T>(operation: () => Promise<T>): Promise<T> {
  if (activeFileSystemOperations >= MAX_FILE_SYSTEM_OPERATIONS) {
    await new Promise<void>((resolve) => waitingFileSystemOperations.push(resolve));
  } else {
    activeFileSystemOperations += 1;
  }
  try {
    return await operation();
  } finally {
    const next = waitingFileSystemOperations.shift();
    if (next) next();
    else activeFileSystemOperations -= 1;
  }
}

function readText(path: string | URL): Promise<string> {
  return limitFileSystem(() => NodeFSP.readFile(path, "utf8"));
}

function isNoticeTextFile(fileName: string): boolean {
  return (
    NOTICE_FILE_PATTERN.test(fileName) &&
    NOTICE_TEXT_EXTENSIONS.has(NodePath.extname(fileName).toLowerCase())
  );
}

function asPath(value: string | URL): string {
  return value instanceof URL ? NodeURL.fileURLToPath(value) : NodePath.resolve(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(value: Record<string, unknown>, key: string, context: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.trim().length === 0) {
    throw new Error(`${context} must define a non-empty "${key}" string.`);
  }
  return field.trim();
}

function readOptionalString(
  value: Record<string, unknown>,
  key: string,
  context: string,
): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string" || field.trim().length === 0) {
    throw new Error(`${context} must define "${key}" as a non-empty string when present.`);
  }
  return field.trim();
}

function readOptionalStringArray(
  value: Record<string, unknown>,
  key: string,
  context: string,
): ReadonlyArray<string> | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (
    !Array.isArray(field) ||
    field.length === 0 ||
    field.some((entry) => typeof entry !== "string" || entry.trim().length === 0)
  ) {
    throw new Error(`${context} must define "${key}" as a non-empty string array.`);
  }
  return field.map((entry) => (entry as string).trim());
}

function decodeGeneratedNotice(value: unknown, context: string): GeneratedNoticeConfigEntry {
  if (!isRecord(value)) throw new Error(`${context} must be an object.`);
  const copyrights = readOptionalStringArray(value, "copyrights", context);
  const preamble = readOptionalStringArray(value, "preamble", context);
  return {
    licenseId: readRequiredString(value, "licenseId", context),
    ...(copyrights !== undefined ? { copyrights } : {}),
    ...(preamble !== undefined ? { preamble } : {}),
  };
}

function decodeGeneratedNotices(
  value: unknown,
  context: string,
): ReadonlyArray<GeneratedNoticeConfigEntry> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${context} must define "generatedNotices" as a non-empty array.`);
  }
  return value.map((entry, index) =>
    decodeGeneratedNotice(entry, `${context} generated notice at index ${String(index)}`),
  );
}

function decodeCustomNotices(value: unknown): ReadonlyArray<CustomNoticeConfigEntry> {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error('Third-party license config field "customNotices" must be an array.');
  }
  return value.map((entry, index) => {
    const context = `Third-party custom notice at index ${String(index)}`;
    if (!isRecord(entry)) throw new Error(`${context} must be an object.`);
    const version = readOptionalString(entry, "version", context);
    const sourceUrl = readOptionalString(entry, "sourceUrl", context);
    const bundles = readOptionalStringArray(entry, "bundles", context);
    const includeInBundles = readOptionalStringArray(entry, "includeInBundles", context);
    const noticeFile = readOptionalString(entry, "noticeFile", context);
    const noticeFiles = readOptionalStringArray(entry, "noticeFiles", context);
    const generatedNotices = decodeGeneratedNotices(entry.generatedNotices, context);
    const noticeSourceCount =
      Number(noticeFile !== undefined) +
      Number(noticeFiles !== undefined) +
      Number(generatedNotices !== undefined);
    if (noticeSourceCount !== 1) {
      throw new Error(
        `${context} must define exactly one of "noticeFile", "noticeFiles", or "generatedNotices".`,
      );
    }
    return {
      name: readRequiredString(entry, "name", context),
      license: readRequiredString(entry, "license", context),
      ...(noticeFile !== undefined ? { noticeFiles: [noticeFile] } : {}),
      ...(noticeFiles !== undefined ? { noticeFiles } : {}),
      ...(generatedNotices !== undefined ? { generatedNotices } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(sourceUrl !== undefined ? { sourceUrl } : {}),
      ...(bundles !== undefined ? { bundles } : {}),
      ...(includeInBundles !== undefined ? { includeInBundles } : {}),
    };
  });
}

function decodePackageOverrides(value: unknown): ReadonlyArray<PackageNoticeOverrideConfigEntry> {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error('Third-party license config field "packageOverrides" must be an array.');
  }
  return value.map((entry, index) => {
    const context = `Third-party package override at index ${String(index)}`;
    if (!isRecord(entry)) throw new Error(`${context} must be an object.`);
    const name = readOptionalString(entry, "name", context);
    const repositoryUrl = readOptionalString(entry, "repositoryUrl", context);
    if ((name === undefined) === (repositoryUrl === undefined)) {
      throw new Error(`${context} must define exactly one of "name" or "repositoryUrl".`);
    }
    const version = readOptionalString(entry, "version", context);
    const license = readOptionalString(entry, "license", context);
    const noticeFile = readOptionalString(entry, "noticeFile", context);
    const generatedNotice =
      entry.generatedNotice === undefined
        ? undefined
        : decodeGeneratedNotice(entry.generatedNotice, `${context} generated notice`);
    const generatedNotices = decodeGeneratedNotices(entry.generatedNotices, context);
    if (
      Number(noticeFile !== undefined) +
        Number(generatedNotice !== undefined) +
        Number(generatedNotices !== undefined) >
      1
    ) {
      throw new Error(
        `${context} can define only one of "noticeFile", "generatedNotice", or "generatedNotices".`,
      );
    }
    const sourceUrl = readOptionalString(entry, "sourceUrl", context);
    return {
      ...(name !== undefined ? { name } : {}),
      ...(repositoryUrl !== undefined ? { repositoryUrl } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(license !== undefined ? { license } : {}),
      ...(noticeFile !== undefined ? { noticeFile } : {}),
      ...(generatedNotice !== undefined ? { generatedNotices: [generatedNotice] } : {}),
      ...(generatedNotices !== undefined ? { generatedNotices } : {}),
      ...(sourceUrl !== undefined ? { sourceUrl } : {}),
    };
  });
}

async function readConfig(configFile: string | URL | undefined): Promise<{
  readonly config: ThirdPartyLicensesConfig;
  readonly directory: string;
}> {
  if (configFile === undefined) {
    return { config: EMPTY_CONFIG, directory: NodePath.resolve(".") };
  }
  const configPath = asPath(configFile);
  const source = await readText(configPath);
  const decoded = JSON.parse(source) as unknown;
  if (!isRecord(decoded)) throw new Error("Third-party license config must contain an object.");
  return {
    config: {
      customNotices: decodeCustomNotices(decoded.customNotices),
      packageOverrides: decodePackageOverrides(decoded.packageOverrides),
    },
    directory: NodePath.dirname(configPath),
  };
}

function spdxTemplatePath(configDirectory: string, licenseId: string): string {
  return NodePath.join(
    configDirectory,
    SPDX_TEMPLATE_DIRECTORY,
    SPDX_LICENSE_LIST_VERSION,
    `${licenseId}.json`,
  );
}

function decodeSpdxLicenseDetails(value: unknown, expectedLicenseId: string): SpdxLicenseDetails {
  if (
    !isRecord(value) ||
    value.licenseId !== expectedLicenseId ||
    typeof value.licenseText !== "string" ||
    value.licenseText.trim().length === 0
  ) {
    throw new Error(`SPDX returned invalid license details for ${expectedLicenseId}.`);
  }
  return { licenseId: expectedLicenseId, licenseText: value.licenseText.trim() };
}

async function readSpdxLicense(
  configDirectory: string,
  licenseId: string,
): Promise<SpdxLicenseDetails | null> {
  try {
    const source = await readText(spdxTemplatePath(configDirectory, licenseId));
    return decodeSpdxLicenseDetails(JSON.parse(source) as unknown, licenseId);
  } catch (error) {
    const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
    if (code === "ENOENT") return null;
    throw error;
  }
}

async function downloadSpdxLicense(configDirectory: string, licenseId: string): Promise<void> {
  const url = `https://raw.githubusercontent.com/spdx/license-list-data/${SPDX_LICENSE_LIST_REVISION}/json/details/${encodeURIComponent(licenseId)}.json`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Could not download SPDX license ${licenseId}: HTTP ${String(response.status)}.`,
    );
  }
  const details = decodeSpdxLicenseDetails((await response.json()) as unknown, licenseId);
  const templatePath = spdxTemplatePath(configDirectory, licenseId);
  await NodeFSP.mkdir(NodePath.dirname(templatePath), { recursive: true });
  await NodeFSP.writeFile(templatePath, `${JSON.stringify(details, null, 2)}\n`, "utf8");
}

function renderGeneratedNotice(config: GeneratedNoticeConfigEntry, licenseText: string): string {
  const copyrights = config.copyrights ?? [];
  let renderedLicense = licenseText;
  if (copyrights.length > 0) {
    const placeholderPattern = /^Copyright[^\n]*(?:<year>|<copyright holders>|<owner>)[^\n]*$/m;
    if (placeholderPattern.test(renderedLicense)) {
      renderedLicense = renderedLicense.replace(placeholderPattern, copyrights.join("\n"));
    } else if (config.licenseId === "ISC") {
      renderedLicense = renderedLicense.replace(
        /^(?:Copyright[^\n]*\n)+/m,
        `${copyrights.join("\n")}\n`,
      );
    } else {
      renderedLicense = `${copyrights.join("\n")}\n\n${renderedLicense}`;
    }
  }
  return [...(config.preamble ?? []), renderedLicense].join("\n\n").trim();
}

async function generatedNoticeText(
  configs: ReadonlyArray<GeneratedNoticeConfigEntry>,
  configDirectory: string,
): Promise<string> {
  const sections = await Promise.all(
    configs.map(async (config) => {
      const details = await readSpdxLicense(configDirectory, config.licenseId);
      if (!details) {
        throw new Error(
          `SPDX license template ${config.licenseId} is missing. Run \`vp run licenses:sync\` and commit ${SPDX_TEMPLATE_DIRECTORY}.`,
        );
      }
      return renderGeneratedNotice(config, details.licenseText);
    }),
  );
  return sections.join("\n\n---\n\n");
}

function configuredGeneratedNotices(
  config: ThirdPartyLicensesConfig,
): ReadonlyArray<GeneratedNoticeConfigEntry> {
  return [
    ...config.customNotices.flatMap((notice) => notice.generatedNotices ?? []),
    ...config.packageOverrides.flatMap((override) => override.generatedNotices ?? []),
  ];
}

async function syncConfiguredGeneratedNotices(
  config: ThirdPartyLicensesConfig,
  directory: string,
): Promise<void> {
  const licenseIds = [
    ...new Set(configuredGeneratedNotices(config).map((notice) => notice.licenseId)),
  ].sort((left, right) => left.localeCompare(right));
  await Promise.all(
    licenseIds.map(async (licenseId) => {
      if (!(await readSpdxLicense(directory, licenseId))) {
        await downloadSpdxLicense(directory, licenseId);
      }
    }),
  );
}

export async function syncThirdPartyLicenseNotices(configFile: string | URL): Promise<void> {
  const { config, directory } = await readConfig(configFile);
  await syncConfiguredGeneratedNotices(config, directory);
}

async function readPackageJson(packageJsonPath: string): Promise<PackageJson> {
  const source = await readText(packageJsonPath);
  const value = JSON.parse(source) as unknown;
  if (!isRecord(value)) throw new Error(`Package manifest is not an object: ${packageJsonPath}`);
  return value as PackageJson;
}

function packageIdentity(packageJson: PackageJson, packageRoot: string): string {
  const name =
    typeof packageJson.name === "string" ? packageJson.name : NodePath.basename(packageRoot);
  const version = typeof packageJson.version === "string" ? packageJson.version : "unknown";
  return `${name}@${version}`;
}

interface ResolvedPackage {
  readonly packageJson: PackageJson;
  readonly packageRoot: string;
}

type PackageReader = (directory: string) => Promise<ResolvedPackage | null>;

function memoizeByPath<T>(load: (path: string) => Promise<T>): (path: string) => Promise<T> {
  const results = new Map<string, Promise<T>>();
  return (path) => {
    let result = results.get(path);
    if (!result) {
      result = load(path);
      results.set(path, result);
    }
    return result;
  };
}

function createPackageReader(): PackageReader {
  const readPackage: PackageReader = memoizeByPath(async (directory) => {
    try {
      const packageRoot = await limitFileSystem(() => NodeFSP.realpath(directory));
      if (packageRoot !== directory) return await readPackage(packageRoot);
      const packageJson = await readPackageJson(NodePath.join(packageRoot, "package.json"));
      return { packageJson, packageRoot };
    } catch (error) {
      const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
  });
  return readPackage;
}

async function findPackageRoot(
  directory: string,
  readPackage: PackageReader,
  expectedName?: string,
): Promise<ResolvedPackage | null> {
  let current = directory;
  const root = NodePath.parse(current).root;

  while (current !== root) {
    const found = await readPackage(current);
    if (
      found &&
      (expectedName !== undefined
        ? found.packageJson.name === expectedName
        : typeof found.packageJson.name === "string" &&
          typeof found.packageJson.version === "string")
    ) {
      return found;
    }
    current = NodePath.dirname(current);
  }
  return null;
}

async function resolveWithNode(
  dependencyName: string,
  fromPackageJsonPath: string,
  readPackage: PackageReader,
): Promise<ResolvedPackage | null> {
  const requireFromPackage = NodeModule.createRequire(fromPackageJsonPath);
  for (const candidate of [`${dependencyName}/package.json`, dependencyName]) {
    try {
      const resolved = requireFromPackage.resolve(candidate);
      if (!NodePath.isAbsolute(resolved)) continue;
      const found = await findPackageRoot(NodePath.dirname(resolved), readPackage, dependencyName);
      if (found) return found;
    } catch (error) {
      const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
      if (code !== "MODULE_NOT_FOUND" && code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    }
  }
  return null;
}

/** Without `exports`, or when they list it unchanged, Node resolves `<name>/package.json` to this very file. */
function exportsOwnManifest({ exports }: PackageJson): boolean {
  return (
    exports === undefined ||
    exports === null ||
    (isRecord(exports) && exports["./package.json"] === "./package.json")
  );
}

function isFirstPartyPackage(packageJson: PackageJson): boolean {
  return (
    typeof packageJson.name === "string" && packageJson.name.startsWith(FIRST_PARTY_PACKAGE_PREFIX)
  );
}

function dependencyNames(packageJson: PackageJson): ReadonlyArray<string> {
  return [
    ...new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.optionalDependencies ?? {}),
    ]),
  ].sort((left, right) => left.localeCompare(right));
}

interface ExportTarget {
  readonly path: string;
  readonly underTypesCondition: boolean;
}

function exportTargets(value: unknown, underTypesCondition = false): ReadonlyArray<ExportTarget> {
  if (typeof value === "string") return [{ path: value, underTypesCondition }];
  if (Array.isArray(value))
    return value.flatMap((item) => exportTargets(item, underTypesCondition));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    exportTargets(item, underTypesCondition || key.startsWith("types") || key === "typings"),
  );
}

function isTypeDeclaration(target: ExportTarget): boolean {
  return (
    target.underTypesCondition ||
    /\.d\.[cm]?ts$/u.test(target.path) ||
    target.path === "./package.json"
  );
}

function isDeclared(value: unknown): boolean {
  if (typeof value === "string") return value.trim() !== "";
  return value !== null && typeof value === "object" && Object.keys(value).length > 0;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await limitFileSystem(() => NodeFSP.access(path));
    return true;
  } catch {
    return false;
  }
}

/** Type declarations plus no JS entry mean nothing ships; a types name/condition alone does not prove that. */
async function isTypeOnlyPackage(packageJson: PackageJson, packageRoot: string): Promise<boolean> {
  const targets = exportTargets(packageJson.exports);
  const declaresTypes =
    isDeclared(packageJson.types) ||
    isDeclared(packageJson.typings) ||
    targets.some(isTypeDeclaration);
  if (!declaresTypes) return false;
  const entries = [
    packageJson.main,
    packageJson.module,
    packageJson.browser,
    packageJson["react-native"],
    packageJson.bin,
    packageJson.style,
    packageJson.sass,
  ];
  if (entries.some(isDeclared) || targets.some((target) => !isTypeDeclaration(target))) {
    return false;
  }
  // Without `exports`, Node still loads the package's index file, an empty `main` included.
  if (packageJson.exports !== undefined && packageJson.exports !== null) return true;
  for (const indexFile of ["index.js", "index.json", "index.node"]) {
    if (await fileExists(NodePath.join(packageRoot, indexFile))) return false;
  }
  return true;
}

async function collectProductionDependencyPackages(
  packageManifests: ReadonlyArray<ThirdPartyLicensePackageManifest>,
  readPackage: PackageReader,
): Promise<PackageCollection> {
  const collection: PackageCollection = {
    byIdentity: new Map(),
  };
  const resolvedDependencies = new Map<string, ReadonlyArray<ResolvedPackage>>();
  const directoryExists = memoizeByPath(fileExists);
  const nodeResolutions = new Map<string, ReturnType<typeof resolveWithNode>>();

  const existingSearchPaths = async (packageJsonPath: string): Promise<ReadonlyArray<string>> => {
    const { resolve } = NodeModule.createRequire(packageJsonPath);
    // Every bare specifier shares these paths, except a builtin's name, which has none.
    const searchPaths = resolve.paths("package/package.json") ?? [];
    const exists = await Promise.all(searchPaths.map(directoryExists));
    return searchPaths.filter((_, index) => exists[index]);
  };

  const resolveDependency = async (
    name: string,
    packageJsonPath: string,
    searchPaths: ReadonlyArray<string>,
  ): Promise<ResolvedPackage | null> => {
    for (const searchPath of searchPaths) {
      const found = await readPackage(NodePath.join(searchPath, name));
      if (!found) continue;
      const matches = found.packageJson.name === name;
      if (matches && exportsOwnManifest(found.packageJson)) return found;
      // What Node resolves inside a package does not depend on who asks, so ask once per package.
      const key = `${found.packageRoot}\0${name}`;
      let resolution = nodeResolutions.get(key);
      if (!resolution) {
        resolution = resolveWithNode(name, packageJsonPath, readPackage);
        nodeResolutions.set(key, resolution);
      }
      const resolved = await resolution;
      if (resolved) return resolved;
      if (matches) return found;
    }
    return null;
  };

  // Keyed by manifest path, because two root manifests can share a directory.
  const resolveTree = async (packageJsonPath: string, packageJson: PackageJson): Promise<void> => {
    if (resolvedDependencies.has(packageJsonPath)) return;
    resolvedDependencies.set(packageJsonPath, []);
    const names = dependencyNames(packageJson);
    if (names.length === 0) return;
    const searchPaths = await existingSearchPaths(packageJsonPath);
    const resolutions = await Promise.all(
      names.map((name) => resolveDependency(name, packageJsonPath, searchPaths)),
    );
    const dependencies = resolutions.filter((resolved) => resolved !== null);
    resolvedDependencies.set(packageJsonPath, dependencies);
    await Promise.all(
      dependencies.map((dependency) =>
        resolveTree(NodePath.join(dependency.packageRoot, "package.json"), dependency.packageJson),
      ),
    );
  };

  // The first package visited wins for shared identities, so collecting stays in dependency order.
  const visited = new Set<string>();
  const collect = async (packageJsonPath: string, bundle: string): Promise<void> => {
    for (const resolved of resolvedDependencies.get(packageJsonPath) ?? []) {
      const visitKey = `${bundle}:${resolved.packageRoot}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);

      // Type-only packages ship nothing, but what they depend on may, so the walk goes on below.
      if (
        !isFirstPartyPackage(resolved.packageJson) &&
        !(await isTypeOnlyPackage(resolved.packageJson, resolved.packageRoot))
      ) {
        const identity = packageIdentity(resolved.packageJson, resolved.packageRoot);
        const existing = collection.byIdentity.get(identity);
        if (existing) {
          existing.bundles.add(bundle);
        } else {
          collection.byIdentity.set(identity, {
            bundles: new Set([bundle]),
            packageJson: resolved.packageJson,
            packageRoot: resolved.packageRoot,
          });
        }
      }

      await collect(NodePath.join(resolved.packageRoot, "package.json"), bundle);
    }
  };

  await Promise.all(
    packageManifests.map(async (manifest) => {
      const path = asPath(manifest.path);
      await resolveTree(path, await readPackageJson(path));
    }),
  );
  for (const manifest of packageManifests) {
    await collect(asPath(manifest.path), manifest.bundle);
  }
  return collection;
}

function moduleFilePath(moduleId: string): string | null {
  if (moduleId.startsWith("\0") || moduleId.includes("\0")) return null;
  const withoutQuery = moduleId.split(/[?#]/, 1)[0] ?? moduleId;
  const viteFilePath = withoutQuery.startsWith("/@fs/")
    ? withoutQuery.slice("/@fs/".length)
    : withoutQuery;
  const filePath = withoutQuery.startsWith("file:")
    ? NodeURL.fileURLToPath(withoutQuery)
    : /^[A-Za-z]:[\\/]/.test(viteFilePath)
      ? viteFilePath
      : NodePath.resolve("/", viteFilePath);
  const normalized = filePath.replaceAll("\\", "/");
  return normalized.includes("/node_modules/") ? filePath : null;
}

async function addBundledModulePackages(
  collection: PackageCollection,
  moduleIds: ReadonlyArray<string>,
  bundle: string,
  readPackage: PackageReader,
): Promise<void> {
  // Resolve symlinks before grouping: neighbouring links can point into different packages.
  const directories = await Promise.all(
    moduleIds.map(async (moduleId) => {
      const filePath = moduleFilePath(moduleId);
      if (!filePath) return null;
      try {
        return NodePath.dirname(await limitFileSystem(() => NodeFSP.realpath(filePath)));
      } catch (error) {
        const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
        if (code === "ENOENT" || code === "ENOTDIR") return null;
        throw error;
      }
    }),
  );
  const packages = await Promise.all(
    [...new Set(directories)].map((directory) =>
      directory === null ? null : findPackageRoot(directory, readPackage),
    ),
  );
  for (const found of packages) {
    if (!found || isFirstPartyPackage(found.packageJson)) continue;
    const identity = packageIdentity(found.packageJson, found.packageRoot);
    const existing = collection.byIdentity.get(identity);
    if (existing) {
      existing.bundles.add(bundle);
    } else {
      collection.byIdentity.set(identity, {
        bundles: new Set([bundle]),
        packageJson: found.packageJson,
        packageRoot: found.packageRoot,
      });
    }
  }
}

function normalizeLicense(packageJson: PackageJson): string | null {
  if (typeof packageJson.license === "string" && packageJson.license.trim().length > 0) {
    return packageJson.license.trim();
  }
  if (isRecord(packageJson.license) && typeof packageJson.license.type === "string") {
    return packageJson.license.type.trim() || null;
  }
  const declaredLicenses = Array.isArray(packageJson.license)
    ? packageJson.license
    : packageJson.licenses;
  if (Array.isArray(declaredLicenses)) {
    const licenses = declaredLicenses
      .map((entry) => {
        if (typeof entry === "string") return entry.trim();
        if (isRecord(entry) && typeof entry.type === "string") return entry.type.trim();
        return "";
      })
      .filter((entry) => entry.length > 0);
    if (licenses.length > 0) return licenses.join(" OR ");
  }
  return null;
}

function normalizeRepositoryUrl(value: unknown): string | null {
  const raw =
    typeof value === "string"
      ? value
      : isRecord(value) && typeof value.url === "string"
        ? value.url
        : null;
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("github:")) return `https://github.com/${trimmed.slice(7)}`;
  const normalized = trimmed
    .replace(/^git\+ssh:\/\/git@github\.com\//, "https://github.com/")
    .replace(/^git\+/, "")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/^ssh:\/\/(?:git@)?github\.com\//, "https://github.com/")
    .replace(/^git:\/\/github\.com\//, "https://github.com/")
    .replace(/#.*$/, "")
    .replace(/\.git$/, "");
  if (/^[\w.-]+\/[\w.-]+$/.test(normalized)) return `https://github.com/${normalized}`;
  return normalized;
}

function packageSourceUrl(packageJson: PackageJson): string | null {
  if (typeof packageJson.homepage === "string" && packageJson.homepage.trim().length > 0) {
    return packageJson.homepage.trim();
  }
  return normalizeRepositoryUrl(packageJson.repository);
}

type NoticeReader = (packageRoot: string) => Promise<string | null>;

async function readPackageNoticeText(packageRoot: string): Promise<string | null> {
  const noticeFiles: string[] = [];
  const collectNoticeFiles = async (directory: string, depth: number): Promise<void> => {
    const entries = await limitFileSystem(() =>
      NodeFSP.readdir(NodePath.join(packageRoot, directory), { withFileTypes: true }),
    );
    const isLicenseDirectory = NodePath.basename(directory).toLowerCase() === "licenses";
    const subdirectories: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (depth > 0 && entry.name !== "node_modules" && entry.name !== ".git") {
          subdirectories.push(NodePath.join(directory, entry.name));
        }
      } else if (
        entry.isFile() &&
        (isNoticeTextFile(entry.name) ||
          (isLicenseDirectory &&
            NOTICE_TEXT_EXTENSIONS.has(NodePath.extname(entry.name).toLowerCase())))
      ) {
        noticeFiles.push(NodePath.join(directory, entry.name));
      }
    }
    await Promise.all(
      subdirectories.map((subdirectory) => collectNoticeFiles(subdirectory, depth - 1)),
    );
  };
  await collectNoticeFiles("", 3);
  noticeFiles.sort((left, right) => left.localeCompare(right));

  const contents = await Promise.all(
    noticeFiles.map(async (fileName) =>
      (await readText(NodePath.join(packageRoot, fileName))).trim(),
    ),
  );
  const sections = noticeFiles.flatMap((fileName, index) => {
    const text = contents[index];
    if (!text) return [];
    return [noticeFiles.length === 1 ? text : `${fileName}\n\n${text}`];
  });
  return sections.length > 0 ? sections.join("\n\n---\n\n") : null;
}

function repositoryNoticeKey(packageJson: PackageJson, license: string): string | null {
  const repositoryUrl = normalizeRepositoryUrl(packageJson.repository);
  return repositoryUrl ? `${repositoryUrl.toLowerCase()}\n${license.toLowerCase()}` : null;
}

async function findRepositoryNotice(
  collection: PackageCollection,
  key: string,
  readNoticeText: NoticeReader,
): Promise<string | null> {
  for (const { packageJson, packageRoot } of collection.byIdentity.values()) {
    const license = normalizeLicense(packageJson);
    if (!license || repositoryNoticeKey(packageJson, license) !== key) continue;
    const noticeText = await readNoticeText(packageRoot);
    if (noticeText) return noticeText;
  }
  return null;
}

function findPackageOverride(
  overrides: ReadonlyArray<PackageNoticeOverrideConfigEntry>,
  name: string,
  version: string,
  packageJson: PackageJson,
): PackageNoticeOverrideConfigEntry | undefined {
  const repositoryUrl = normalizeRepositoryUrl(packageJson.repository)?.toLowerCase();
  const matchesRepository = (override: PackageNoticeOverrideConfigEntry) =>
    repositoryUrl !== undefined &&
    override.repositoryUrl !== undefined &&
    normalizeRepositoryUrl(override.repositoryUrl)?.toLowerCase() === repositoryUrl;
  return (
    overrides.find((override) => override.name === name && override.version === version) ??
    overrides.find((override) => override.name === name && override.version === undefined) ??
    overrides.find((override) => matchesRepository(override) && override.version === version) ??
    overrides.find((override) => matchesRepository(override) && override.version === undefined)
  );
}

async function packageEntry(
  collected: CollectedPackage,
  config: ThirdPartyLicensesConfig,
  configDirectory: string,
  readNoticeText: NoticeReader,
  collection: PackageCollection,
): Promise<ThirdPartyLicenseEntry> {
  const name =
    typeof collected.packageJson.name === "string"
      ? collected.packageJson.name
      : NodePath.basename(collected.packageRoot);
  const version =
    typeof collected.packageJson.version === "string" ? collected.packageJson.version : "unknown";
  const override = findPackageOverride(
    config.packageOverrides,
    name,
    version,
    collected.packageJson,
  );
  const license = override?.license ?? normalizeLicense(collected.packageJson);
  if (!license || /^(?:unlicensed|proprietary)$/i.test(license)) {
    throw new Error(
      `${name}@${version} does not declare a distributable license. Add a package override in the third-party license config if the package publishes its notice elsewhere.`,
    );
  }

  const repositoryKey = repositoryNoticeKey(collected.packageJson, license);
  const noticeText = override?.generatedNotices
    ? await generatedNoticeText(override.generatedNotices, configDirectory)
    : override?.noticeFile
      ? (await readText(NodePath.resolve(configDirectory, override.noticeFile))).trim()
      : ((await readNoticeText(collected.packageRoot)) ??
        (repositoryKey
          ? await findRepositoryNotice(collection, repositoryKey, readNoticeText)
          : null));
  if (!noticeText) {
    throw new Error(
      `${name}@${version} does not include a license or notice file. Add a package override with "noticeFile" or "generatedNotice" in the third-party license config.`,
    );
  }

  return {
    bundles: [...collected.bundles].sort((left, right) => left.localeCompare(right)),
    kind: "package",
    license,
    name,
    noticeText,
    sourceUrl: override?.sourceUrl ?? packageSourceUrl(collected.packageJson),
    version,
  };
}

async function customEntries(
  config: ThirdPartyLicensesConfig,
  configDirectory: string,
  includedBundles: ReadonlySet<string>,
): Promise<ReadonlyArray<ThirdPartyLicenseEntry>> {
  const deviceToolVersions: unknown = JSON.parse(
    await readText(
      new URL("../../apps/server/src/device/deviceToolVersions.json", import.meta.url),
    ),
  );
  if (!isRecord(deviceToolVersions)) throw new Error("Device tool versions must be an object.");
  const entries = await Promise.all(
    config.customNotices
      .filter(
        (notice) =>
          (notice.includeInBundles ?? notice.bundles) === undefined ||
          (notice.includeInBundles ?? notice.bundles)?.some((bundle) =>
            includedBundles.has(bundle),
          ),
      )
      .map(async (notice) => {
        const noticeText = notice.generatedNotices
          ? await generatedNoticeText(notice.generatedNotices, configDirectory)
          : (
              await Promise.all(
                notice.noticeFiles!.map(async (noticeFile) => {
                  const contents = (
                    await readText(NodePath.resolve(configDirectory, noticeFile))
                  ).trim();
                  if (contents.length === 0) {
                    throw new Error(`Custom third-party notice "${notice.name}" is empty.`);
                  }
                  return contents;
                }),
              )
            ).join("\n\n---\n\n");
        if (noticeText.length === 0) {
          throw new Error(`Custom third-party notice "${notice.name}" is empty.`);
        }
        return {
          bundles: [...(notice.bundles ?? ["assets"])].sort((left, right) =>
            left.localeCompare(right),
          ),
          kind: "custom" as const,
          license: notice.license,
          name: notice.name,
          noticeText,
          sourceUrl: notice.sourceUrl ?? null,
          version:
            readOptionalString(deviceToolVersions, notice.name, "Device tool versions") ??
            notice.version ??
            null,
        };
      }),
  );
  return entries;
}

function entrySort(left: ThirdPartyLicenseEntry, right: ThirdPartyLicenseEntry): number {
  return (
    left.name.localeCompare(right.name) ||
    (left.version ?? "").localeCompare(right.version ?? "") ||
    left.kind.localeCompare(right.kind)
  );
}

function assertUniqueEntries(entries: ReadonlyArray<ThirdPartyLicenseEntry>): void {
  const identities = new Set<string>();
  for (const entry of entries) {
    const identity = JSON.stringify([entry.kind, entry.name, entry.version]);
    if (identities.has(identity)) {
      throw new Error(
        `Third-party license generation found a duplicate ${entry.kind} notice for ${entry.name}${entry.version ? `@${entry.version}` : ""}.`,
      );
    }
    identities.add(identity);
  }
}

export async function generateThirdPartyLicenseManifest(input: {
  readonly configFile?: string | URL;
  readonly packageManifests: ReadonlyArray<ThirdPartyLicensePackageManifest>;
  readonly bundledModuleIds?: ReadonlyArray<string>;
  readonly bundleName?: string;
}): Promise<ThirdPartyLicenseManifest> {
  const readPackage = createPackageReader();
  const [{ config, directory }, collection] = await Promise.all([
    readConfig(input.configFile),
    collectProductionDependencyPackages(input.packageManifests, readPackage),
  ]);
  if (input.bundledModuleIds && input.bundleName) {
    await addBundledModulePackages(
      collection,
      input.bundledModuleIds,
      input.bundleName,
      readPackage,
    );
  }

  const readNoticeText = memoizeByPath(readPackageNoticeText);
  const packageEntryResults = await Promise.allSettled(
    [...collection.byIdentity.values()].map((collected) =>
      packageEntry(collected, config, directory, readNoticeText, collection),
    ),
  );
  const failures = packageEntryResults.flatMap((result) =>
    result.status === "rejected"
      ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
      : [],
  );
  if (failures.length > 0) {
    throw new Error(
      `Third-party license generation found ${String(failures.length)} invalid package notice${failures.length === 1 ? "" : "s"}:\n${failures.map((failure) => `- ${failure}`).join("\n")}`,
    );
  }
  const packageEntries = packageEntryResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  const includedBundles = new Set(input.packageManifests.map((manifest) => manifest.bundle));
  if (input.bundleName) includedBundles.add(input.bundleName);
  const manualEntries = await customEntries(config, directory, includedBundles);
  const entries = [...packageEntries, ...manualEntries].sort(entrySort);
  assertUniqueEntries(entries);
  return {
    schemaVersion: 1,
    entries,
  };
}

function moduleIdsFromBundle(bundle: unknown): ReadonlyArray<string> {
  const ids = new Set<string>();
  if (!isRecord(bundle)) return [];
  for (const output of Object.values(bundle)) {
    if (!isRecord(output) || output.type !== "chunk" || !isRecord(output.modules)) continue;
    for (const id of Object.keys(output.modules)) ids.add(id);
  }
  return [...ids];
}

function serializeManifest(manifest: ThirdPartyLicenseManifest): string {
  return `${JSON.stringify(manifest)}\n`;
}

export function thirdPartyLicensesPlugin(options: ThirdPartyLicensesPluginOptions): Plugin {
  return {
    name: "t3code:third-party-licenses",
    configureServer(server) {
      let manifestPromise: Promise<ThirdPartyLicenseManifest> | null = null;
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?", 1)[0] !== `/${THIRD_PARTY_LICENSES_FILE_NAME}`) {
          next();
          return;
        }
        manifestPromise ??= generateThirdPartyLicenseManifest({
          packageManifests: options.packageManifests,
          bundleName: options.bundleName,
          ...(options.configFile !== undefined ? { configFile: options.configFile } : {}),
        }).catch((error: unknown) => {
          manifestPromise = null;
          throw error;
        });
        void manifestPromise.then(
          (manifest) => {
            response.statusCode = 200;
            response.setHeader("Content-Type", "application/json; charset=utf-8");
            response.setHeader("Cache-Control", "no-store");
            response.end(serializeManifest(manifest));
          },
          (error: unknown) => {
            next(error instanceof Error ? error : new Error(String(error)));
          },
        );
      });
    },
    async generateBundle(_outputOptions, bundle) {
      const manifest = await generateThirdPartyLicenseManifest({
        packageManifests: options.packageManifests,
        bundledModuleIds: moduleIdsFromBundle(bundle),
        bundleName: options.bundleName,
        ...(options.configFile !== undefined ? { configFile: options.configFile } : {}),
      });
      this.emitFile({
        type: "asset",
        fileName: THIRD_PARTY_LICENSES_FILE_NAME,
        source: serializeManifest(manifest),
      });
    },
  };
}
