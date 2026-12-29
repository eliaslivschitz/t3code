// Which way a changed file travels to each device. The Android release planner, its watcher,
// check:changed and `vp run update-route` all ask here, so no feature has a route of its own.
// docs/operations/update-route.md has the routes, their rules and the exceptions.
import { ownersOf, readWorkspace } from "../../.github/scripts/ci-changes.cjs";

export type AndroidVariant = "plus" | "lite";

/**
 * What a file becomes in an Android app. "native" is what to expect, not the decision: the release
 * planner measures the fingerprint of the new build, and that decides between an APK and an update.
 * Only a native file that the fingerprint leaves out is an APK by its rule.
 */
export type PhonePart = "none" | "bundle" | "native" | "unknown";

interface UpdateRoute {
  readonly plus: PhonePart;
  readonly lite: PhonePart;
  /** "unknown" is for files that every build can read, such as the lockfile. */
  readonly server: boolean | "unknown";
  readonly desktop: boolean | "unknown";
}

type VariantParts = Readonly<Record<AndroidVariant, PhonePart>>;

// Sources of a page that is committed as one file. They travel as the page does, once it is rebuilt.
const PAGE_SOURCES: ReadonlyArray<readonly [files: RegExp, page: string]> = [
  // The rest of the studio is also in the phone app itself, for dictation and its list of canvases.
  [
    /^packages\/sound-studio\/src\/(features\/(?!dictation)|agent)/,
    "packages/shared/assets/sound-studio.html",
  ],
  [/^scripts\/openwa\//, "packages/shared/assets/openwa-personal.html"],
];

// Tests, tool settings, and scripts that no build of an app imports. The root manifest changes a
// build only together with the lockfile.
const REACHES_NOTHING =
  /\.test\.[cm]?[jt]sx?$|^\.(?!pnpmfile)|^(package\.json|knip\.jsonc|t3\.json|vite\.i18n-audit\.config\.ts)$|^packaging\/|^scripts\/(?!lib\/)|^scripts\/lib\/(android-|update-route\.)/;

// The first match decides. A file that no rule names goes by the package it belongs to.
const PHONE_RULES: ReadonlyArray<readonly [files: RegExp, part: PhonePart | VariantParts]> = [
  // Metro reads neither the workspace's Vite settings nor the skills.
  [/^(vite\.config\.ts$|skills\/)/, "none"],
  [/^apps\/mobile\/(.+\/)?(ios\/|[^/]+\.(xcframework\/|podspec$))/, "none"],
  [/^apps\/mobile\/(modules\/[^/]+\/tests|native\/[^/]+\/src\/test)\//, "none"],
  // The halves of shared packages that only a server imports.
  [/^packages\/(provider|source-control|issue-tracker)-[^/]+\/src\/server\//, "none"],
  [/^packages\/(effect-acp|provider-acp|provider-testing|source-control-testing)\//, "none"],
  [/^packages\/source-control-github\/(schema|scripts)\//, "none"],
  // Expo writes these into the native project.
  [/^apps\/mobile\/(app\.config\.ts|fingerprint\.config\.js|clerk-theme\.json)$/, "native"],
  [/^apps\/mobile\/plugins\//, "native"],
  [/^apps\/mobile\/assets\/android-.+-plus\.png$/, { plus: "native", lite: "none" }],
  [/^apps\/mobile\/assets\/android-.+-lite\.png$/, { plus: "none", lite: "native" }],
  [/^apps\/mobile\/assets\/android-/, "none"],
  [/^apps\/mobile\/generated-uniwind-default-theme-variables\.json$/, "native"],
  [/^scripts\/lib\/(brand-assets|public-config)\.ts$/, "native"],
  // Kotlin, Java, C++ and what is packed into the APK beside them.
  [/^apps\/mobile\/native\/t3plus-android-control\//, { plus: "native", lite: "none" }],
  [/^apps\/mobile\/native\/lite-update\//, { plus: "none", lite: "native" }],
  [/^apps\/mobile\/native\//, "native"],
  // plugins/withLiteWithoutCamera.cjs
  [
    /^apps\/mobile\/modules\/t3-(camera|image-gen)\/(android\/|expo-module\.config\.json$)/,
    { plus: "native", lite: "none" },
  ],
  [
    /^apps\/mobile\/modules\/[^/]+\/((android|cpp|nitrogen|Vendor)\/|expo-module\.config\.json$)/,
    "native",
  ],
  [/^native\/libghostty-vt\/include\//, "native"],
  // The app's own studio screen has this page in the bundle, and pack-plus-update.ts adds it beside
  // the bundle for the native window. T3 Lite has no studio.
  [/^packages\/shared\/assets\/sound-studio\.html$/, { plus: "bundle", lite: "none" }],
  // Built from the same source, for dictation on the phone itself, which both apps have.
  [/^packages\/shared\/assets\/sound-dictation\.html$/, "bundle"],
  // metro.config.js writes parts of the bundle with these.
  [/^apps\/mobile\/scripts\/generate-device-stream\.mts$/, "bundle"],
  [/^scripts\/lib\/(build-commit|third-party-licenses)\.ts$/, "bundle"],
  [/^apps\/server\/src\/device\/deviceToolVersions\.json$/, "bundle"],
  [/^apps\/mobile\/(scripts\/|vite\.config\.ts$|eas\.json$|[^/]+\.(md|yml)$)/, "none"],
  [/^(scripts|native)\//, "none"],
];

// The page of the phone app that shows a file. A feature folder that is not here names its own page.
const PHONE_PAGES: ReadonlyArray<readonly [files: RegExp, page: string]> = [
  [
    /^apps\/mobile\/src\/features\/(diffs|home|hooks|image-gen|prompt-links|read-aloud|sharing|top-git|voice-input)\//,
    "threads",
  ],
  [/^packages\/(sound-studio\/|shared\/assets\/sound-dictation\.html$)/, "threads"],
  [/^apps\/mobile\/src\/features\/(archive|cloud|connection|diagnostics)\//, "settings"],
  [/^packages\/thread-graph-dom\//, "threads"],
  [/^packages\/project-dashboard-dom\//, "projects"],
  [/^packages\/shared\/assets\/openwa-personal\.html$/, "whatsapp"],
  [/^packages\/(client-runtime\/src\/studio\/|shared\/assets\/sound-studio\.html$)/, "studio"],
];

/** Native by rule, but the fingerprint covers what these files produce and not the files. */
export const MEASURED_BY_RESULT =
  /^scripts\/|^apps\/mobile\/(app\.config\.ts$|fingerprint\.config\.js$|plugins\/|modules\/[^/]+\/expo-module\.config\.json$)/;

const packages = readWorkspace();
const roots = new Map(packages.map((pkg) => [pkg.dir, pkg]));

function withDependencies(...apps: ReadonlyArray<string>): ReadonlySet<string> {
  const dependencies = new Map(packages.map((pkg) => [pkg.name, pkg.deps]));
  const found = new Set(apps);
  // A Set also visits what is added to it during the loop.
  for (const name of found) for (const dep of dependencies.get(name) ?? []) found.add(dep);
  return found;
}

const phonePackages = withDependencies("@t3tools/mobile");
// Both the server and the desktop app serve the web app.
const serverPackages = withDependencies("t3", "@t3tools/web");
const desktopPackages = withDependencies("@t3tools/desktop", "t3", "@t3tools/web");

/** The committed page that a page's source is built into, or the file itself. */
const travelsAs = (source: string) =>
  PAGE_SOURCES.find(([files]) => files.test(source))?.[1] ?? source;

export function updateRoute(file: string): UpdateRoute {
  const source = file.replaceAll("\\", "/");
  const path = travelsAs(source);
  if (REACHES_NOTHING.test(source) && path === source) {
    return { plus: "none", lite: "none", server: false, desktop: false };
  }
  // CI runs everything for a changed manifest. Here it counts for the apps that use the package.
  const manifestOwner = roots.get(path.replace(/\/package\.json$/, ""));
  const owners = manifestOwner ? [manifestOwner.name] : ownersOf(path, roots);
  const reaches = (app: ReadonlySet<string>) =>
    owners === null ? "unknown" : owners.some((name) => app.has(name));
  const onPhone = reaches(phonePackages);
  const part =
    PHONE_RULES.find(([files]) => files.test(path))?.[1] ??
    (onPhone === "unknown" ? "unknown" : onPhone ? "bundle" : "none");
  return {
    ...(typeof part === "string" ? { plus: part, lite: part } : part),
    server: reaches(serverPackages),
    desktop: reaches(desktopPackages),
  };
}

export function reachesPhone(file: string): boolean {
  const { plus, lite } = updateRoute(file);
  return plus !== "none" || lite !== "none";
}

/** Named as the app's paths and tabs name it. Undefined for code that no single page owns. */
export function phonePage(file: string): string | undefined {
  const path = travelsAs(file);
  return (
    PHONE_PAGES.find(([files]) => files.test(path))?.[1] ??
    /^apps\/mobile\/src\/features\/([^/]+)\//.exec(path)?.[1]
  );
}

const appsWith = ({ plus, lite }: UpdateRoute, part: PhonePart) =>
  [...(plus === part ? ["T3Code+"] : []), ...(lite === part ? ["T3 Lite"] : [])].join(" and ");

/** The device comes back empty when the file does not travel this way. */
const STEPS: ReadonlyArray<
  readonly [title: string, owner: string, device: (route: UpdateRoute) => string]
> = [
  [
    "new APK",
    "The PC builds it from its local main if the measured native part changed. The owner taps Install.",
    (route) => appsWith(route, "native"),
  ],
  [
    "update inside the app",
    "The PC builds it from its local main. The owner does nothing.",
    (route) => appsWith(route, "bundle"),
  ],
  [
    "known at release",
    "An update inside the app, or an APK if the measured native part changed.",
    (route) => appsWith(route, "unknown"),
  ],
  [
    "new build on each machine",
    "The owner agrees to the swap.",
    ({ server }) => (server === true ? "Servers and their web app" : ""),
  ],
  [
    "new installer",
    "An agent builds and installs it.",
    ({ desktop }) => (desktop === true ? "Desktop app" : ""),
  ],
  [
    "maybe",
    "Every build can read these files.",
    ({ server, desktop }) =>
      server === "unknown" || desktop === "unknown" ? "Servers and desktop app" : "",
  ],
];

export interface RouteStep {
  readonly title: string;
  readonly owner: string;
  readonly files: ReadonlyArray<string>;
}

/** The ways these files travel, in the order that costs the owner most first. */
export function routeSteps(files: ReadonlyArray<string>): ReadonlyArray<RouteStep> {
  const routes = files.map((file) => ({ file, route: updateRoute(file) }));
  return STEPS.flatMap(([title, owner, device]) =>
    [...Map.groupBy(routes, ({ route }) => device(route))].flatMap(([name, travelling]) =>
      name
        ? [{ title: `${name}, ${title}`, owner, files: travelling.map(({ file }) => file) }]
        : [],
    ),
  );
}
