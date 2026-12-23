const {
  withAppBuildGradle,
  withMainApplication,
  withSettingsGradle,
} = require("expo/config-plugins");
const patchSource = require("./patchOnce.cjs");

function patchOnce(contents, options) {
  return patchSource(contents, { ...options, plugin: "withTailnet" });
}

/**
 * Builds Tailscale into a personal app. `name` is what Tailscale calls the app when it signs in.
 * Mods run in reverse order, so register this before the plugin that adds attachBaseContext.
 */
module.exports = function withTailnet(config, name) {
  config = withSettingsGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('":t3-tailnet"')) {
      mod.modResults.contents = [
        mod.modResults.contents.trimEnd(),
        'include(":t3-tailnet")',
        'project(":t3-tailnet").projectDir = new File(rootDir, "../native/tailnet")',
        "",
      ].join("\n");
    }
    return mod;
  });

  config = withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = patchOnce(mod.modResults.contents, {
      marker: 'implementation(project(":t3-tailnet"))',
      find: /^dependencies \{/m,
      replace: 'dependencies {\n    implementation(project(":t3-tailnet"))',
      what: "depend on :t3-tailnet",
    });
    return mod;
  });

  return withMainApplication(config, (mod) => {
    const contents = patchOnce(mod.modResults.contents, {
      marker: "add(com.t3tools.tailnet.TailnetPackage())",
      find: "PackageList(this).packages.apply {",
      replace:
        "PackageList(this).packages.apply {\n          add(com.t3tools.tailnet.TailnetPackage())",
      what: "register TailnetPackage in MainApplication",
    });
    // First of all, because the update interceptor builds an HTTP client, which keeps its proxy.
    mod.modResults.contents = patchOnce(contents, {
      marker: "com.t3tools.tailnet.Tailnet.install(",
      find: "super.attachBaseContext(base)",
      replace: `super.attachBaseContext(base)\n    com.t3tools.tailnet.Tailnet.install(this, "${name}")`,
      what: "start Tailscale in MainApplication",
    });
    return mod;
  });
};
