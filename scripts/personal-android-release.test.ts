import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect, it } from "@effect/vitest";
import {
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
