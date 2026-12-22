// Preloaded into the eval's T3 server: its built-in browser finds the made-up shops on this machine.
import * as NodeModule from "node:module";

const { chromium } = NodeModule.createRequire(process.env.EVAL_SERVER_PACKAGE)("playwright-core");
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
