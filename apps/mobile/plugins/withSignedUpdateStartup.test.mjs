import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import withPlus from "./withT3PlusAndroidControl.cjs";
import withLite from "./withLiteUpdates.cjs";

const require = NodeModule.createRequire(import.meta.url);
const template = NodeChildProcess.execFileSync(
  "tar",
  [
    "-xOf",
    NodePath.join(NodePath.dirname(require.resolve("expo/package.json")), "template.tgz"),
    "package/android/app/src/main/java/com/helloworld/MainApplication.kt",
  ],
  { encoding: "utf8" },
).replaceAll("\r\n", "\n");

it.each([
  ["plus", withPlus],
  ["lite", withLite],
])("installs the %s interceptor before Expo on incremental prebuild", async (variant, plugin) => {
  const config = plugin({ name: "Test", slug: "test" });
  const old =
    variant === "plus"
      ? template.replace(
          "super.onCreate()",
          "super.onCreate()\n    com.t3tools.t3code.plus.control.PlusUpdateArchive.install(this)",
        )
      : template.replace(
          "  override fun onCreate() {",
          `  override fun attachBaseContext(base: android.content.Context) {
    super.attachBaseContext(base)
    com.t3tools.updates.SignedUpdateArchive.install(this, "updates.t3lite.invalid") {
      externalMediaDirs.firstOrNull()?.let { java.io.File(it, "release.t3update") }
    }
    com.facebook.react.modules.network.OkHttpClientProvider.getOkHttpClient()
  }

  override fun onCreate() {`,
        );
  const apply = async (contents) =>
    (
      await config.mods.android.mainApplication({
        ...config,
        modRequest: {},
        modResults: { contents, language: "kt" },
      })
    ).modResults.contents;
  const generated = await apply(old);
  // Tailscale goes first: the interceptor builds an HTTP client, which keeps its proxy.
  const tailnet = `    com.t3tools.tailnet.Tailnet.install(this, "t3${variant}-android")\n`;
  const updates = `    com.t3tools.updates.UpdateArchiveImporter.install(this, "updates.t3${variant}.invalid")`;
  expect(generated).toContain(`super.attachBaseContext(base)\n${tailnet}${updates}\n  }`);
  expect(generated.match(/override fun attachBaseContext/g)).toHaveLength(1);
  expect(generated).not.toContain("externalMediaDirs");
  expect(generated).not.toContain("PlusUpdateArchive.install");
  const lastRelease = generated
    .replace(tailnet, "")
    .replace(updates, `${updates} { com.t3tools.t3code.plus.control.Tailnet.configure(this, it) }`);
  expect(await apply(lastRelease)).toBe(generated);
  expect(await apply(generated)).toBe(generated);
  expect(await apply(template)).toBe(generated);
});

it("registers the Lite provider, package visibility, and native sources on prebuild", async () => {
  const config = withLite({ name: "Test", slug: "test" });
  const modRequest = {};
  const mergeManifest = async (manifest) =>
    (
      await config.mods.android.manifest({
        ...config,
        modRequest,
        modResults: { manifest },
      })
    ).modResults.manifest;
  const manifest = await mergeManifest({
    application: [{ $: { "android:name": ".MainApplication" } }],
  });
  expect((await mergeManifest(manifest)).application[0].provider).toEqual([
    {
      $: {
        "android:name": "com.t3tools.updates.LiteUpdateProvider",
        "android:authorities": "local.t3.lite.signedupdates",
        "android:exported": "true",
      },
    },
  ]);
  expect(manifest.queries.flatMap((entry) => entry.package)).toContainEqual({
    $: { "android:name": "com.t3tools.t3code" },
  });
  const appGradle = NodeChildProcess.execFileSync(
    "tar",
    [
      "-xOf",
      NodePath.join(NodePath.dirname(require.resolve("expo/package.json")), "template.tgz"),
      "package/android/app/build.gradle",
    ],
    { encoding: "utf8" },
  );
  const mergeGradle = async (contents) =>
    (
      await config.mods.android.appBuildGradle({
        ...config,
        modRequest,
        modResults: { language: "groovy", contents },
      })
    ).modResults.contents;
  const generated = await mergeGradle(appGradle);
  expect(generated).toContain('srcDir("../../native/lite-update")');
  expect(generated).toContain('srcDir("../../native/update-archive")');
  expect(generated).toContain('implementation project(":expo-updates")');
  expect(await mergeGradle(generated)).toBe(generated);
});
