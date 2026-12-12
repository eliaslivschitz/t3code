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

// Junction every in-worktree CMake module's android/build. A package whose real
// path is outside the worktree fails the build instead of writing into that checkout.
const LINK_LINES = [
  '    def t3PlusBuildLink = new File(sub.projectDir, "build")',
  "    if (org.gradle.internal.os.OperatingSystem.current().isWindows()) {",
  '      def t3PlusQuery = ["cmd", "/c", "fsutil", "reparsepoint", "query", t3PlusBuildLink.absolutePath].execute()',
  "      def t3PlusQueryOut = new StringBuffer()",
  "      def t3PlusQueryErr = new StringBuffer()",
  "      t3PlusQuery.waitForProcessOutput(t3PlusQueryOut, t3PlusQueryErr)",
  "      if (t3PlusQuery.exitValue() == 0) {",
  '        def t3PlusRemove = ["cmd", "/c", "rmdir", t3PlusBuildLink.absolutePath].execute()',
  "        def t3PlusRemoveOut = new StringBuffer()",
  "        def t3PlusRemoveErr = new StringBuffer()",
  "        t3PlusRemove.waitForProcessOutput(t3PlusRemoveOut, t3PlusRemoveErr)",
  "      } else {",
  "        def t3PlusRealDir = java.nio.file.Paths.get(t3PlusBuildLink.absolutePath)",
  "        if (java.nio.file.Files.isDirectory(t3PlusRealDir, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {",
  "          java.nio.file.Files.walk(t3PlusRealDir).withCloseable { t3PlusWalk ->",
  "            t3PlusWalk.sorted { a, b -> b.compareTo(a) }.forEach { java.nio.file.Files.deleteIfExists(it) }",
  "          }",
  "        }",
  "      }",
  "      t3PlusShortBuild.mkdirs()",
  '      def t3PlusMkLink = ["cmd", "/c", "mklink", "/J", t3PlusBuildLink.absolutePath, t3PlusShortBuild.absolutePath].execute()',
  "      def t3PlusMkOut = new StringBuffer()",
  "      def t3PlusMkErr = new StringBuffer()",
  "      t3PlusMkLink.waitForProcessOutput(t3PlusMkOut, t3PlusMkErr)",
  "      if (t3PlusMkLink.exitValue() != 0) {",
  '        throw new GradleException("Could not junction ${t3PlusBuildLink} to the short build dir: " + t3PlusMkErr)',
  "      }",
  "      sub.layout.buildDirectory.set(t3PlusShortBuild)",
  "      sub.gradle.projectsEvaluated {",
  '        def androidExt = sub.extensions.findByName("android")',
  "        if (androidExt != null) {",
  '          def oldPrefix = new File(sub.projectDir, "build").absolutePath',
  "          def shortPrefix = t3PlusShortBuild.absolutePath",
  "          androidExt.sourceSets.each { sourceSet ->",
  "            def javaDirs = sourceSet.java.srcDirs.collect { dir ->",
  "              def path = dir.absolutePath",
  "              (path == oldPrefix || path.startsWith(oldPrefix + File.separator)) ? new File(shortPrefix, path.substring(oldPrefix.length())) : dir",
  "            }.unique { it.absolutePath }",
  "            sourceSet.java.setSrcDirs(javaDirs)",
  "          }",
  "        }",
  "      }",
  "    }",
];

const CXX_BLOCK = [
  "subprojects { sub ->",
  '  def t3PlusCxxRoot = System.getenv("T3CODE_PLUS_CXX_DIR") ? new File(System.getenv("T3CODE_PLUS_CXX_DIR")) : new File(rootProject.projectDir.parentFile.parentFile.parentFile, ".c")',
  "  def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))",
  "  // Prefab writes its launcher under the module build dir. Junction every CMake module inside the worktree.",
  "  // Java libraries also compile a relative build/generated tree, so they stay put.",
  '  def t3PlusHasCmake = ["CMakeLists.txt", "android/CMakeLists.txt", "src/main/jni/CMakeLists.txt", "src/main/cpp/CMakeLists.txt", "android/src/main/jni/CMakeLists.txt", "android/src/main/cpp/CMakeLists.txt"].any { new File(sub.projectDir, it).isFile() }',
  "  def t3PlusWorktreeRoot = rootProject.projectDir.parentFile.parentFile.parentFile.toPath().toRealPath().toFile()",
  "  def t3PlusPackageDir = sub.projectDir.toPath().toRealPath().toFile()",
  "  def t3PlusInsideWorktree = t3PlusPackageDir.absolutePath.toLowerCase().startsWith(t3PlusWorktreeRoot.absolutePath.toLowerCase() + File.separator)",
  "  if (t3PlusHasCmake && !t3PlusInsideWorktree) {",
  '    throw new GradleException("CMake package ${sub.path} resolves outside the release worktree: ${t3PlusPackageDir}")',
  "  }",
  '  def t3PlusShortBuild = new File(t3PlusShortCxxDir, "b")',
  "  if (t3PlusHasCmake && t3PlusInsideWorktree) {",
  ...LINK_LINES,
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

function replaceOwnedSubprojects(contents) {
  const marker = contents.indexOf("t3PlusShortCxxDir");
  if (marker < 0) return contents;
  const start = contents.lastIndexOf("subprojects", marker);
  if (start < 0) {
    throw new Error(
      "withT3PlusAndroidBuildPaths: t3PlusShortCxxDir is outside a subprojects block",
    );
  }
  const brace = contents.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < contents.length; i += 1) {
    if (contents[i] === "{") depth += 1;
    else if (contents[i] === "}") {
      depth -= 1;
      if (depth === 0) return contents.slice(0, start) + CXX_BLOCK + contents.slice(i + 1);
    }
  }
  throw new Error("withT3PlusAndroidBuildPaths: the t3Plus subprojects block is unbalanced");
}

function patchProjectBuildGradle(contents) {
  if (!contents.includes("t3PlusShortCxxDir")) {
    const anchor = 'apply plugin: "expo-root-project"';
    if (!contents.includes(anchor)) {
      throw new Error(
        `withT3PlusAndroidBuildPaths: android/build.gradle has no ${anchor} line; the Expo template changed`,
      );
    }
    return contents.replace(anchor, `${CXX_BLOCK}\n\n${anchor}`);
  }
  return replaceOwnedSubprojects(contents);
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
