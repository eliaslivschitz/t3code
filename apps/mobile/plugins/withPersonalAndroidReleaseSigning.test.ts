import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import withPersonalAndroidReleaseSigning from "./withPersonalAndroidReleaseSigning.cjs";

const { patchReleaseSigning } = withPersonalAndroidReleaseSigning;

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
  expect(lite).toContain('srcDir("../../native/lite-update")');
  expect(plus).toContain('implementation(project(":t3plus-android-control"))');
  expect(plus).toContain('require("./patchOnce.cjs")');
  expect(
    NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "withPersonalAndroidReleaseSigning.cjs"),
      "utf8",
    ),
  ).toContain('require("./patchOnce.cjs")');
});

it("names the Gradle signing error for the variant and defers a missing keystore", () => {
  const lite = patchReleaseSigning(template, "T3 Lite");
  expect(lite).toContain(
    'throw new GradleException("T3 Lite release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")',
  );
  expect(lite).toContain('signingConfigs.findByName("localRelease")');
  expect(lite).toContain("if (t3PlusSigningDir != null && t3PlusSigningError == null)");
  const setupStart = lite.indexOf("def t3PlusSigningDir");
  const whenReady = lite.indexOf("gradle.taskGraph.whenReady", setupStart);
  const beforeReady = lite.slice(setupStart, whenReady);
  expect(beforeReady).toContain("must contain keystore.properties");
  expect(beforeReady).toContain("missing keystore file");
  expect(beforeReady).not.toContain("throw new GradleException");
  expect(lite.slice(whenReady, lite.indexOf("\nandroid {", whenReady))).toContain(
    "throw new GradleException(t3PlusSigningError)",
  );
  expect(patchReleaseSigning(lite, "T3 Lite")).toBe(lite);

  const plus = patchReleaseSigning(template, "T3Code+");
  expect(plus).toContain(
    'throw new GradleException("T3Code+ release builds require T3CODE_PLUS_SIGNING_DIR with keystore.properties and keystore file")',
  );
  expect(plus).not.toContain("T3 Lite release builds");
  expect(patchReleaseSigning(plus, "T3Code+")).toBe(plus);

  expect(() => patchReleaseSigning("dependencies {\n}\n", "T3 Lite")).toThrow(
    /Expo template changed/,
  );
});
