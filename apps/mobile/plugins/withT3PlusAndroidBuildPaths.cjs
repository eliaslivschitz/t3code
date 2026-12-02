const { withAppBuildGradle, withProjectBuildGradle } = require("expo/config-plugins");

const HERMES_COMMAND = /^(\s*)hermesCommand = (.+)$/m;

function hermesCommandPatch(indent, expr) {
  const fallbackExpr = expr
    .replace(/\.getAbsolutePath\(\)/g, "")
    .replace(/\s*\+\s*"\/hermesc\/%OS-BIN%\/hermesc"\s*$/, "");
  if (fallbackExpr === expr) {
    return `${indent}hermesCommand = System.getenv("T3CODE_ANDROID_HERMES_COMMAND") ?: (${expr})`;
  }
  return [
    `${indent}hermesCommand = System.getenv("T3CODE_ANDROID_HERMES_COMMAND") ?: ({`,
    `${indent}    def t3PlusHermesDir = (${fallbackExpr}).getAbsoluteFile().toPath().normalize()`,
    `${indent}    def t3PlusWorkingDir = rootDir.parentFile.toPath().normalize()`,
    `${indent}    def t3PlusHermesBase = t3PlusWorkingDir.root == t3PlusHermesDir.root ? t3PlusWorkingDir.relativize(t3PlusHermesDir).toString().replace(File.separatorChar, '/' as char) : t3PlusHermesDir.toString()`,
    `${indent}    t3PlusHermesBase + "/hermesc/%OS-BIN%/hermesc"`,
    `${indent}}).call()`,
  ].join("\n");
}

const CXX_BLOCK = [
  "subprojects { sub ->",
  '  def t3PlusCxxRoot = System.getenv("T3CODE_PLUS_CXX_DIR") ? new File(System.getenv("T3CODE_PLUS_CXX_DIR")) : new File(rootProject.projectDir.parentFile.parentFile.parentFile, ".c")',
  "  def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))",
  '  def t3PlusNinjaEnv = System.getenv("T3CODE_PLUS_NINJA_EXE")',
  '  def t3PlusNinja = t3PlusNinjaEnv ? new File(t3PlusNinjaEnv) : new File(rootProject.projectDir.parentFile, ".tools/ninja.exe")',
  "  def t3PlusShortCmake = { ext, always ->",
  "    if (always || ext.externalNativeBuild.cmake.path != null) {",
  "      ext.externalNativeBuild.cmake.buildStagingDirectory = t3PlusShortCxxDir",
  '      def args = ["-DCMAKE_OBJECT_PATH_MAX=128"]',
  "      if (t3PlusNinja.isFile()) {",
  "        args << \"-DCMAKE_MAKE_PROGRAM=${t3PlusNinja.absolutePath.replace(File.separatorChar, '/' as char)}\".toString()",
  "      }",
  "      ext.defaultConfig.externalNativeBuild.cmake.arguments(*args)",
  "    }",
  "  }",
  '  sub.plugins.withId("com.android.library") {',
  "    sub.androidComponents.finalizeDsl { ext -> t3PlusShortCmake(ext, false) }",
  "  }",
  '  sub.plugins.withId("com.android.application") {',
  "    sub.androidComponents.finalizeDsl { ext -> t3PlusShortCmake(ext, true) }",
  "  }",
  "}",
].join("\n");

// AGP drops CMake-imported libraries from the package when the checkout path has a space, and
// libNitroPdfJsi.so then fails to load at launch. Package PDFium from the app instead.
const PDFIUM_BLOCK = [
  "android {",
  "    // t3PlusPdfium: libNitroPdfJsi.so needs libpdfn.so at launch.",
  '    def t3PlusPdfium = new File(project(":react-native-pdf-jsi").projectDir, "third_party/pdfium/lib")',
  '    if (!t3PlusPdfium.isDirectory()) throw new GradleException("Missing PDFium libraries: ${t3PlusPdfium}")',
  "    sourceSets.main.jniLibs.srcDir(t3PlusPdfium)",
  '    packagingOptions.jniLibs.pickFirsts += ["**/libpdfn.so"]',
  "}",
  "",
  "// t3PlusNoUpdatesResources: T3Code+ disables expo-updates OTA; avoid re-bundling & Node 0xC0000005 crash on Windows.",
  'tasks.matching { it.name == "createReleaseUpdatesResources" }.configureEach { task ->',
  "    task.actions.clear()",
  "    task.doLast {",
  "        task.assetDir.get().asFile.mkdirs()",
  "    }",
  "}",
].join("\n");

module.exports = function withT3PlusAndroidBuildPaths(config) {
  config = withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes("t3PlusPdfium")) {
      mod.modResults.contents = `${mod.modResults.contents.trimEnd()}\n\n${PDFIUM_BLOCK}\n`;
    }
    const contents = mod.modResults.contents;
    if (contents.includes("T3CODE_ANDROID_HERMES_COMMAND")) return mod;
    if (!HERMES_COMMAND.test(contents)) {
      throw new Error(
        "withT3PlusAndroidBuildPaths: app/build.gradle has no hermesCommand line to make space-safe; the Expo template changed",
      );
    }
    mod.modResults.contents = contents.replace(HERMES_COMMAND, (_, indent, expr) =>
      hermesCommandPatch(indent, expr),
    );
    return mod;
  });
  return withProjectBuildGradle(config, (mod) => {
    const contents = mod.modResults.contents;
    if (contents.includes("t3PlusShortCxxDir")) return mod;
    const anchor = 'apply plugin: "expo-root-project"';
    if (!contents.includes(anchor)) {
      throw new Error(
        `withT3PlusAndroidBuildPaths: android/build.gradle has no ${anchor} line; the Expo template changed`,
      );
    }
    mod.modResults.contents = contents.replace(anchor, `${CXX_BLOCK}\n\n${anchor}`);
    return mod;
  });
};
