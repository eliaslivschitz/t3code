import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect, it } from "@effect/vitest";
import {
  classifyAndroidReleasePath,
  collectPersonalAndroidRelease,
  planPersonalAndroidRelease,
  recordPersonalAndroidRelease,
} from "./personal-android-release.ts";

const sourceSha = "a".repeat(40);
const candidate = { runtime: "runtime", updateCertificate: "b".repeat(64) };
const approval = {
  approvalId: "approved-intake-message",
  sourceSha,
  plus: { nativeChanged: true },
  lite: {
    scope: "shared",
    evidence: {
      nativeChanged: false,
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
  expect(planPersonalAndroidRelease(approval).jobs).toMatchObject([
    { jobId: `${sourceSha}:plus`, sourceSha, package: "com.t3tools.t3code", action: "apk" },
    { jobId: `${sourceSha}:lite`, sourceSha, package: "local.t3.lite", action: "ota" },
  ]);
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

it("an installed receipt alone does not permit OTA", () => {
  const collected = collectPersonalAndroidRelease({
    plus: {
      paths: ["apps/mobile/src/App.tsx", "docs/operations/03_release.md"],
      receipt: receipt.plus,
    },
    lite: {
      paths: ["apps/mobile/src/App.tsx", "docs/operations/03_release.md"],
      receipt: receipt.lite,
    },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(
    planPersonalAndroidRelease(
      { approvalId: "collected", sourceSha, plus: collected.plus, lite: collected.lite },
      collected.surfaces,
    ).jobs,
  ).toMatchObject([
    { action: "apk", reason: "missing-compatibility-evidence" },
    { action: "apk", reason: "missing-compatibility-evidence" },
  ]);
});

it("permits OTA only when a separate candidate matches the installed receipt", () => {
  const collected = collectPersonalAndroidRelease({
    plus: {
      paths: ["apps/mobile/src/App.tsx"],
      receipt: receipt.plus,
      candidate: {
        runtime: receipt.plus.runtime,
        updateCertificate: receipt.plus.updateCertificate,
      },
    },
    lite: {
      paths: ["apps/mobile/src/App.tsx"],
      receipt: receipt.lite,
      candidate: { runtime: "other-runtime", updateCertificate: receipt.lite.updateCertificate },
    },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(
    planPersonalAndroidRelease({
      approvalId: "collected",
      sourceSha,
      plus: collected.plus,
      lite: collected.lite,
    }).jobs,
  ).toMatchObject([
    { action: "ota", reason: null },
    { action: "apk", reason: "runtime-mismatch" },
  ]);
});

it("builds Plus and skips Lite when only the Plus bridge changed", () => {
  const collected = collectPersonalAndroidRelease({
    plus: {
      paths: ["apps/mobile/native/t3plus-android-control/src/Main.kt"],
      receipt: receipt.plus,
    },
    lite: {
      paths: ["apps/mobile/native/t3plus-android-control/src/Main.kt"],
      receipt: receipt.lite,
    },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(
    planPersonalAndroidRelease({
      approvalId: "collected",
      sourceSha,
      plus: collected.plus,
      lite: collected.lite,
    }).jobs,
  ).toMatchObject([
    { action: "apk", reason: "native-change" },
    { action: "skip", reason: "No Lite files changed since the installed receipt." },
  ]);
});

it("ignores mobile-nitro files when planning personal Plus and Lite releases", () => {
  expect(classifyAndroidReleasePath("apps/mobile-nitro/src/features/home/HomeScreen.tsx")).toBe(
    "irrelevant",
  );
  expect(
    collectPersonalAndroidRelease({
      plus: {
        paths: ["apps/mobile-nitro/src/features/home/HomeScreen.tsx"],
        receipt: receipt.plus,
      },
      lite: {
        paths: ["apps/mobile-nitro/src/features/home/HomeScreen.tsx"],
        receipt: receipt.lite,
      },
    }),
  ).toEqual({ kind: "none", reason: "no-android-surface" });
});

it("fails closed to an APK when a path is outside the known surfaces", () => {
  const collected = collectPersonalAndroidRelease({
    plus: { paths: ["pnpm-lock.yaml"], receipt: receipt.plus },
    lite: { paths: ["pnpm-lock.yaml"], receipt: receipt.lite },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(
    planPersonalAndroidRelease({
      approvalId: "collected",
      sourceSha,
      plus: collected.plus,
      lite: collected.lite,
    }).jobs,
  ).toMatchObject([
    { action: "apk", reason: "unclassified-path" },
    { action: "apk", reason: "unclassified-path" },
  ]);
});

it("does not reuse a delivered build that the device has not installed", () => {
  const collected = collectPersonalAndroidRelease({
    plus: {
      paths: ["apps/mobile/src/App.tsx"],
      receipt: { ...receipt.plus, installed: false },
    },
    lite: {
      paths: ["apps/mobile/src/App.tsx"],
      receipt: receipt.lite,
    },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(
    planPersonalAndroidRelease({
      approvalId: "collected",
      sourceSha,
      plus: collected.plus,
      lite: collected.lite,
    }).jobs,
  ).toMatchObject([
    { action: "apk", reason: "install-unverified" },
    { action: "apk", reason: "missing-compatibility-evidence" },
  ]);
});

it("plans an APK for a delivery-only variant instead of skipping it", () => {
  const collected = collectPersonalAndroidRelease({
    plus: { paths: [], receipt: { ...receipt.plus, installed: true } },
    lite: { paths: [], receipt: { ...receipt.lite, installed: false } },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(
    planPersonalAndroidRelease({
      approvalId: "collected",
      sourceSha,
      plus: collected.plus,
      lite: collected.lite,
    }).jobs,
  ).toMatchObject([
    { action: "skip", reason: "No Plus files changed since the installed receipt." },
    { action: "apk", reason: "install-unverified" },
  ]);
});

it("records no release when the diff does not touch Android", () => {
  expect(
    collectPersonalAndroidRelease({
      plus: {
        paths: ["apps/server/src/ws.ts", "apps/mobile/src/App.test.tsx"],
        receipt: receipt.plus,
      },
      lite: {
        paths: ["apps/server/src/ws.ts", "apps/mobile/src/App.test.tsx"],
        receipt: receipt.lite,
      },
    }),
  ).toEqual({ kind: "none", reason: "no-android-surface" });
});

it("classifies packages/project-dashboard-dom changes as Android bundle updates", () => {
  const collected = collectPersonalAndroidRelease({
    plus: {
      paths: ["packages/project-dashboard-dom/src/ProjectDashboardDom.tsx"],
      receipt: receipt.plus,
      candidate: {
        runtime: receipt.plus.runtime,
        updateCertificate: receipt.plus.updateCertificate,
      },
    },
    lite: {
      paths: ["packages/project-dashboard-dom/src/ProjectDashboardDom.tsx"],
      receipt: receipt.lite,
      candidate: {
        runtime: receipt.lite.runtime,
        updateCertificate: receipt.lite.updateCertificate,
      },
    },
  });
  expect(collected.kind).toBe("release");
  if (collected.kind !== "release") return;
  expect(collected.surfaces.plus).toEqual({
    native: [],
    bundle: ["packages/project-dashboard-dom/src/ProjectDashboardDom.tsx"],
    unclassified: [],
  });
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

it("marks non-bundled lint and server source-control paths irrelevant while keeping bundled paths relevant", () => {
  for (const file of [
    "oxlint-plugin-t3code/rules/example.ts",
    "packages/source-control-github/src/server/driver.ts",
    "packages/source-control-core/src/server/SourceControlHost.ts",
    "packages/source-control-testing/src/TestSourceControlHost.ts",
    "packages/source-control-github/schema/github.graphql",
    "packages/source-control-github/scripts/measure-pr-preview.ts",
    "apps/mobile-nitro/src/App.tsx",
    "infra/relay/src/index.ts",
    "evals/thread-titles/run.ts",
    "packages/effect-acp/src/index.ts",
    "packages/provider-cursor/src/server/CursorSdk.ts",
    "packages/provider-acp/src/index.ts",
  ]) {
    expect(classifyAndroidReleasePath(file)).toBe("irrelevant");
  }
  for (const file of [
    "third-party-licenses.config.json",
    "packages/source-control-definitions/src/registry.ts",
    "packages/source-control-github/src/shared/definition.ts",
    "packages/source-control-core/src/shared/definition.ts",
    "packages/provider-cursor/src/client.ts",
    "pnpm-lock.yaml",
    "package.json",
    "pnpm-workspace.yaml",
  ]) {
    expect(classifyAndroidReleasePath(file)).not.toBe("irrelevant");
  }
  expect(classifyAndroidReleasePath("packages/thread-graph-dom/src/Graph.tsx")).toBe("bundle");
});

it("names the actual trigger of every APK job", () => {
  const plan = (plus: readonly string[], lite: readonly string[], plusReceipt = receipt.plus) => {
    const collected = collectPersonalAndroidRelease({
      plus: { paths: plus, receipt: plusReceipt },
      lite: { paths: lite, receipt: receipt.lite },
    });
    if (collected.kind !== "release") throw new Error("expected a release");
    return planPersonalAndroidRelease(
      { approvalId: "collected", sourceSha, plus: collected.plus, lite: collected.lite },
      collected.surfaces,
    ).jobs;
  };
  const native = Array.from({ length: 5 }, (_, n) => `apps/mobile/android/app/f${n}.gradle`);
  expect(plan(native, native)[0]).toMatchObject({
    reason: "native-change",
    detail:
      "5 native file(s) changed since the installed build: apps/mobile/android/app/f0.gradle, apps/mobile/android/app/f1.gradle, apps/mobile/android/app/f2.gradle (+2 more).",
  });
  expect(plan(["pnpm-lock.yaml", "apps/mobile/app.config.ts"], [])[0]).toMatchObject({
    detail: expect.stringMatching(
      /^1 native file\(s\) changed since the installed build: apps\/mobile\/app\.config\.ts; 1 changed file\(s\) fall outside .*pnpm-lock\.yaml\.$/,
    ),
  });
  expect(plan(["pnpm-lock.yaml"], [])[0]).toMatchObject({
    reason: "unclassified-path",
    detail: expect.stringContaining("pnpm-lock.yaml"),
  });
  expect(
    plan(["apps/mobile/src/a.ts"], [], { ...receipt.plus, installed: false })[0],
  ).toMatchObject({
    reason: "install-unverified",
    detail: expect.stringContaining("never observed installed"),
  });
});
