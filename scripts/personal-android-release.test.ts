import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect, it } from "@effect/vitest";
import { updateRoute } from "./lib/update-route.ts";
import {
  collectPersonalAndroidRelease,
  planPersonalAndroidRelease,
  recordPersonalAndroidRelease,
} from "./personal-android-release.ts";

const sourceSha = "a".repeat(40);
const candidate = { runtime: "runtime", updateCertificate: "b".repeat(64) };
const approval = {
  approvalId: "approved-intake-message",
  sourceSha,
  plus: {},
  lite: {
    scope: "shared",
    evidence: {
      candidate,
      installed: {
        ...candidate,
        variant: "lite",
        package: "local.t3.lite",
        privateRouteVerified: true,
      },
    },
  },
} as const;

it("pairs jobs at the same source and picks each distribution independently", () => {
  const { jobs } = planPersonalAndroidRelease(approval);
  expect(jobs).toMatchObject([
    { jobId: `${sourceSha}:plus`, sourceSha, package: "com.t3tools.t3code", action: "apk" },
    {
      jobId: `${sourceSha}:lite`,
      sourceSha,
      package: "local.t3.lite",
      action: "ota",
      proof: candidate,
    },
  ]);
  expect(jobs[0]).not.toHaveProperty("proof");
});

it("records the reason instead of building an unaffected Lite app", () => {
  const plan = planPersonalAndroidRelease({
    ...approval,
    lite: { scope: "plus-only", reason: "Workspace-only navigation" },
  });
  expect(plan.jobs[1]).toMatchObject({ action: "skip", reason: "Workspace-only navigation" });
});

it.each([
  [{ package: "com.t3tools.t3code" }, "installed-variant-mismatch"],
  [{ runtime: "old" }, "runtime-mismatch"],
  [{ updateCertificate: "c".repeat(64) }, "update-certificate-mismatch"],
  [{ privateRouteVerified: false }, "private-route-unverified"],
] as const)("rejects Lite OTA with incompatible evidence %j", (change, reason) => {
  const evidence = approval.lite.evidence;
  const plan = planPersonalAndroidRelease({
    ...approval,
    lite: {
      scope: "shared",
      evidence: { ...evidence, installed: { ...evidence.installed, ...change } },
    },
  });
  expect(plan.jobs[1]).toMatchObject({ action: "apk", reason });
  expect(plan.jobs[1]).not.toHaveProperty("proof");
});

const receipt = {
  plus: {
    variant: "plus" as const,
    package: "com.t3tools.t3code",
    sourceSha,
    runtime: "runtime-plus",
    updateCertificate: "d".repeat(64),
    privateRouteVerified: true,
    installed: true,
  },
  lite: {
    variant: "lite" as const,
    package: "local.t3.lite",
    sourceSha,
    runtime: "runtime-lite",
    updateCertificate: "e".repeat(64),
    privateRouteVerified: true,
    installed: true,
  },
};

const measured = (variant: "plus" | "lite", nativeInputs: readonly string[] = []) => ({
  runtime: receipt[variant].runtime,
  updateCertificate: receipt[variant].updateCertificate,
  nativeInputs,
});

function jobsFor(input: Parameters<typeof collectPersonalAndroidRelease>[0]) {
  const collected = collectPersonalAndroidRelease(input);
  if (collected.kind !== "release") throw new Error("expected a release");
  return planPersonalAndroidRelease(
    { approvalId: "collected", sourceSha, plus: collected.plus, lite: collected.lite },
    collected.surfaces,
  ).jobs;
}

it("an installed receipt alone does not permit OTA", () => {
  const paths = ["apps/mobile/src/App.tsx", "docs/operations/03_release.md"];
  expect(
    jobsFor({ plus: { paths, receipt: receipt.plus }, lite: { paths, receipt: receipt.lite } }),
  ).toMatchObject([
    { action: "apk", reason: "missing-compatibility-evidence" },
    { action: "apk", reason: "missing-compatibility-evidence" },
  ]);
});

it("lets the measured runtime decide, whatever kind of file changed", () => {
  const paths = ["pnpm-lock.yaml", "apps/mobile/modules/t3-camera/index.ts"];
  expect(
    jobsFor({
      plus: { paths, receipt: receipt.plus, candidate: measured("plus") },
      lite: {
        paths,
        receipt: receipt.lite,
        candidate: { ...measured("lite"), runtime: "other-runtime" },
      },
    }),
  ).toMatchObject([
    { action: "ota", reason: null },
    {
      action: "apk",
      reason: "runtime-mismatch",
      detail: "A native dependency changed since the installed build: pnpm-lock.yaml.",
    },
  ]);
});

it("builds an APK for a native file that the fingerprint leaves out", () => {
  const header = "native/libghostty-vt/include/ghostty/vt.h";
  const paths = [header, "apps/mobile/app.config.ts"];
  expect(
    jobsFor({
      plus: { paths, receipt: receipt.plus, candidate: measured("plus") },
      lite: {
        paths,
        receipt: receipt.lite,
        candidate: measured("lite", ["native/libghostty-vt/include"]),
      },
    }),
  ).toMatchObject([
    {
      action: "apk",
      reason: "native-unmeasured",
      detail: `The fingerprint does not cover 1 native file(s) that changed since the installed build: ${header}. Add them to apps/mobile/fingerprint.config.js.`,
    },
    { action: "ota", reason: null },
  ]);
});

it("fails only the app that could not be measured", () => {
  const paths = ["apps/mobile/src/App.tsx"];
  expect(
    jobsFor({
      plus: { paths, receipt: receipt.plus, candidate: measured("plus") },
      lite: { paths, receipt: receipt.lite, measurementError: "timed out" },
    }),
  ).toMatchObject([{ action: "ota" }, { action: "fail", reason: "timed out" }]);
});

it("builds Plus and skips Lite when only the Plus bridge changed", () => {
  const source = "apps/mobile/native/t3plus-android-control/src";
  const paths = Array.from({ length: 5 }, (_, n) => `${source}/main/F${n}.kt`);
  expect(
    jobsFor({
      plus: {
        paths,
        receipt: receipt.plus,
        candidate: { ...measured("plus", [source]), runtime: "new-runtime" },
      },
      lite: { paths, receipt: receipt.lite },
    }),
  ).toMatchObject([
    {
      action: "apk",
      reason: "runtime-mismatch",
      detail: `5 native file(s) changed since the installed build: ${source}/main/F0.kt, ${source}/main/F1.kt, ${source}/main/F2.kt (+2 more).`,
    },
    { action: "skip", reason: "No Lite files changed since the newest release." },
  ]);
});

it("does not reuse a delivered build that the device has not installed", () => {
  const paths = ["apps/mobile/src/App.tsx"];
  expect(
    jobsFor({
      plus: { paths, receipt: { ...receipt.plus, installed: false } },
      lite: { paths, receipt: receipt.lite },
    }),
  ).toMatchObject([
    {
      action: "apk",
      reason: "install-unverified",
      detail: expect.stringContaining("never observed installed"),
    },
    { action: "apk", reason: "missing-compatibility-evidence" },
  ]);
});

it("plans an APK for a delivery-only variant instead of skipping it", () => {
  expect(
    jobsFor({
      plus: { paths: [], receipt: receipt.plus },
      lite: { paths: [], receipt: { ...receipt.lite, installed: false } },
    }),
  ).toMatchObject([
    { action: "skip", reason: "No Plus files changed since the newest release." },
    { action: "apk", reason: "install-unverified" },
  ]);
});

it("records no release when the diff does not touch Android", () => {
  const paths = [
    "apps/server/src/ws.ts",
    "apps/mobile/src/App.test.tsx",
    "apps/mobile-nitro/src/features/home/HomeScreen.tsx",
    "AGENTS.md",
  ];
  expect(
    collectPersonalAndroidRelease({
      plus: { paths, receipt: receipt.plus },
      lite: { paths, receipt: receipt.lite },
    }),
  ).toEqual({ kind: "none", reason: "no-android-surface" });
});

it.effect("records concurrent retries once and rejects a different plan for the same source", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const records = yield* Effect.all(
      [recordPersonalAndroidRelease(dir, approval), recordPersonalAndroidRelease(dir, approval)],
      { concurrency: "unbounded" },
    );
    expect(records.filter((record) => record.created)).toHaveLength(1);
    expect(yield* fs.readDirectory(dir)).toEqual([`${sourceSha}.json`]);
    expect(
      yield* recordPersonalAndroidRelease(dir, { ...approval, approvalId: "different" }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ _tag: "ReleasePlanError" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.each([
  ["apps/mobile/src/App.tsx", "bundle", "bundle"],
  ["apps/mobile/modules/t3-camera/index.ts", "bundle", "bundle"],
  ["packages/thread-graph-dom/src/Graph.tsx", "bundle", "bundle"],
  ["packages/provider-cursor/src/client.ts", "bundle", "bundle"],
  ["packages/source-control-core/src/shared/definition.ts", "bundle", "bundle"],
  ["apps/mobile/modules/t3-terminal/android/src/main/Terminal.kt", "native", "native"],
  [
    "apps/mobile/modules/t3-widget-expiry/android/src/main/res/drawable/tile.png",
    "native",
    "native",
  ],
  ["apps/mobile/modules/t3-camera/android/src/main/Camera.kt", "native", "none"],
  ["apps/mobile/modules/t3-camera/expo-module.config.json", "native", "none"],
  ["apps/mobile/native/t3plus-android-control/src/main/Main.kt", "native", "none"],
  ["apps/mobile/native/lite-update/src/main/Update.kt", "none", "native"],
  ["apps/mobile/assets/android-icon-lite.png", "none", "native"],
  ["apps/mobile/native/t3plus-android-control/src/test/MainTest.kt", "none", "none"],
  ["packages/shared/assets/sound-studio.html", "bundle", "none"],
  ["packages/shared/assets/sound-dictation.html", "bundle", "bundle"],
  ["pnpm-lock.yaml", "unknown", "unknown"],
  ["patches/expo-widgets@58.0.29.patch", "unknown", "unknown"],
  ["third-party-licenses.config.json", "unknown", "unknown"],
  ["apps/server/src/device/deviceToolVersions.json", "bundle", "bundle"],
  ["apps/mobile/modules/t3-camera/ios/Camera.swift", "none", "none"],
  ["apps/mobile/vite.config.ts", "none", "none"],
  ["vite.config.ts", "none", "none"],
  ["package.json", "none", "none"],
  ["apps/server/package.json", "none", "none"],
  ["packages/provider-cursor/src/server/CursorSdk.ts", "none", "none"],
  ["packages/issue-tracker-linear/src/server/LinearApi.graphql.ts", "none", "none"],
  ["packages/issue-tracker-linear/src/shared/issueUrl.ts", "bundle", "bundle"],
  ["packages/sound-studio/src/features/magic.ts", "bundle", "none"],
  ["packages/sound-studio/src/steps.ts", "bundle", "bundle"],
  ["oxlint-plugin-t3code/rules/example.ts", "none", "none"],
  [".github/workflows/ci.yml", "none", "none"],
] as const)("routes %s to Plus as %s and to Lite as %s", (file, plus, lite) => {
  expect(updateRoute(file)).toMatchObject({ plus, lite });
});
