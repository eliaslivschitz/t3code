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

// A package whose real path is the main checkout's pnpm store is outside this
// worktree. Junctioning android/build there would write into that store.
const LINK_LINES = [
  '    def t3PlusBuildLink = new File(sub.projectDir, "build")',
  "    def t3PlusWorktreeRoot = rootProject.projectDir.parentFile.parentFile.parentFile.canonicalFile",
  "    def t3PlusPackageDir = sub.projectDir.canonicalFile",
  "    def t3PlusInsideWorktree = t3PlusPackageDir.absolutePath.toLowerCase().startsWith(t3PlusWorktreeRoot.absolutePath.toLowerCase() + File.separator)",
  "    if (t3PlusInsideWorktree && org.gradle.internal.os.OperatingSystem.current().isWindows()) {",
  '      def t3PlusQuery = ["cmd", "/c", "fsutil", "reparsepoint", "query", t3PlusBuildLink.absolutePath].execute()',
  "      t3PlusQuery.waitFor()",
  "      if (t3PlusQuery.exitValue() == 0) {",
  '        def t3PlusRemove = ["cmd", "/c", "rmdir", t3PlusBuildLink.absolutePath].execute()',
  "        t3PlusRemove.waitFor()",
  "      } else if (t3PlusBuildLink.isDirectory()) {",
  "        t3PlusBuildLink.deleteDir()",
  "      }",
  "      t3PlusShortBuild.mkdirs()",
  '      def t3PlusMkLink = ["cmd", "/c", "mklink", "/J", t3PlusBuildLink.absolutePath, t3PlusShortBuild.absolutePath].execute()',
  "      t3PlusMkLink.waitFor()",
  "      if (t3PlusMkLink.exitValue() != 0) {",
  '        throw new GradleException("Could not junction ${t3PlusBuildLink} to the short build dir: " + t3PlusMkLink.err.text)',
  "      }",
  "    }",
  "    sub.layout.buildDirectory.set(t3PlusShortBuild)",
];

const CXX_BLOCK = [
  "subprojects { sub ->",
  '  def t3PlusCxxRoot = System.getenv("T3CODE_PLUS_CXX_DIR") ? new File(System.getenv("T3CODE_PLUS_CXX_DIR")) : new File(rootProject.projectDir.parentFile.parentFile.parentFile, ".c")',
  "  def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))",
  "  // Prefab writes its launcher under the module build dir. node_modules paths here exceed MAX_PATH.",
  "  // Only native modules move: Java libraries also compile a relative build/generated tree.",
  '  def t3PlusHasCmake = ["CMakeLists.txt", "src/main/jni/CMakeLists.txt", "src/main/cpp/CMakeLists.txt"].any { new File(sub.projectDir, it).isFile() }',
  '  def t3PlusShortBuild = new File(t3PlusShortCxxDir, "b")',
  "  if (t3PlusHasCmake && sub.projectDir.absolutePath.length() > 150) {",
  "    // CMake includes <project>/android/build/generated. Gradle writes codegen into layout.buildDirectory.",
  ...LINK_LINES,
  "    sub.gradle.projectsEvaluated {",
  '      def androidExt = sub.extensions.findByName("android")',
  "      if (androidExt != null) {",
  '        def oldPrefix = new File(sub.projectDir, "build").absolutePath',
  "        def shortPrefix = t3PlusShortBuild.absolutePath",
  "        androidExt.sourceSets.each { sourceSet ->",
  "          def javaDirs = sourceSet.java.srcDirs.collect { dir ->",
  "            def path = dir.absolutePath",
  "            (path == oldPrefix || path.startsWith(oldPrefix + File.separator)) ? new File(shortPrefix, path.substring(oldPrefix.length())) : dir",
  "          }.unique { it.absolutePath }",
  "          sourceSet.java.setSrcDirs(javaDirs)",
  "        }",
  "      }",
  "    }",
  "  }",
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
  "      if (sub.projectDir.absolutePath.length() > 150) {",
  "        def t3PlusCodegenInclude = new File(t3PlusShortBuild, \"generated/source/codegen/jni\").absolutePath.replace(File.separatorChar, '/' as char)",
  '        ext.defaultConfig.externalNativeBuild.cmake.cppFlags("-I${t3PlusCodegenInclude}")',
  "      }",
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
].join("\n");

function patchProjectBuildGradle(contents) {
  if (contents.includes("t3PlusLinkReady")) {
    contents = contents.replace(
      /def t3PlusBuildLink = new File\(sub\.projectDir, "build"\)[\s\S]*?sub\.layout\.buildDirectory\.set\(t3PlusShortBuild\)/,
      LINK_LINES.join("\n").trim(),
    );
  }
  if (!contents.includes("t3PlusShortCxxDir")) {
    const anchor = 'apply plugin: "expo-root-project"';
    if (!contents.includes(anchor)) {
      throw new Error(
        `withT3PlusAndroidBuildPaths: android/build.gradle has no ${anchor} line; the Expo template changed`,
      );
    }
    return contents.replace(anchor, `${CXX_BLOCK}\n\n${anchor}`);
  }
  if (!contents.includes("def t3PlusShortBuild")) {
    contents = contents.replace(
      "def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))",
      "def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))\n  def t3PlusShortBuild = new File(t3PlusShortCxxDir, \"b\")",
    );
  }
  const oneLiner = 'sub.layout.buildDirectory.set(new File(t3PlusShortCxxDir, "b"))';
  if (contents.includes(oneLiner)) {
    contents = contents.replace(oneLiner, LINK_LINES.join("\n").trim());
  } else if (
    contents.includes("layout.buildDirectory.set") &&
    !contents.includes("t3PlusBuildLink")
  ) {
    contents = contents.replace(
      "sub.layout.buildDirectory.set(t3PlusShortBuild)",
      LINK_LINES.join("\n").trim(),
    );
  } else if (!contents.includes("layout.buildDirectory.set")) {
    contents = contents.replace(
      "def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))",
      [
        "def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))",
        '  def t3PlusHasCmake = ["CMakeLists.txt", "src/main/jni/CMakeLists.txt", "src/main/cpp/CMakeLists.txt"].any { new File(sub.projectDir, it).isFile() }',
        "  if (t3PlusHasCmake && sub.projectDir.absolutePath.length() > 150) {",
        ...LINK_LINES,
        "  }",
      ].join("\n"),
    );
  }
  if (!contents.includes("t3PlusCodegenInclude") && contents.includes("cmake.arguments(*args)")) {
    contents = contents.replace(
      "ext.defaultConfig.externalNativeBuild.cmake.arguments(*args)",
      [
        "ext.defaultConfig.externalNativeBuild.cmake.arguments(*args)",
        "      if (sub.projectDir.absolutePath.length() > 150) {",
        "        def t3PlusCodegenInclude = new File(t3PlusShortBuild, \"generated/source/codegen/jni\").absolutePath.replace(File.separatorChar, '/' as char)",
        '        ext.defaultConfig.externalNativeBuild.cmake.cppFlags("-I${t3PlusCodegenInclude}")',
        "      }",
      ].join("\n"),
    );
  }
  return contents;
}

module.exports = function withT3PlusAndroidBuildPaths(config) {
  config = withAppBuildGradle(config, (mod) => {
    // Incremental prebuilds retain the old Gradle override that suppressed the embedded manifest.
    mod.modResults.contents = mod.modResults.contents.replace(
      /^\/\/ t3PlusNoUpdatesResources:[^\n]*\r?\ntasks\.matching[^\n]*createReleaseUpdatesResources[^\n]*\r?\n[\s\S]*?^\}\r?$/m,
      "",
    );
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
    mod.modResults.contents = patchProjectBuildGradle(mod.modResults.contents);
    return mod;
  });
};

module.exports.patchProjectBuildGradle = patchProjectBuildGradle;
