const { withMainApplication } = require("expo/config-plugins");

module.exports = function withSignedUpdateStartup(config, install) {
  return withMainApplication(config, (mod) => {
    // An incremental prebuild starts from what an earlier version of the personal plugins wrote.
    const source = mod.modResults.contents
      .replace(
        /^ +com\.t3tools\.t3code\.plus\.control\.PlusUpdateArchive\.install\(this\)\r?\n/gm,
        "",
      )
      .replace(
        / {2}override fun attachBaseContext\(base: android\.content\.Context\) \{\s+super\.attachBaseContext\(base\)\s+com\.t3tools\.[\s\S]*?\n {2}\}\s*\n/,
        "",
      );
    const anchor = "  override fun onCreate() {";
    if (!source.includes(anchor) || source.includes("override fun attachBaseContext(")) {
      throw new Error("Cannot register the update interceptor before Android application startup");
    }
    mod.modResults.contents = source.replace(
      anchor,
      `  override fun attachBaseContext(base: android.content.Context) {
    super.attachBaseContext(base)
    ${install}
  }

${anchor}`,
    );
    return mod;
  });
};
