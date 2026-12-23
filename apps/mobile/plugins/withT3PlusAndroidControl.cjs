const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withMainActivity,
  withMainApplication,
  withSettingsGradle,
} = require("expo/config-plugins");
const withT3PlusAndroidBuildPaths = require("./withT3PlusAndroidBuildPaths.cjs");
const patchSource = require("./patchOnce.cjs");

const FOLD_CONFIG_CHANGES = [
  "orientation",
  "screenSize",
  "screenLayout",
  "smallestScreenSize",
  "keyboard",
  "keyboardHidden",
  "navigation",
  "uiMode",
  "density",
];

function patchOnce(contents, options) {
  return patchSource(contents, { ...options, plugin: "withT3PlusAndroidControl" });
}

function hasIntentFilter(activity, actionName, categoryNames) {
  return (activity["intent-filter"] ?? []).some((filter) => {
    const actions = (filter.action ?? []).map((a) => a?.$?.["android:name"]);
    const categories = (filter.category ?? []).map((c) => c?.$?.["android:name"]);
    return actions.includes(actionName) && categoryNames.every((cat) => categories.includes(cat));
  });
}

function addIntentFilter(activity, actionName, categoryNames) {
  if (hasIntentFilter(activity, actionName, categoryNames)) return;
  activity["intent-filter"] = activity["intent-filter"] ?? [];
  activity["intent-filter"].push({
    action: [{ $: { "android:name": actionName } }],
    category: categoryNames.map((name) => ({ $: { "android:name": name } })),
  });
}

module.exports = function withT3PlusAndroidControl(config) {
  config = require("./withPersonalAndroidReleaseSigning.cjs")(config);
  config = require("./withTailnet.cjs")(config, "t3plus-android");
  config = withSettingsGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('":t3plus-android-control"')) {
      mod.modResults.contents = [
        mod.modResults.contents.trimEnd(),
        'include(":t3plus-android-control")',
        'project(":t3plus-android-control").projectDir = new File(rootDir, "../native/t3plus-android-control")',
        "",
      ].join("\n");
    }
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const mainActivity = (application.activity ?? []).find((activity) =>
      activity?.$?.["android:name"]?.endsWith(".MainActivity"),
    );
    if (!mainActivity) {
      throw new Error(
        "withT3PlusAndroidControl: the manifest has no MainActivity to route Home through",
      );
    }
    mainActivity.$["android:launchMode"] = "singleTask";
    const currentChanges = (mainActivity.$["android:configChanges"] ?? "")
      .split("|")
      .map((part) => part.trim())
      .filter(Boolean);
    mainActivity.$["android:configChanges"] = Array.from(
      new Set([...currentChanges, ...FOLD_CONFIG_CHANGES]),
    ).join("|");
    addIntentFilter(mainActivity, "android.intent.action.MAIN", [
      "android.intent.category.HOME",
      "android.intent.category.DEFAULT",
    ]);
    return mod;
  });

  config = withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;
    contents = patchOnce(contents, {
      marker: 'implementation(project(":t3plus-android-control"))',
      find: /^dependencies \{/m,
      replace: 'dependencies {\n    implementation(project(":t3plus-android-control"))',
      what: "depend on :t3plus-android-control",
    });
    // QNN's HTP loader resolves the DSP libraries by absolute path.
    contents = patchOnce(contents, {
      marker: "useLegacyPackaging = true // T3+ QNN",
      find: /useLegacyPackaging enableLegacyPackaging\.toBoolean\(\)/,
      replace: `useLegacyPackaging = true // T3+ QNN
            excludes += ["**/libQnnGpu*.so", "**/libQnnDsp*.so", "**/libQnnHtpV6*.so", "**/libQnnHtpV7[035]*.so"]
            keepDebugSymbols += ["**/libQnnHtpV*Skel.so", "**/libQnnHtpV*.so"]
            pickFirsts += ["**/libonnxruntime.so"]`,
      what: "extract the T3+ voice timeline DSP libraries",
    });
    mod.modResults.contents = contents;
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    contents = patchOnce(contents, {
      marker: "import com.t3tools.t3code.plus.control.BbAndroidControlPackage",
      find: "import com.facebook.react.PackageList",
      replace:
        "import com.facebook.react.PackageList\nimport com.t3tools.t3code.plus.control.BbAndroidControlPackage",
      what: "import BbAndroidControlPackage in MainApplication",
    });
    contents = patchOnce(contents, {
      marker: "add(BbAndroidControlPackage())",
      find: "PackageList(this).packages.apply {",
      replace: "PackageList(this).packages.apply {\n          add(BbAndroidControlPackage())",
      what: "register BbAndroidControlPackage in MainApplication",
    });
    mod.modResults.contents = contents;
    return mod;
  });

  config = withMainActivity(config, (mod) => {
    let contents = mod.modResults.contents;
    contents = patchOnce(contents, {
      marker: "import com.t3tools.t3code.plus.control.BbBridgeCoordinator",
      find: "import android.os.Bundle",
      replace: `${
        /^import android\.content\.Intent$/m.test(contents) ? "" : "import android.content.Intent\n"
      }import android.os.Bundle\nimport com.t3tools.t3code.plus.control.BbBridgeCoordinator`,
      what: "import BbBridgeCoordinator in MainActivity",
    });
    contents = patchOnce(contents, {
      marker: "BbBridgeCoordinator.handleEntryIntent(this, intent)",
      find: /super\.onCreate\([^)\n]*\)/,
      replace: (match) => `${match}\n    BbBridgeCoordinator.handleEntryIntent(this, intent)`,
      what: "route MainActivity.onCreate entry intents",
    });
    if (!/override fun onNewIntent\s*\(/.test(contents)) {
      const lastBrace = contents.lastIndexOf("}");
      if (lastBrace === -1)
        throw new Error("withT3PlusAndroidControl: MainActivity has no class body");
      contents = [
        contents.slice(0, lastBrace),
        "\n  override fun onNewIntent(intent: Intent) {\n    super.onNewIntent(intent)\n    setIntent(intent)\n    BbBridgeCoordinator.handleEntryIntent(this, intent)\n  }\n",
        contents.slice(lastBrace),
      ].join("");
    } else if (!/onNewIntent[\s\S]*?BbBridgeCoordinator\.handleEntryIntent/.test(contents)) {
      contents = contents.replace(
        /(override fun onNewIntent\s*\([^)]*\)\s*\{[^\n]*\n)/,
        "$1    setIntent(intent)\n    BbBridgeCoordinator.handleEntryIntent(this, intent)\n",
      );
      if (!/onNewIntent[\s\S]*?BbBridgeCoordinator\.handleEntryIntent/.test(contents)) {
        throw new Error(
          "withT3PlusAndroidControl: could not route MainActivity.onNewIntent entry intents",
        );
      }
    }
    if (!/override fun onUserInteraction\s*\(/.test(contents)) {
      const lastBrace = contents.lastIndexOf("}");
      if (lastBrace === -1)
        throw new Error("withT3PlusAndroidControl: MainActivity has no class body");
      contents = [
        contents.slice(0, lastBrace),
        "\n  override fun onUserInteraction() {\n    super.onUserInteraction()\n    BbBridgeCoordinator.recordUserInteraction()\n  }\n",
        contents.slice(lastBrace),
      ].join("");
    } else if (
      !/onUserInteraction[\s\S]*?BbBridgeCoordinator\.recordUserInteraction/.test(contents)
    ) {
      contents = contents.replace(
        /(super\.onUserInteraction\(\)[^\n]*\n)/,
        "$1    BbBridgeCoordinator.recordUserInteraction()\n",
      );
      if (!/onUserInteraction[\s\S]*?BbBridgeCoordinator\.recordUserInteraction/.test(contents)) {
        throw new Error(
          "withT3PlusAndroidControl: could not route MainActivity.onUserInteraction taps",
        );
      }
    }
    mod.modResults.contents = contents;
    return mod;
  });

  config = require("./withSignedUpdateStartup.cjs")(
    config,
    'com.t3tools.updates.UpdateArchiveImporter.install(this, "updates.t3plus.invalid")',
  );
  return withT3PlusAndroidBuildPaths(config);
};
