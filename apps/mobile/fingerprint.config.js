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

module.exports = {
  nativeModuleSourceType: "files",
  // Gradle writes machine-specific compiler caches beside the Expo plugin source in pnpm's store.
  ...(["plus", "lite"].includes(process.env.APP_VARIANT ?? "")
    ? {
        ignorePaths: [".gradle", ".kotlin", "build"].map(
          (dir) =>
            `../../node_modules/.pnpm/*/node_modules/expo-updates/expo-updates-gradle-plugin/${dir}/**/*`,
        ),
      }
    : {}),
  extraSources: [
    { type: "contents", id: "appMajorVersion", contents: majorVersion },
    ...(process.env.APP_VARIANT === "plus"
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
          {
            type: "file",
            filePath: "../../packages/shared/assets/sound-studio.html",
            reasons: ["plusBridge"],
          },
        ]
      : []),
    ...(["plus", "lite"].includes(process.env.APP_VARIANT ?? "")
      ? [{ type: "dir", filePath: "native/update-archive", reasons: ["signedUpdates"] }]
      : []),
    ...(process.env.APP_VARIANT === "lite"
      ? [{ type: "dir", filePath: "native/lite-update", reasons: ["liteUpdateProvider"] }]
      : []),
    // Expo skips symlinks when hashing local modules.
    {
      type: "file",
      filePath: "../../native/apple-speech/AppleSpeechEngine.swift",
      reasons: ["appleSpeech"],
    },
  ],
};
