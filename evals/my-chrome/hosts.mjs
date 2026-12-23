// Preloaded into the eval's T3 servers: their built-in browser finds the made-up shops on this machine.
import * as NodeModule from "node:module";

const require = NodeModule.createRequire(process.env.EVAL_SERVER_PACKAGE);

if (process.env.EVAL_HIDE_CHROME) {
  const fs = require("node:fs");
  const { existsSync } = fs;
  fs.existsSync = (path) => !`${path}`.endsWith("chrome.exe") && existsSync(path);
  NodeModule.syncBuiltinESMExports();
}

const { chromium } = require("playwright-core");
for (const method of ["launch", "launchPersistentContext"]) {
  const original = chromium[method].bind(chromium);
  chromium[method] = (...args) => {
    const options = args.pop() ?? {};
    return original(...args, {
      ...options,
      args: [...(options.args ?? []), process.env.EVAL_HOST_RULES],
    });
  };
}
