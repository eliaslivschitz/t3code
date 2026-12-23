const { withAndroidManifest, AndroidConfig, withAppBuildGradle } = require("expo/config-plugins");

const PLUS_PACKAGE = "com.t3tools.t3code";

function allowPlusPackage(manifest) {
  const existing = manifest.queries;
  const entries = existing == null ? [] : Array.isArray(existing) ? existing : [existing];
  const visible = entries.some((entry) =>
    (entry.package ?? []).some((item) => item.$?.["android:name"] === PLUS_PACKAGE),
  );
  if (!visible) entries.push({ package: [{ $: { "android:name": PLUS_PACKAGE } }] });
  manifest.queries = entries;
}

module.exports = function withLiteUpdates(config) {
  config = require("./withPersonalAndroidReleaseSigning.cjs")(config);
  config = require("./withTailnet.cjs")(config, "t3lite-android");
  config = withAndroidManifest(config, (mod) => {
    allowPlusPackage(mod.modResults.manifest);
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.provider ??= [];
    if (
      !app.provider.some(
        (entry) => entry.$["android:name"] === "com.t3tools.updates.LiteUpdateProvider",
      )
    ) {
      app.provider.push({
        $: {
          "android:name": "com.t3tools.updates.LiteUpdateProvider",
          "android:authorities": "local.t3.lite.signedupdates",
          "android:exported": "true",
        },
      });
    }
    return mod;
  });
  config = require("./withT3PlusAndroidBuildPaths.cjs")(config);
  config = withAppBuildGradle(config, (mod) => {
    for (const directive of [
      'android.sourceSets.main.java.srcDir("../../native/update-archive")',
      'android.sourceSets.main.java.srcDir("../../native/lite-update")',
      'dependencies { implementation project(":expo-updates") }',
    ]) {
      if (!mod.modResults.contents.includes(directive))
        mod.modResults.contents += "\n" + directive + "\n";
    }
    return mod;
  });
  return require("./withSignedUpdateStartup.cjs")(
    config,
    'com.t3tools.updates.UpdateArchiveImporter.install(this, "updates.t3lite.invalid")',
  );
};
