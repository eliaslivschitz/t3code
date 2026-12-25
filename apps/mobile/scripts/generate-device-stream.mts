import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { build } from "vite-plus";

const mobileRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

async function generateWebViewScript(
  feature: string,
  name: string,
  stem = `${name.toLowerCase()}-stream`,
  document = false,
  fullBleed = false,
) {
  const result = await build({
    configFile: false,
    root: mobileRoot,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    oxc: { jsx: { development: false } },
    resolve: { dedupe: ["react", "react-dom"] },
    logLevel: "silent",
    build: {
      write: false,
      target: "es2022",
      minify: true,
      lib: {
        entry: NodePath.join(
          mobileRoot,
          "src/features",
          feature,
          `${stem}.browser.${document ? "tsx" : "ts"}`,
        ),
        name: `T3${name}Stream`,
        formats: ["iife"],
      },
    },
  });
  const bundles = Array.isArray(result) ? result : [result];
  const outputs = bundles.flatMap((bundle) => ("output" in bundle ? bundle.output : []));
  const chunk = outputs.find((output) => output.type === "chunk");
  if (!chunk) throw new Error(`${name} build did not emit a script.`);
  const root = NodePath.join(mobileRoot, ".generated", stem);
  let generated = chunk.code;
  if (document) {
    const css = outputs.find((out) => out.type === "asset" && out.fileName.endsWith(".css"));
    if (css?.type !== "asset") throw new Error("Project dashboard did not emit its styles.");
    const rootStyle = fullBleed
      ? "html,body,#root{margin:0;padding:0;width:100%;height:100%;overflow:hidden}"
      : "#root{box-sizing:border-box;max-width:64rem;margin:0 auto;padding:1rem}#root:has(.pd-directory[data-density='compact']){padding-inline:0.65rem;padding-top:0.65rem}#root:has(.pd-directory[data-density='icon']){padding-inline:0.75rem;padding-top:0.75rem}#root:has(.pd-directory[data-rail='true']){padding-inline:0.375rem;padding-top:0.5rem}#root:has(.pd-dashboard){padding:0.5rem 1rem 0.25rem}";
    generated = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;background:var(--background);color:var(--foreground);font-family:system-ui,sans-serif}${rootStyle}button{font:inherit}${css.source}</style></head><body><div id="root"></div><script>${chunk.code.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
  }
  await NodeFSP.mkdir(root, { recursive: true });
  for (const [file, contents] of [
    ["index.js", `module.exports = ${JSON.stringify(generated)};\n`],
    ["package.json", '{"main":"index.js"}\n'],
  ] as const) {
    const destination = NodePath.join(root, file);
    const previous = await NodeFSP.readFile(destination, "utf8").catch(() => null);
    if (previous !== contents) await NodeFSP.writeFile(destination, contents);
  }
}

export const generateDeviceStreamScript = () => generateWebViewScript("devices", "Device");
export const generatePreviewStreamScript = () => generateWebViewScript("browser", "Preview");
export const generateProjectDashboard = () =>
  generateWebViewScript("projects", "Projects", "project-dashboard", true);
export const generateThreadGraph = () =>
  generateWebViewScript("top-git", "ThreadGraph", "thread-graph", true, true);
