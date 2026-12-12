import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import withLiteUpdates from "./withLiteUpdates.cjs";
import withPlus from "./withT3PlusAndroidControl.cjs";

const require = NodeModule.createRequire(import.meta.url);
const template = NodeChildProcess.execFileSync(
  "tar",
  [
    "-xOf",
    NodePath.join(NodePath.dirname(require.resolve("expo/package.json")), "template.tgz"),
    "package/android/app/build.gradle",
  ],
  { encoding: "utf8" },
);

async function applyGradle(
  plugin: (config: { name: string; slug: string }) => {
    mods: {
      android: {
        appBuildGradle: (props: unknown) => Promise<{ modResults: { contents: string } }>;
      };
    };
  },
  contents: string,
  variant: "lite" | "plus",
) {
  const previous = process.env.APP_VARIANT;
  process.env.APP_VARIANT = variant;
  try {
    const config = plugin({ name: "Test", slug: "test" });
    const result = await config.mods.android.appBuildGradle({
      ...config,
      modRequest: {},
      modResults: { language: "groovy", contents },
    });
    return result.modResults.contents;
  } finally {
    if (previous === undefined) delete process.env.APP_VARIANT;
    else process.env.APP_VARIANT = previous;
  }
}

it("app.config wires both variants through the shared release signing plugin", () => {
  const appConfig = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../app.config.ts"),
    "utf8",
  );
  expect(appConfig).toContain('"./plugins/withLiteUpdates.cjs"');
  expect(appConfig).toContain('"./plugins/withT3PlusAndroidControl.cjs"');
  const lite = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "withLiteUpdates.cjs"),
    "utf8",
  );
  const plus = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "withT3PlusAndroidControl.cjs"),
    "utf8",
  );
  expect(lite).toContain('require("./withPersonalAndroidReleaseSigning.cjs")');
  expect(plus).toContain('require("./withPersonalAndroidReleaseSigning.cjs")');
});

it("names the Gradle signing error for the variant and leaves a stale android/ tree detectable", async () => {
  const lite = await applyGradle(withLiteUpdates, template, "lite");
  expect(lite).toContain(
    'throw new GradleException("T3 Lite release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")',
  );
  expect(lite).toContain('signingConfigs.findByName("localRelease")');
  expect(lite).toContain('srcDir("../../native/lite-update")');
  expect(await applyGradle(withLiteUpdates, lite, "lite")).toBe(lite);

  const plus = await applyGradle(withPlus, template, "plus");
  expect(plus).toContain(
    'throw new GradleException("T3Code+ release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")',
  );
  expect(plus).toContain('implementation(project(":t3plus-android-control"))');
  expect(plus).not.toContain("T3 Lite release builds");
  expect(await applyGradle(withPlus, plus, "plus")).toBe(plus);

  await expect(applyGradle(withLiteUpdates, "dependencies {\n}\n", "lite")).rejects.toThrow(
    /Expo template changed/,
  );
});
