// Bundles the studio into one HTML file, so the same bytes run as a phone page, in the app and as a file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { build } from "esbuild";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const src = (file) => NodePath.join(here, "src", file);
const bundle = async (entry, plugins = [], format = "iife") => {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    write: false,
    format,
    target: "es2023",
    charset: "utf8",
    legalComments: "none",
    loader: { ".mp3": "base64" },
    plugins,
  });
  return result.outputFiles[0].text;
};
const worker = await bundle(src("worker.ts"));
const page = await bundle(
  src("main.ts"),
  [
    {
      name: "worker-source",
      setup(b) {
        b.onResolve({ filter: /^studio:worker$/ }, () => ({ path: "worker", namespace: "studio" }));
        b.onLoad({ filter: /.*/, namespace: "studio" }, () => ({
          contents: worker,
          loader: "text",
        }));
      },
    },
  ],
  "esm",
);
const html = (await NodeFSP.readFile(src("page.html"), "utf8")).replace("/*SCRIPT*/", () =>
  page.replaceAll("</script", "<\\/script"),
);
const css = await NodeFSP.readFile(src("page.css"), "utf8");
const [target] = process.argv.slice(2);
const check = target === "--check";
const out = target && !check ? target : NodePath.join(here, "../shared/assets/sound-studio.html");
const built = (ms) =>
  html
    .replace("/*CSS*/", () => css)
    .replace("/*BUILT*/", `${new Date(ms).toISOString().slice(0, 19)}Z`);
// The phone opens the newest page it has, so the time moves on with every change, and only then.
// "native" in page.html goes up together with NATIVE_LEVEL in LocalPages.kt.
const kept = await NodeFSP.readFile(out, "utf8").catch(() => "");
const last = Date.parse(/"t3-page" content="([^;"]+)/.exec(kept)?.[1]) || 0;
const done = kept === built(last) ? kept : built(Math.max(Date.now(), last + 1000));
if (check && done !== kept) {
  console.error(`${out} is not the build of its source. Run: node packages/sound-studio/build.mjs`);
  process.exit(1);
}
if (!check) await NodeFSP.writeFile(out, done);
console.log(
  `${out} ${Math.round(Buffer.byteLength(done) / 1000)} KB, worker ${Math.round(worker.length / 1000)} KB`,
);
