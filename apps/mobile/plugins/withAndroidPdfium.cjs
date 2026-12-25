const { withAppBuildGradle } = require("expo/config-plugins");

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

module.exports = function withAndroidPdfium(config) {
  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes("t3PlusPdfium")) {
      mod.modResults.contents = `${mod.modResults.contents.trimEnd()}\n\n${PDFIUM_BLOCK}\n`;
    }
    return mod;
  });
};
