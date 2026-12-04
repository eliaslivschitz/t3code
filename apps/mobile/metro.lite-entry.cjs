const path = require("node:path");

function isMobileSource(origin, relativePath) {
  if (!origin) return false;
  const entry = path.resolve(__dirname, relativePath);
  const from = path.resolve(origin);
  return process.platform === "win32" ? from.toLowerCase() === entry.toLowerCase() : from === entry;
}

/** The lite bundle starts at LiteApp, so the workspace stack is never imported. */
function withLiteEntry(config) {
  if (process.env.APP_VARIANT !== "lite") return config;
  const previous = config.resolver?.resolveRequest;
  const liteApp = path.resolve(__dirname, "src/LiteApp.tsx");
  config.resolver = {
    ...config.resolver,
    resolveRequest(context, moduleName, platform) {
      if (
        (moduleName === "./src/App" || moduleName === "./src/App.tsx") &&
        isMobileSource(context.originModulePath, "index.ts")
      ) {
        return { type: "sourceFile", filePath: liteApp };
      }
      if (
        moduleName === "./primary-auth" &&
        isMobileSource(context.originModulePath, "src/connection/platform.ts")
      ) {
        return {
          type: "sourceFile",
          filePath: path.resolve(__dirname, "src/features/connection/litePairClient.ts"),
        };
      }
      if (previous) return previous(context, moduleName, platform);
      return context.resolveRequest(context, moduleName, platform);
    },
  };
  return config;
}

module.exports = { withLiteEntry };
