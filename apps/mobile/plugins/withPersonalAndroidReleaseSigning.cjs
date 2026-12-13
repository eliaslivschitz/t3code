const { withAppBuildGradle } = require("expo/config-plugins");
const patchSource = require("./patchOnce.cjs");

function patchOnce(contents, options) {
  return patchSource(contents, { ...options, plugin: "withPersonalAndroidReleaseSigning" });
}

function signingSetup(variantName) {
  return [
    'def t3PlusSigningDir = System.getenv("T3CODE_PLUS_SIGNING_DIR") ? new File(System.getenv("T3CODE_PLUS_SIGNING_DIR")) : null',
    "def t3PlusSigningProps = new Properties()",
    "def t3PlusSigningError = null",
    "if (t3PlusSigningDir != null) {",
    '    def t3PlusKeystoreProps = new File(t3PlusSigningDir, "keystore.properties")',
    "    if (!t3PlusKeystoreProps.isFile()) {",
    '        t3PlusSigningError = "T3CODE_PLUS_SIGNING_DIR=${t3PlusSigningDir} must contain keystore.properties"',
    "    } else {",
    "        t3PlusKeystoreProps.withInputStream { t3PlusSigningProps.load(it) }",
    '        def t3PlusStoreFile = new File(t3PlusSigningDir, t3PlusSigningProps.getProperty("storeFile", "bbhost.jks"))',
    "        if (!t3PlusStoreFile.isFile()) {",
    '            t3PlusSigningError = "T3CODE_PLUS_SIGNING_DIR=${t3PlusSigningDir} missing keystore file ${t3PlusStoreFile.name}"',
    "        }",
    "    }",
    "}",
    "gradle.taskGraph.whenReady { graph ->",
    '    def t3PlusReleaseTask = graph.allTasks.any { it.project == project && it.name.toLowerCase().contains("release") }',
    "    if (!t3PlusReleaseTask) {",
    "        return",
    "    }",
    "    if (t3PlusSigningDir == null) {",
    `        throw new GradleException("${variantName} release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")`,
    "    }",
    "    if (t3PlusSigningError != null) {",
    "        throw new GradleException(t3PlusSigningError)",
    "    }",
    "}",
  ].join("\n");
}

const LOCAL_RELEASE = [
  "signingConfigs {",
  "        if (t3PlusSigningDir != null && t3PlusSigningError == null) {",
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

function patchReleaseSigning(contents, variantName) {
  const setup = signingSetup(variantName);
  let next = contents;
  if (!next.includes("import java.util.Properties")) {
    next = `import java.util.Properties\n${next}`;
  }
  next = patchOnce(next, {
    marker: "t3PlusSigningDir",
    find: /^android \{/m,
    replace: `${setup}\n\nandroid {`,
    what: "add the release signing setup before android {}",
  });
  next = patchOnce(next, {
    marker: "localRelease {",
    find: "signingConfigs {",
    replace: LOCAL_RELEASE,
    what: "add the release signing config",
  });
  next = patchOnce(next, {
    marker: 'signingConfigs.findByName("localRelease")',
    find: /(release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/,
    replace: '$1signingConfig signingConfigs.findByName("localRelease")',
    what: "sign release builds with the release key instead of the debug key",
  });
  return next;
}

function withPersonalAndroidReleaseSigning(config) {
  const variantName = process.env.APP_VARIANT === "lite" ? "T3 Lite" : "T3Code+";
  return withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = patchReleaseSigning(mod.modResults.contents, variantName);
    return mod;
  });
}

withPersonalAndroidReleaseSigning.patchReleaseSigning = patchReleaseSigning;
module.exports = withPersonalAndroidReleaseSigning;
