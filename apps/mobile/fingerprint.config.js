// @ts-check
const fs = require("node:fs");
const path = require("node:path");

// Include the major version, which Expo ignores, to prevent OTAs reaching older store binaries.
const appConfig = fs.readFileSync(path.join(__dirname, "app.config.ts"), "utf8");
const version =
  process.env.T3CODE_MOBILE_VERSION ??
  appConfig.match(/^ {2}version: repoEnv\.T3CODE_MOBILE_VERSION \?\? "([^"]+)"/m)?.[1];
const majorVersion = version?.match(/^(\d+)\./)?.[1];
if (!majorVersion) {
  throw new Error("fingerprint.config.js could not read the app version from app.config.ts");
}

const variant = process.env.APP_VARIANT ?? "";
const isPersonal = variant === "plus" || variant === "lite";

module.exports = {
  nativeModuleSourceType: "files",
  // docs/operations/update-route.md: what is measured here decides between an APK and an update.
  ...(isPersonal
    ? {
        ignorePaths: [
          // Gradle writes machine-specific compiler caches beside the Expo plugin source in pnpm's store.
          ...[".gradle", ".kotlin", "build"].map(
            (dir) =>
              `../../node_modules/.pnpm/*/node_modules/expo-updates/expo-updates-gradle-plugin/${dir}/**/*`,
          ),
          "native/t3plus-android-control/src/test/**/*",
          // plugins/withLiteWithoutCamera.cjs keeps these modules out of the Lite APK.
          ...(variant === "lite" ? ["modules/t3-camera/**/*", "modules/t3-image-gen/**/*"] : []),
        ],
        // Expo's defaults, which this list replaces, and two files that no APK is built from.
        sourceSkips: [
          "PackageJsonAndroidAndIosScriptsIfNotContainRun",
          "ExpoConfigVersions",
          "ExpoConfigRuntimeVersionIfString",
          "EasJson",
          "Easignore",
          "AutolinkingConfigPaths",
          "PackageJsonScriptsAll",
          "GitIgnore",
        ],
      }
    : {}),
  extraSources: [
    { type: "contents", id: "appMajorVersion", contents: majorVersion },
    ...(variant === "plus"
      ? [
          { type: "dir", filePath: "native/t3plus-android-control/src", reasons: ["plusBridge"] },
          {
            type: "file",
            filePath: "native/t3plus-android-control/build.gradle.kts",
            reasons: ["plusBridge"],
          },
          {
            type: "file",
            filePath: "native/t3plus-android-control/update-certificate.pem",
            reasons: ["plusBridge"],
          },
          {
            type: "file",
            filePath: "native/t3plus-android-control/consumer-rules.pro",
            reasons: ["plusBridge"],
          },
        ]
      : []),
    ...(isPersonal
      ? [
          { type: "dir", filePath: "native/update-archive", reasons: ["signedUpdates"] },
          { type: "dir", filePath: "native/tailnet/src/main", reasons: ["tailnet"] },
          { type: "file", filePath: "native/tailnet/build.gradle.kts", reasons: ["tailnet"] },
          { type: "file", filePath: "native/tailnet/consumer-rules.pro", reasons: ["tailnet"] },
          { type: "dir", filePath: "../../native/libghostty-vt/include", reasons: ["terminal"] },
          // Expo follows the paths of some pictures in app.config.ts, but not of these.
          ...[
            `assets/android-icon-mono-${variant}.png`,
            `assets/android-notification-icon-${variant}.png`,
            `assets/android-splash-icon-${variant}.png`,
            "clerk-theme.json",
            "generated-uniwind-default-theme-variables.json",
          ].map((filePath) => ({ type: "file", filePath, reasons: ["appResources"] })),
        ]
      : []),
    ...(variant === "lite"
      ? [
          { type: "dir", filePath: "native/lite-update", reasons: ["liteUpdateProvider"] },
          {
            type: "file",
            filePath: "assets/android-icon-background-lite.png",
            reasons: ["appResources"],
          },
        ]
      : []),
    // Expo skips symlinks when hashing local modules. The personal apps run on Android only.
    ...(isPersonal
      ? []
      : [
          {
            type: "file",
            filePath: "../../native/apple-speech/AppleSpeechEngine.swift",
            reasons: ["appleSpeech"],
          },
        ]),
  ],
};
