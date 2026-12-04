const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withMainActivity,
  withMainApplication,
  withSettingsGradle,
} = require("expo/config-plugins");
const withT3PlusAndroidBuildPaths = require("./withT3PlusAndroidBuildPaths.cjs");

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

function patchOnce(contents, { marker, find, replace, what }) {
  if (contents.includes(marker)) return contents;
  const next = contents.replace(find, replace);
  if (next === contents) {
    throw new Error(
      `withT3PlusAndroidControl: could not ${what}; the Expo template changed, so update plugins/withT3PlusAndroidControl.cjs`,
    );
  }
  if (!next.includes(marker)) {
    throw new Error(`withT3PlusAndroidControl: ${what} did not leave its marker "${marker}"`);
  }
  return next;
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

const SIGNING_SETUP = [
  'def t3PlusSigningDir = System.getenv("T3CODE_PLUS_SIGNING_DIR") ? new File(System.getenv("T3CODE_PLUS_SIGNING_DIR")) : null',
  "def t3PlusSigningProps = new Properties()",
  "if (t3PlusSigningDir != null) {",
  '    def t3PlusKeystoreProps = new File(t3PlusSigningDir, "keystore.properties")',
  "    if (!t3PlusKeystoreProps.isFile()) {",
  '        throw new GradleException("T3CODE_PLUS_SIGNING_DIR=${t3PlusSigningDir} must contain keystore.properties")',
  "    }",
  "    t3PlusKeystoreProps.withInputStream { t3PlusSigningProps.load(it) }",
  '    def t3PlusStoreFile = new File(t3PlusSigningDir, t3PlusSigningProps.getProperty("storeFile", "bbhost.jks"))',
  "    if (!t3PlusStoreFile.isFile()) {",
  '        throw new GradleException("T3CODE_PLUS_SIGNING_DIR=${t3PlusSigningDir} missing keystore file ${t3PlusStoreFile.name}")',
  "    }",
  "}",
  "gradle.taskGraph.whenReady { graph ->",
  '    if (t3PlusSigningDir == null && graph.allTasks.any { it.project == project && it.name.toLowerCase().contains("release") }) {',
  '        throw new GradleException("T3Code+ release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")',
  "    }",
  "}",
].join("\n");

const LOCAL_RELEASE = [
  "signingConfigs {",
  "        if (t3PlusSigningDir != null) {",
  "            localRelease {",
  '                storeFile new File(t3PlusSigningDir, t3PlusSigningProps.getProperty("storeFile", "bbhost.jks"))',
  '                storePassword t3PlusSigningProps.getProperty("storePassword")',
  '                keyAlias t3PlusSigningProps.getProperty("keyAlias")',
  '                keyPassword t3PlusSigningProps.getProperty("keyPassword")',
  "                enableV1Signing true",
  "                enableV2Signing true",
  "            }",
  "        }",
].join("\n");

module.exports = function withT3PlusAndroidControl(config) {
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
    if (!contents.includes("import java.util.Properties")) {
      contents = `import java.util.Properties\n${contents}`;
    }
    contents = patchOnce(contents, {
      marker: "t3PlusSigningDir",
      find: /^android \{/m,
      replace: `${SIGNING_SETUP}\n\nandroid {`,
      what: "add the T3Code+ signing setup before android {}",
    });
    contents = patchOnce(contents, {
      marker: "localRelease {",
      find: "signingConfigs {",
      replace: LOCAL_RELEASE,
      what: "add the T3Code+ release signing config",
    });
    contents = patchOnce(contents, {
      marker: 'signingConfigs.findByName("localRelease")',
      find: /(release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/,
      replace: '$1signingConfig signingConfigs.findByName("localRelease")',
      what: "sign release builds with the T3Code+ key instead of the debug key",
    });
    contents = patchOnce(contents, {
      marker: 'implementation(project(":t3plus-android-control"))',
      find: /^dependencies \{/m,
      replace: 'dependencies {\n    implementation(project(":t3plus-android-control"))',
      what: "depend on :t3plus-android-control",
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
      replace:
        "import android.content.Intent\nimport android.os.Bundle\nimport com.t3tools.t3code.plus.control.BbBridgeCoordinator",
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
    mod.modResults.contents = contents;
    return mod;
  });

  config = require("./withSignedUpdateStartup.cjs")(config,
    'com.t3tools.updates.UpdateArchiveImporter.install(this, "updates.t3plus.invalid")');
  return withT3PlusAndroidBuildPaths(config);
};
