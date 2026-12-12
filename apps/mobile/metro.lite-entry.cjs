const path = require("node:path");

function isMobileEntry(origin) {
  if (!origin) return false;
  const entry = path.resolve(__dirname, "index.ts");
  const from = path.resolve(origin);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Metro config runs in plain Node before any Effect runtime exists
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
        isMobileEntry(context.originModulePath)
      ) {
        return { type: "sourceFile", filePath: liteApp };
      }
      if (previous) return previous(context, moduleName, platform);
      return context.resolveRequest(context, moduleName, platform);
    },
  };
  return config;
}

module.exports = { withLiteEntry };
