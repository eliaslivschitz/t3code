const { withAppBuildGradle } = require("expo/config-plugins");

function patchOnce(contents, { marker, find, replace, what }) {
  if (contents.includes(marker)) return contents;
  const next = contents.replace(find, replace);
  if (next === contents) {
    throw new Error(
      `withPersonalAndroidReleaseSigning: could not ${what}; the Expo template changed, so update plugins/withPersonalAndroidReleaseSigning.cjs`,
    );
  }
  if (!next.includes(marker)) {
    throw new Error(
      `withPersonalAndroidReleaseSigning: ${what} did not leave its marker "${marker}"`,
    );
  }
  return next;
}

function signingSetup(variantName) {
  return [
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
    `        throw new GradleException("${variantName} release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")`,
    "    }",
    "}",
  ].join("\n");
}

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

module.exports = function withPersonalAndroidReleaseSigning(config) {
  const variantName = process.env.APP_VARIANT === "lite" ? "T3 Lite" : "T3Code+";
  const setup = signingSetup(variantName);
  return withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;
    if (!contents.includes("import java.util.Properties")) {
      contents = `import java.util.Properties\n${contents}`;
    }
    contents = patchOnce(contents, {
      marker: "t3PlusSigningDir",
      find: /^android \{/m,
      replace: `${setup}\n\nandroid {`,
      what: "add the release signing setup before android {}",
    });
    contents = patchOnce(contents, {
      marker: "localRelease {",
      find: "signingConfigs {",
      replace: LOCAL_RELEASE,
      what: "add the release signing config",
    });
    contents = patchOnce(contents, {
      marker: 'signingConfigs.findByName("localRelease")',
      find: /(release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/,
      replace: '$1signingConfig signingConfigs.findByName("localRelease")',
      what: "sign release builds with the release key instead of the debug key",
    });
    mod.modResults.contents = contents;
    return mod;
  });
};
