const { withSettingsGradle } = require("expo/config-plugins");

// Lite never shows the camera; leaving the module out also drops Media3 and its camera permissions.
const EXCLUDED_MODULES = ["t3-camera", "t3-image-gen"];
const USE_EXPO_MODULES = "expoAutolinking.useExpoModules()";
const EXCLUDE_LINE = `expoAutolinking.exclude = ${JSON.stringify(EXCLUDED_MODULES)}`;

function excludeLiteModules(contents) {
  if (contents.includes(EXCLUDE_LINE)) return contents;
  if (!contents.includes(USE_EXPO_MODULES)) {
    throw new Error(
      "withLiteWithoutCamera: settings.gradle has no expoAutolinking.useExpoModules(); the Expo template changed, so update plugins/withLiteWithoutCamera.cjs",
    );
  }
  return contents.replace(USE_EXPO_MODULES, `${EXCLUDE_LINE}\n${USE_EXPO_MODULES}`);
}

function withLiteWithoutCamera(config) {
  return withSettingsGradle(config, (mod) => {
    mod.modResults.contents = excludeLiteModules(mod.modResults.contents);
    return mod;
  });
}
withLiteWithoutCamera.excludeLiteModules = excludeLiteModules;

module.exports = withLiteWithoutCamera;
