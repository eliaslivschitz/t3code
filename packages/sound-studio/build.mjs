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
/** A page whose worker travels inside it, because a page in one file has no address to load it from. */
const pageOf = async (entry, workerEntry) => {
  const worker = await bundle(src(workerEntry));
  const script = await bundle(
    src(entry),
    [
      {
        name: "worker-source",
        setup(b) {
          b.onResolve({ filter: /^studio:worker$/ }, () => ({
            path: "worker",
            namespace: "studio",
          }));
          b.onLoad({ filter: /.*/, namespace: "studio" }, () => ({
            contents: worker,
            loader: "text",
          }));
        },
      },
    ],
    "esm",
  );
  return script.replaceAll("</script", "<\\/script");
};
const [target] = process.argv.slice(2);
const check = target === "--check";
const asset = (name) => NodePath.join(here, "../shared/assets", name);
const keep = async (out, kept, done) => {
  if (check && done !== kept) {
    console.error(
      `${out} is not the build of its source. Run: node packages/sound-studio/build.mjs`,
    );
    process.exit(1);
  }
  if (!check) await NodeFSP.writeFile(out, done);
  console.log(`${out} ${Math.round(Buffer.byteLength(done) / 1000)} KB`);
};

const studio = await pageOf("main.ts", "worker.ts");
const html = (await NodeFSP.readFile(src("page.html"), "utf8")).replace("/*SCRIPT*/", () => studio);
const css = await NodeFSP.readFile(src("page.css"), "utf8");
const built = (ms) =>
  html
    .replace("/*CSS*/", () => css)
    .replace("/*BUILT*/", `${new Date(ms).toISOString().slice(0, 19)}Z`);
// The phone opens the newest page it has, so the time moves on with every change, and only then.
// "native" in page.html goes up together with NATIVE_LEVEL in LocalPages.kt.
const out = target && !check ? target : asset("sound-studio.html");
const kept = await NodeFSP.readFile(out, "utf8").catch(() => "");
const last = Date.parse(/"t3-page" content="([^;"]+)/.exec(kept)?.[1]) || 0;
await keep(out, kept, kept === built(last) ? kept : built(Math.max(Date.now(), last + 1000)));

// The hidden page that runs the drawn steps of dictation on a phone.
if (!target || check) {
  const page = asset("sound-dictation.html");
  await keep(
    page,
    await NodeFSP.readFile(page, "utf8").catch(() => ""),
    `<!doctype html><meta charset="utf-8" /><script type="module">\n${await pageOf("dictation-page.ts", "dictation-worker.ts")}</script>\n`,
  );
}
