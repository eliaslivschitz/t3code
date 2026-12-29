// oxlint-disable effecttsgo/any-unknown-in-error-context, effecttsgo/global-date-in-effect, effecttsgo/global-timers, effecttsgo/node-builtin-import -- build and release tooling is a plain Node script that runs outside an Effect service.
import { approvalFromGit, planPersonalAndroidRelease } from "./personal-android-release.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { afterAll, beforeAll, expect, it, vi } from "@effect/vitest";
import JSZip from "jszip";

beforeAll(() => vi.stubEnv("T3_ANDROID_RELEASE_OBSERVATIONS", undefined));
afterAll(() => vi.unstubAllEnvs());

import {
  certificateFingerprint,
  readApkRuntime,
  readVariantCertificateFingerprint,
} from "./lib/android-candidate-proof.ts";
import {
  type AndroidBridgeClient,
  callAcpMcpTool,
  confirmDeliveryState,
  DeliveryQueueError,
  deliveryUpdateApplies,
  drainDeliveryQueue,
  enqueueDeliveryItem,
  reconcileQueuedUpdate,
  getDeliveryQueueStatus,
  makeMcpAndroidBridgeClient,
  sha256File,
} from "./lib/android-delivery-queue.ts";
import {
  classifyBuildExit,
  clearBuildOutcome,
  hasFailureRecordSince,
  initialAttemptedShaForRestart,
  isSkippedBuildOutcome,
  MAX_CONSECUTIVE_LOCK_SKIPS,
  MAX_EXTERNAL_BUILD_MS,
  SUPERSEDE_RELEVANT_COMMIT_THRESHOLD,
  WORKTREE_BUSY_BACKOFF_MS,
  confirmProcessStop,
  createWatcherHeartbeatWriter,
  killProcessTree,
  MainReleaseWatchController,
  readAttemptOutcome,
  readBuildOutcome,
  readSkippedBuildReason,
  WATCHER_HEARTBEAT_INTERVAL_MS,
  writeSkippedBuildOutcome,
  writeWatcherHeartbeat,
  rotateLegacyUtf16Log,
  runWatcherLoop,
  watchRestartOptions,
  writeBuildOutcome,
  type RunningBuildHandle,
  type WatcherEvent,
} from "./lib/android-release-watcher.ts";
import { appChangesSince, countRelevantCommitsSince } from "./lib/android-relevant-commits.ts";
import {
  allocateAndroidVersionCode,
  DEFAULT_VERSION_FLOORS,
  isProcessAlive,
  renameReplacing,
  withFileLock,
} from "./lib/android-version-allocator.ts";
import { ignoreBrokenPipe, stateDirFromArgs } from "./watch-personal-android-release.ts";
import {
  assertWorktreeNativeDeps,
  corepackCommand,
  createBuildProgressTracker,
  deleteQuarantinedReleaseWorktree,
  escalateReleaseFailure,
  executePairedReleaseJobs,
  PipelineError,
  pathsDeletedAfterLockRelease,
  pruneOtherReleaseWorktrees,
  quarantineReleaseWorktree,
  releaseInstallCache,
  releaseSkipReason,
  removeReleaseWorktree,
  resolveCorepackEntry,
  resolveInstallSpawn,
  worktreeCleanupDecision,
  worktreePathIsReusable,
  worktreePendingMessage,
  runLoggedCommand,
  readCommittedAndroidVersionFloor,
  redactOwnerAlertText,
  releaseFailureDisposition,
  mergeReleaseObservations,
  syncReleaseObservations,
  retryUnacknowledgedAlerts,
} from "./run-personal-android-release.ts";

function thrownMessage(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const message = cause.message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(cause);
}

function windowsCommandEnv(bin: string): Record<string, string> {
  return {
    PATH: bin,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
    COMSPEC: process.env.COMSPEC ?? "C:\\Windows\\System32\\cmd.exe",
  };
}

const isPipelineError = Schema.is(PipelineError);

const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const CERT_FP = "a".repeat(64);
const ARTIFACT_SHA = "f".repeat(64);

it.effect(
  "falls back to full APKs for absent or malformed receipts and prunes only acknowledged alerts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped(),
        receipts = path.join(dir, "installed.json"),
        observations = path.join(dir, "observations.json");
      for (const malformed of [false, true]) {
        if (malformed) yield* fs.writeFileString(receipts, "{");
        const plan = yield* approvalFromGit(SHA_1, receipts, undefined);
        expect(plan.kind).toBe("release");
      }
      const ack = "abcdef012345-123-terminal-deadbeef.json";
      yield* fs.makeDirectory(path.join(dir, "alerts"));
      yield* fs.writeFileString(path.join(dir, "alerts", ack), "{}");
      yield* fs.writeFileString(
        path.join(dir, "acknowledged-alerts.json"),
        JSON.stringify([ack, "../installed.json"]),
      );
      yield* fs.writeFileString(observations, "{");
      yield* syncReleaseObservations(dir, receipts, observations);
      expect(yield* fs.exists(path.join(dir, "alerts", ack))).toBe(false);
      expect(yield* fs.readFileString(receipts)).toBe("{");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("sends what differs from the newest release, not from the installed APK", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = yield* fs.makeTempDirectoryScoped();
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const git = (...args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
    const commit = Effect.fn("commit")(function* (file: string, content: string) {
      yield* fs.makeDirectory(path.dirname(path.join(repoRoot, file)), { recursive: true });
      yield* fs.writeFileString(path.join(repoRoot, file), content);
      git("add", "-A");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", content);
      return git("rev-parse", "HEAD");
    });
    git("init");
    const installed = yield* commit("apps/mobile/src/App.tsx", "before");
    const update = yield* commit("apps/mobile/src/App.tsx", "after");
    const docsOnly = yield* commit("docs/readme.md", "docs");
    const undone = yield* commit("apps/mobile/src/App.tsx", "before");
    const docsAgain = yield* commit("docs/readme.md", "docs again");
    const candidate = { runtime: "rt-1", updateCertificate: CERT_FP };
    const proof = (variant: "plus" | "lite") => ({
      ...candidate,
      variant,
      package: variant === "plus" ? "com.t3tools.t3code" : "local.t3.lite",
      sourceSha: installed,
      privateRouteVerified: true,
      installed: true,
    });
    const receipts = path.join(stateDir, "installed.json");
    const write = (installedPlus: object, candidates: object) =>
      fs.writeFileString(
        receipts,
        JSON.stringify({
          plus: { ...proof("plus"), ...installedPlus },
          lite: proof("lite"),
          candidates,
        }),
      );
    const measured = { plus: candidate, lite: candidate };
    yield* write({}, measured);
    const plannedJobs = Effect.fn("plannedJobs")(function* (
      sourceSha: string,
      apks: ReadonlyArray<string> = [],
    ) {
      const plan = yield* approvalFromGit(sourceSha, receipts, undefined, { repoRoot, apks });
      return plan.kind === "release"
        ? planPersonalAndroidRelease(plan.approval, plan.surfaces).jobs
        : [];
    });
    const planned = (sourceSha: string, apks?: ReadonlyArray<string>) =>
      plannedJobs(sourceSha, apks).pipe(
        Effect.map((jobs) => (jobs.length > 0 ? jobs.map((job) => job.action) : "none")),
      );
    expect(yield* planned(docsOnly)).toEqual(["ota", "ota"]);
    expect(yield* planned(undone)).toBe("none");
    // Not knowing what changed is no reason to send nothing.
    yield* write({ sourceSha: SHA_2 }, measured);
    expect((yield* planned(undone).pipe(Effect.flip)).message).toContain("git diff");
    yield* write({}, measured);

    const release = Effect.fn("release")(function* (
      variant: "plus" | "lite",
      kind: "apk" | "ota",
      sourceSha = update,
    ) {
      const artifactPath = path.join(stateDir, kind);
      yield* fs.writeFileString(artifactPath, kind);
      yield* enqueueDeliveryItem(stateDir, {
        jobId: `${sourceSha}:${variant}`,
        sourceSha,
        variant,
        package: proof(variant).package,
        kind,
        artifactPath,
        artifactSha256: NodeCrypto.createHash("sha256").update(kind).digest("hex"),
        runtimeVersion: candidate.runtime,
        updateCertificate: CERT_FP,
        ...(kind === "apk" ? { versionCode: 2 } : {}),
      });
    });
    yield* release("plus", "ota");
    expect(yield* planned(docsOnly)).toEqual(["skip", "ota"]);
    expect(yield* planned(undone)).toEqual(["ota", "skip"]);

    // An APK with another native part was installed meanwhile, so the update no longer fits.
    yield* write({ runtime: "rt-2" }, measured);
    expect(yield* planned(docsOnly)).toEqual(["apk", "ota"]);
    yield* write({}, measured);
    yield* fs.writeFileString(path.join(stateDir, "ota"), "damaged");
    expect(yield* planned(docsOnly)).toEqual(["ota", "ota"]);

    yield* release("plus", "apk");
    yield* release("lite", "apk");
    yield* fs.remove(receipts);
    expect(yield* planned(docsOnly)).toBe("none");
    expect(yield* planned(undone)).toEqual(["apk", "apk"]);

    // The owner installed Plus while Lite was still being built, and then Lite failed.
    yield* release("plus", "apk", installed);
    yield* write({ sourceSha: update }, measured);
    expect(yield* planned(update)).toEqual(["skip", "ota"]);

    // An APK with this native part waits for the owner. An update follows it if the phone can get it.
    yield* release("plus", "apk", docsOnly);
    yield* write({ runtime: "rt-0" }, measured);
    expect(yield* planned(undone)).toEqual(["apk", "ota"]);
    const waiting = [NodeCrypto.createHash("sha256").update("apk").digest("hex")];
    expect((yield* plannedJobs(undone, waiting))[0]).toMatchObject({
      action: "ota",
      since: docsOnly,
      proof: candidate,
      detail: expect.stringContaining("APK vc2, which is installed first"),
    });
    // It cannot follow an APK with another native part.
    yield* write({ runtime: "rt-0" }, { ...measured, plus: { ...candidate, runtime: "rt-2" } });
    expect(yield* planned(undone, waiting)).toEqual(["apk", "ota"]);
    yield* write({ runtime: "rt-0" }, measured);
    yield* release("plus", "ota", undone);
    expect(yield* planned(docsAgain, waiting)).toEqual(["skip", "ota"]);

    // Numbers that someone left in the file do not replace a measurement.
    yield* write({}, measured);
    const elsewhere = yield* approvalFromGit(update, receipts, undefined, {
      repoRoot,
      measureCandidates: true,
    }).pipe(Effect.flip);
    expect(elsewhere.message).toContain("in its own checkout");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("takes the fingerprint of a finished APK from the APK", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const apk = path.join(yield* fs.makeTempDirectoryScoped(), "app.apk");
    const pack = Effect.fn("pack")(function* (entry: string) {
      const zip = new JSZip().file(entry, "abc\n");
      yield* fs.writeFile(
        apk,
        yield* Effect.promise(() => zip.generateAsync({ type: "uint8array" })),
      );
    });
    yield* pack("assets/fingerprint");
    expect(yield* readApkRuntime(apk)).toBe("abc");
    yield* pack("assets/other");
    expect((yield* readApkRuntime(apk).pipe(Effect.flip)).message).toContain("no runtime");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("merges confirmed observations once and preserves a newer installed APK", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const receipts = path.join(dir, "installed.json"),
      observations = path.join(dir, "observations.json");
    const proof = {
      variant: "plus",
      package: "com.t3tools.t3code",
      sourceSha: SHA_1,
      runtime: "r1",
      updateCertificate: CERT_FP,
      artifactSha256: ARTIFACT_SHA,
      versionCode: 64,
      installed: true,
      privateRouteVerified: true,
    };
    yield* fs.writeFileString(
      receipts,
      JSON.stringify({ plus: { versionCode: 63 }, lite: { installed: false } }),
    );
    yield* fs.writeFileString(observations, JSON.stringify({ plus: proof }));
    yield* mergeReleaseObservations(receipts, observations);
    const first = yield* fs.readFileString(receipts);
    expect(JSON.parse(first)).toEqual({ plus: proof, lite: { installed: false } });
    yield* fs.writeFileString(
      observations,
      JSON.stringify({
        plus: {
          ...proof,
          sourceSha: SHA_2,
          artifactSha256: "2".repeat(64),
          updateId: "imported-only",
        },
      }),
    );
    yield* mergeReleaseObservations(receipts, observations);
    expect(yield* fs.readFileString(receipts)).toBe(first);
    yield* fs.writeFileString(
      observations,
      JSON.stringify({ plus: { ...proof, artifactSha256: "1".repeat(64), versionCode: 62 } }),
    );
    yield* mergeReleaseObservations(receipts, observations);
    expect(yield* fs.readFileString(receipts)).toBe(first);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "computes deterministic 64-char SHA-256 fingerprints for Plus and Lite update certs",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const repoRoot = path.resolve(import.meta.dirname, "..");
      const plusFp = yield* readVariantCertificateFingerprint(repoRoot, "plus");
      const liteFp = yield* readVariantCertificateFingerprint(repoRoot, "lite");
      expect(plusFp).toMatch(/^[0-9a-f]{64}$/);
      expect(liteFp).toMatch(/^[0-9a-f]{64}$/);
      expect(plusFp).not.toBe(liteFp);

      const fs = yield* FileSystem.FileSystem;
      const plusPem = yield* fs.readFileString(
        path.join(repoRoot, "apps/mobile/native/t3plus-android-control/update-certificate.pem"),
      );
      expect(certificateFingerprint(plusPem)).toBe(plusFp);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "allocates monotonic versionCodes with lock and never reuses across different content",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped();

      const first = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_1,
      });
      const plusFloor = DEFAULT_VERSION_FLOORS["com.t3tools.t3code"];
      const liteFloor = DEFAULT_VERSION_FLOORS["local.t3.lite"];
      expect(first.versionCode).toBe(plusFloor + 1);
      expect(first.reused).toBe(false);

      // Same SHA + content reuses allocation idempotently.
      const repeat = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_1,
      });
      expect(repeat.versionCode).toBe(plusFloor + 1);
      expect(repeat.reused).toBe(true);

      // Different SHA gets strictly higher versionCode.
      const second = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_2,
      });
      expect(second.versionCode).toBe(plusFloor + 2);
      expect(second.reused).toBe(false);

      // Parallel allocations for distinct content keys never collide.
      const [p1, p2, p3] = yield* Effect.all(
        [
          allocateAndroidVersionCode({
            stateDir,
            packageName: "local.t3.lite",
            sourceSha: SHA_1,
            contentKey: "lite-a",
          }),
          allocateAndroidVersionCode({
            stateDir,
            packageName: "local.t3.lite",
            sourceSha: SHA_1,
            contentKey: "lite-b",
          }),
          allocateAndroidVersionCode({
            stateDir,
            packageName: "local.t3.lite",
            sourceSha: SHA_2,
            contentKey: "lite-c",
          }),
        ],
        { concurrency: "unbounded" },
      );
      expect([p1.versionCode, p2.versionCode, p3.versionCode].sort((a, b) => a - b)).toEqual([
        liteFloor + 1,
        liteFloor + 2,
        liteFloor + 3,
      ]);

      const floored = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: "3".repeat(40),
        floorVersionCode: second.versionCode + 10,
      });
      expect(floored.versionCode).toBe(second.versionCode + 11);

      // Flooring against installed.json per variant survives losing version-codes.json
      // and never reuses a stale code at or below what is installed.
      const path = yield* Path.Path;
      const installedStateDir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(installedStateDir, "installed.json"),
        JSON.stringify({
          plus: { package: "com.t3tools.t3code", versionCode: 84, installed: true },
          lite: { package: "local.t3.lite", versionCode: 47, installed: true },
        }),
      );
      const plusFromInstalled = yield* allocateAndroidVersionCode({
        stateDir: installedStateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_1,
      });
      const liteFromInstalled = yield* allocateAndroidVersionCode({
        stateDir: installedStateDir,
        packageName: "local.t3.lite",
        sourceSha: SHA_1,
      });
      expect(plusFromInstalled.versionCode).toBe(85);
      expect(liteFromInstalled.versionCode).toBe(48);

      // If installed.json advances above an existing allocation in version-codes.json, bump past it.
      yield* fs.writeFileString(
        path.join(installedStateDir, "installed.json"),
        JSON.stringify({
          plus: { package: "com.t3tools.t3code", versionCode: 90, installed: true },
          lite: { package: "local.t3.lite", versionCode: 47, installed: true },
        }),
      );
      const plusPastInstalled = yield* allocateAndroidVersionCode({
        stateDir: installedStateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_1,
      });
      expect(plusPastInstalled.versionCode).toBe(91);
      expect(plusPastInstalled.reused).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "queues Fold 8 deliveries while offline, drains on reconnect, and only promotes installed.json after confirmation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();

      yield* enqueueDeliveryItem(stateDir, {
        jobId: `${SHA_1}:plus`,
        sourceSha: SHA_1,
        variant: "plus",
        package: "com.t3tools.t3code",
        kind: "ota",
        artifactPath: "C:/artifacts/plus.t3update",
        artifactSha256: ARTIFACT_SHA,
        runtimeVersion: "rt-1",
        updateCertificate: CERT_FP,
        updateId: "upd-1",
      });
      yield* enqueueDeliveryItem(stateDir, {
        jobId: `${SHA_1}:lite`,
        sourceSha: SHA_1,
        variant: "lite",
        package: "local.t3.lite",
        kind: "apk",
        artifactPath: "C:/artifacts/lite.apk",
        artifactSha256: ARTIFACT_SHA,
        runtimeVersion: "rt-lite-1",
        updateCertificate: CERT_FP,
        versionCode: 24,
      });

      const calls: Array<unknown> = [];
      let connected = false;
      const bridge: AndroidBridgeClient = {
        listDevices: Effect.sync(() =>
          connected ? [{ clientId: "fold8-client", deviceName: "Fold 8", appVariant: "plus" }] : [],
        ),
        pushFile: (input) =>
          Effect.sync(() => {
            if (input.localPath.endsWith("lite.apk")) {
              const queued = JSON.parse(
                NodeFS.readFileSync(path.join(stateDir, "delivery-queue.json"), "utf8"),
              ) as { items: Array<{ jobId: string; state: string }> };
              expect(queued.items.find((item) => item.jobId === `${SHA_1}:plus`)?.state).toBe(
                "delivered",
              );
            }
            calls.push({ tool: "android_push_file", input });
            return { ok: true };
          }),
        act: (input) =>
          Effect.sync(() => {
            calls.push({ tool: "android_act", input });
            return { ok: true };
          }),
      };

      // Offline: stays queued with zero bridge pushes.
      const offlineResult = yield* drainDeliveryQueue({ stateDir, bridge });
      expect(offlineResult).toEqual({ deviceConnected: false, delivered: [], remaining: 2 });
      expect(calls).toHaveLength(0);

      // Online: drains Plus OTA + 2-step Lite APK.
      connected = true;
      const onlineResult = yield* drainDeliveryQueue({ stateDir, bridge });
      expect(onlineResult).toEqual({
        deviceConnected: true,
        clientId: "fold8-client",
        delivered: [`${SHA_1}:plus`, `${SHA_1}:lite`],
        remaining: 0,
      });
      expect(calls).toEqual([
        {
          tool: "android_push_file",
          input: {
            clientId: "fold8-client",
            localPath: "C:/artifacts/plus.t3update",
            updateTarget: "plus",
          },
        },
        {
          tool: "android_push_file",
          input: {
            clientId: "fold8-client",
            localPath: "C:/artifacts/lite.apk",
            phonePath: `cache:/t3-lite-${SHA_1.slice(0, 10)}-vc24.apk`,
          },
        },
        {
          tool: "android_act",
          input: {
            clientId: "fold8-client",
            method: "installApk",
            params: {
              apkTarget: "lite",
              path: `cache:/t3-lite-${SHA_1.slice(0, 10)}-vc24.apk`,
              sha256: ARTIFACT_SHA,
            },
          },
        },
      ]);

      // Delivered does not yet write installed.json.
      expect(yield* fs.exists(path.join(stateDir, "installed.json"))).toBe(false);

      // Rejects ota_activated on an APK job.
      const badConfirm = yield* confirmDeliveryState({
        stateDir,
        jobId: `${SHA_1}:lite`,
        state: "ota_activated",
      }).pipe(Effect.flip);
      expect(badConfirm).toBeInstanceOf(DeliveryQueueError);

      const runLock = path.join(stateDir, "run.lock");
      yield* fs.writeFileString(
        runLock,
        JSON.stringify({
          pid: process.pid,
          token: "build",
          acquiredAt: DateTime.formatIso(yield* DateTime.now),
        }),
      );
      const confirmation = yield* confirmDeliveryState({
        stateDir,
        jobId: `${SHA_1}:lite`,
        state: "installed",
      }).pipe(Effect.timeoutOption("250 millis"));
      expect(confirmation._tag).toBe("None");
      expect(yield* fs.exists(path.join(stateDir, "installed.json"))).toBe(false);
      yield* fs.remove(runLock);
      // Confirming ota_activated / installed updates queue and promotes installed.json.
      yield* confirmDeliveryState({ stateDir, jobId: `${SHA_1}:plus`, state: "ota_activated" });
      yield* confirmDeliveryState({ stateDir, jobId: `${SHA_1}:lite`, state: "installed" });

      const status = yield* getDeliveryQueueStatus(stateDir);
      expect(status.items.map((item) => [item.jobId, item.state])).toEqual([
        [`${SHA_1}:plus`, "ota_activated"],
        [`${SHA_1}:lite`, "installed"],
      ]);
      const receipts = JSON.parse(yield* fs.readFileString(path.join(stateDir, "installed.json")));
      expect(receipts).toMatchObject({
        plus: { sourceSha: SHA_1, runtime: "rt-1", installed: true, privateRouteVerified: true },
        lite: {
          sourceSha: SHA_1,
          runtime: "rt-lite-1",
          versionCode: 24,
          artifactSha256: ARTIFACT_SHA,
          installed: true,
          privateRouteVerified: true,
        },
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a busy drain lock reports the queue, and a read error stays awake", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(stateDir, "delivery-drain.lock"),
      JSON.stringify({
        pid: process.pid,
        token: "held",
        acquiredAt: "2099-01-01T00:00:00.000Z",
      }),
    );
    const bridge: AndroidBridgeClient = {
      listDevices: Effect.sync(() => []),
      pushFile: () => Effect.sync(() => ({ ok: true })),
      act: () => Effect.sync(() => ({ ok: true })),
    };
    yield* fs.writeFileString(path.join(stateDir, "delivery-queue.json"), "{");
    const unreadable = yield* drainDeliveryQueue({ stateDir, bridge });
    expect(unreadable).toEqual({ deviceConnected: false, delivered: [], remaining: 1 });

    yield* fs.writeFileString(
      path.join(stateDir, "delivery-queue.json"),
      JSON.stringify({ version: 1, items: [] }),
    );
    const empty = yield* drainDeliveryQueue({ stateDir, bridge });
    expect(empty).toEqual({ deviceConnected: false, delivered: [], remaining: 0 });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("escalates failures via webhook and always persists a local failure record", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const webhookBodies: Array<Record<string, unknown>> = [];

    const result = yield* escalateReleaseFailure({
      stateDir,
      payload: {
        sourceSha: SHA_1,
        stage: "build-apk:plus",
        message: "gradlew exited with 1",
        logTail: "Execution failed for task :app:assembleRelease",
      },
      webhookUrl: "https://example.invalid/webhook",
      fetchImpl: (async (_url, init) => {
        webhookBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    });

    expect(result.escalated).toBe(true);
    expect(result.channel).toBe("webhook");
    expect(yield* fs.exists(result.recordPath)).toBe(true);
    expect(webhookBodies).toHaveLength(1);
    expect(webhookBodies[0]).toMatchObject({
      event: "android_release_failed",
      sourceSha: SHA_1,
      stage: "build-apk:plus",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "falls back for an unresolved heartbeat target and replays overdue envelopes with their episode ID",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped(),
        observations = path.join(dir, "observations.json"),
        status = path.join(dir, "alert-consumer.json");
      const now = yield* Clock.currentTimeMillis;
      const ids: string[] = [];
      const opts = {
        stateDir: dir,
        threadId: "intake",
        owner: "intake",
        observations,
        webhookUrl: "https://example.invalid",
        webhook: "https://example.invalid",
        mcpCallCommand: path.join(dir, "absent-tool"),
        payload: { sourceSha: SHA_1, stage: "test", message: "failed" },
        fetchImpl: (async (_url, init) => {
          ids.push(new Headers(init?.headers).get("Idempotency-Key")!);
          return new Response(null, { status: 204 });
        }) as typeof fetch,
      };
      const send = escalateReleaseFailure(opts).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { T3_ANDROID_RELEASE_OBSERVATIONS: observations } }),
          ),
        ),
      );
      yield* fs.writeFileString(status, JSON.stringify({ at: now, targets: [] }));
      expect((yield* send).channel).toBe("webhook");
      yield* fs.writeFileString(status, JSON.stringify({ at: now, targets: ["intake"] }));
      const queued = yield* send;
      expect(queued.channel).toBe("outbox");
      const envelope = path.join(dir, "alerts", path.basename(queued.recordPath));
      const pending = JSON.parse(yield* fs.readFileString(envelope));
      yield* retryUnacknowledgedAlerts(opts);
      expect(ids).toHaveLength(1);
      yield* fs.writeFileString(envelope, JSON.stringify({ ...pending, createdAt: now - 120001 }));
      yield* retryUnacknowledgedAlerts(opts);
      expect(ids[1]).toBe(pending.id);
      expect(yield* fs.exists(envelope)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("records the triggering attempt on a watcher failure", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const result = yield* escalateReleaseFailure({
      stateDir,
      attemptId: "attempt-lock",
      payload: {
        sourceSha: SHA_1,
        stage: "lock-busy",
        message: "The release lock stayed busy across three skips.",
      },
    });
    const record = JSON.parse(yield* fs.readFileString(result.recordPath)) as {
      attemptId?: string;
    };
    expect(record.attemptId).toBe("attempt-lock");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not reconcile a re-enqueued delivery over a newer generation", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const jobId = `${SHA_1}:plus`;
    const base = {
      jobId,
      sourceSha: SHA_1,
      variant: "plus" as const,
      package: "com.t3tools.t3code",
      kind: "ota" as const,
      artifactPath: "C:/artifacts/plus.t3update",
      runtimeVersion: "rt-1",
      updateCertificate: CERT_FP,
      updateId: "upd-1",
    };
    const first = yield* enqueueDeliveryItem(stateDir, {
      ...base,
      artifactSha256: ARTIFACT_SHA,
    });
    const same = yield* enqueueDeliveryItem(stateDir, {
      ...base,
      artifactSha256: ARTIFACT_SHA,
    });
    expect(same.enqueued).toBe(false);
    expect(same.item.enqueueId).toBe(first.item.enqueueId);
    const middle = yield* enqueueDeliveryItem(stateDir, {
      ...base,
      artifactSha256: "b".repeat(64),
    });
    expect(middle.enqueued).toBe(true);
    const again = yield* enqueueDeliveryItem(stateDir, {
      ...base,
      artifactSha256: ARTIFACT_SHA,
    });
    expect(again.enqueued).toBe(true);
    expect(again.item.enqueueId).not.toBe(first.item.enqueueId);
    const stale = { ...first.item, attempts: 4, lastError: "old" };
    expect(deliveryUpdateApplies(again.item, stale)).toBe(false);
    expect(reconcileQueuedUpdate(again.item, stale, new Set([jobId]))).toBe(again.item);
    expect(reconcileQueuedUpdate(first.item, stale, new Set([jobId])).attempts).toBe(4);
    expect(reconcileQueuedUpdate(first.item, stale, new Set()).attempts).toBe(first.item.attempts);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("retries a build failure once, then repairs quietly or alerts the owner", () => {
  expect(releaseFailureDisposition({ attempt: 1, stage: "build-apk:plus" })).toBe("retry-silently");
  expect(releaseFailureDisposition({ attempt: 2, stage: "build-apk:lite" })).toBe("alert-owner");
  expect(
    releaseFailureDisposition({
      attempt: 2,
      stage: "build-apk:plus",
      repairThreadId: "repair-thread",
    }),
  ).toBe("repair-quietly");
  expect(releaseFailureDisposition({ attempt: 1, stage: "install" })).toBe("retry-silently");
  expect(releaseFailureDisposition({ attempt: 1, stage: "native-deps" })).toBe("retry-silently");
  expect(releaseFailureDisposition({ attempt: 2, stage: "native-deps" })).toBe("alert-owner");
  expect(releaseFailureDisposition({ attempt: 2, stage: "install" })).toBe("alert-owner");
  expect(releaseFailureDisposition({ attempt: 1, stage: "preflight" })).toBe("alert-owner");
  expect(releaseFailureDisposition({ attempt: 1, stage: "planner" })).toBe("alert-owner");
  expect(
    releaseFailureDisposition({
      attempt: 1,
      stage: "planner",
      repairThreadId: "  ",
    }),
  ).toBe("alert-owner");
});

it.effect("reads Plus and Lite version floors from app.config.ts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const source = yield* fs.readFileString(
      path.join(path.resolve(import.meta.dirname, ".."), "apps/mobile/app.config.ts"),
    );
    expect(readCommittedAndroidVersionFloor(source, "plus")).toBe(52);
    expect(readCommittedAndroidVersionFloor(source, "lite")).toBe(34);
    expect(readCommittedAndroidVersionFloor("versionCode: 1", "plus")).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "asks a repair thread to fix a failure and does not alert the owner when that send works",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const tempDir = yield* fs.makeTempDirectoryScoped();
      const logPath = path.join(tempDir, "mcp-log.jsonl");
      const helperScript = path.join(tempDir, "fake-acp-mcp.mjs");
      yield* fs.writeFileString(
        helperScript,
        [
          'import * as fs from "node:fs";',
          'const toolName = process.argv[2] ?? "";',
          'const args = process.argv[3] ?? "";',
          `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ toolName, args }) + "\\n");`,
          "process.stdout.write(JSON.stringify({ ok: true }));",
        ].join("\n"),
      );
      const isWin = (yield* HostProcess.Platform) === "win32";
      const nodeExecutable = yield* HostProcess.ExecutablePath;
      const fakeCmd = path.join(tempDir, isWin ? "fake-acp-mcp.cmd" : "fake-acp-mcp.sh");
      if (isWin) {
        yield* fs.writeFileString(
          fakeCmd,
          `@echo off\r\n"${nodeExecutable}" "${helperScript}" %*\r\n`,
        );
      } else {
        yield* fs.writeFileString(
          fakeCmd,
          `#!/bin/sh\nexec "${nodeExecutable}" "${helperScript}" "$@"\n`,
        );
        yield* Effect.promise(() =>
          import("node:fs/promises").then((nodeFs) => nodeFs.chmod(fakeCmd, 0o755)),
        );
      }

      const result = yield* escalateReleaseFailure({
        stateDir,
        payload: {
          sourceSha: SHA_1,
          stage: "build-apk:plus",
          message: "gradlew exited with 1",
        },
        threadId: "owner-thread",
        repairThreadId: "repair-thread",
        notify: "repair",
        mcpCallCommand: fakeCmd,
      });

      expect(result.channel).toBe("repair-thread");
      const calls = (yield* fs.readFileString(logPath))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { toolName: string; args: string });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.toolName).toBe("t3_thread_send");
      const sent = JSON.parse(calls[0]?.args ?? "{}") as {
        threadId?: string;
        message?: string;
      };
      expect(sent.threadId).toBe("repair-thread");
      expect(sent.message).toContain("Do not message Elias when you fix this");
      expect(sent.message).not.toContain("בניית האנדרואיד נכשלה");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("alerts the owner when the repair thread is unavailable", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const tempDir = yield* fs.makeTempDirectoryScoped();
    const logPath = path.join(tempDir, "mcp-log.jsonl");
    const helperScript = path.join(tempDir, "fake-acp-mcp.mjs");
    yield* fs.writeFileString(
      helperScript,
      [
        'import * as fs from "node:fs";',
        'const toolName = process.argv[2] ?? "";',
        'const args = process.argv[3] ?? "";',
        `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ toolName, args }) + "\\n");`,
        "const parsed = JSON.parse(args);",
        "process.stdout.write(JSON.stringify(parsed.threadId === 'repair-thread' ? { isError: true, content: [{ text: 'thread not found' }] } : { ok: true }));",
      ].join("\n"),
    );
    const isWin = (yield* HostProcess.Platform) === "win32";
    const nodeExecutable = yield* HostProcess.ExecutablePath;
    const fakeCmd = path.join(tempDir, isWin ? "fake-acp-mcp.cmd" : "fake-acp-mcp.sh");
    if (isWin) {
      yield* fs.writeFileString(
        fakeCmd,
        `@echo off\r\n"${nodeExecutable}" "${helperScript}" %*\r\n`,
      );
    } else {
      yield* fs.writeFileString(
        fakeCmd,
        `#!/bin/sh\nexec "${nodeExecutable}" "${helperScript}" "$@"\n`,
      );
      yield* Effect.promise(() =>
        import("node:fs/promises").then((nodeFs) => nodeFs.chmod(fakeCmd, 0o755)),
      );
    }

    const result = yield* escalateReleaseFailure({
      stateDir,
      payload: {
        sourceSha: SHA_1,
        stage: "build-apk:plus",
        message: "gradlew exited with 1",
      },
      threadId: "owner-thread",
      repairThreadId: "repair-thread",
      notify: "repair",
      mcpCallCommand: fakeCmd,
    });

    expect(result.channel).toBe("t3_thread_send");
    const calls = (yield* fs.readFileString(logPath))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { toolName: string; args: string });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.toolName).toBe("t3_thread_send");
    const sent = JSON.parse(calls[1]?.args ?? "{}") as {
      threadId?: string;
      message?: string;
    };
    expect(sent.threadId).toBe("owner-thread");
    expect(sent.message).toContain("gradlew exited with 1");
    const folder = path.join(stateDir, "alerts");
    yield* fs.makeDirectory(folder, { recursive: true });
    const name = "111111111111-1-terminal-deadbeef.json";
    const envelope = path.join(folder, name);
    yield* fs.writeFileString(
      envelope,
      JSON.stringify({
        id: "server:android-release-alert:build:" + name,
        target: "repair-thread",
        text: "Internal repair instructions",
        ownerText: "Build failed",
        createdAt: (yield* Clock.currentTimeMillis) - 120001,
      }),
    );
    yield* retryUnacknowledgedAlerts({
      stateDir,
      observations: path.join(tempDir, "observations.json"),
      owner: "owner-thread",
      repair: "repair-thread",
      mcpCallCommand: fakeCmd,
    });
    expect(yield* fs.exists(envelope)).toBe(false);
    const retriedCalls = (yield* fs.readFileString(logPath))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string });
    expect(JSON.parse(retriedCalls[3]!.args)).toMatchObject({
      threadId: "owner-thread",
      message: "Build failed",
    });
    yield* escalateReleaseFailure({
      stateDir,
      payload: { sourceSha: SHA_1, stage: "build-apk:plus", message: "gradlew exited with 1" },
      threadId: "owner-thread",
      repairThreadId: "repair-thread",
      notify: "repair",
      mcpCallCommand: fakeCmd,
    });
    const repeated = (yield* fs.readFileString(logPath))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string });
    expect(JSON.parse(repeated[4]!.args).clientRequestId).toBe(
      JSON.parse(repeated[0]!.args).clientRequestId,
    );
    expect(JSON.parse(repeated[5]!.args).clientRequestId).toBe(
      JSON.parse(repeated[1]!.args).clientRequestId,
    );
    const recovered = path.join(tempDir, "recovered");
    yield* fs.writeFileString(
      helperScript,
      [
        'import * as fs from "node:fs";',
        'const args = process.argv[3] ?? "";',
        `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args }) + "\\n");`,
        `const recovered = fs.existsSync(${JSON.stringify(recovered)});`,
        "process.stdout.write(JSON.stringify(recovered ? { ok: true } : { isError: true, content: [{ text: 'thread not found' }] }));",
      ].join("\n"),
    );
    const retryFile = path.join(folder, "111111111111-2-terminal-deadbeef.json");
    yield* fs.writeFileString(
      retryFile,
      JSON.stringify({
        id: "server:android-release-alert:build:111111111111-2-terminal-deadbeef.json",
        target: "repair-thread",
        text: "repair request",
        ownerText: "Owner warning",
        createdAt: (yield* Clock.currentTimeMillis) - 120001,
      }),
    );
    const retryOptions = {
      stateDir,
      observations: path.join(tempDir, "observations.json"),
      owner: "owner-thread",
      repair: "repair-thread",
      mcpCallCommand: fakeCmd,
    };
    yield* retryUnacknowledgedAlerts(retryOptions);
    expect(JSON.parse(yield* fs.readFileString(retryFile))).toMatchObject({
      target: "owner-thread",
      text: "Owner warning",
    });
    yield* fs.writeFileString(recovered, "yes");
    yield* retryUnacknowledgedAlerts(retryOptions);
    expect(yield* fs.exists(retryFile)).toBe(false);
    const finalCalls = (yield* fs.readFileString(logPath))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string });
    expect(JSON.parse(finalCalls.at(-1)!.args)).toMatchObject({
      threadId: "owner-thread",
      message: "Owner warning",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("rotates a PowerShell UTF-16 log and leaves a UTF-8 log in place", () => {
  const sep = HostProcess.Platform.defaultValue() === "win32" ? "\\" : "/";
  const base = process.env.TEMP || process.env.TMPDIR || "/tmp";
  const dir = NodeFS.mkdtempSync(`${base}${sep}t3-watcher-log-`);
  try {
    const log = `${dir}${sep}watcher.log`;
    const prior = `${log}.utf16.prior`;
    NodeFS.writeFileSync(prior, Buffer.from([0xfe, 0xff, 0x00, 0x41]));
    NodeFS.writeFileSync(log, Buffer.from([0xff, 0xfe, 0x41, 0x00]));
    expect(rotateLegacyUtf16Log(log)).toBe(true);
    expect(NodeFS.existsSync(log)).toBe(false);
    expect(NodeFS.existsSync(prior)).toBe(true);
    const archived = NodeFS.readdirSync(dir).find(
      (name) => name.startsWith("watcher.log.utf16.") && name !== "watcher.log.utf16.prior",
    );
    expect(archived).toBeDefined();
    expect(NodeFS.readFileSync(`${dir}${sep}${archived}`).subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xfe]),
    );

    NodeFS.writeFileSync(log, Buffer.from([0xfe, 0xff, 0x00, 0x42]));
    expect(rotateLegacyUtf16Log(log)).toBe(true);
    expect(NodeFS.existsSync(prior)).toBe(true);

    NodeFS.writeFileSync(log, '{"type":"ok"}\n');
    expect(rotateLegacyUtf16Log(log)).toBe(false);
    expect(NodeFS.readFileSync(log, "utf8")).toBe('{"type":"ok"}\n');
    expect(rotateLegacyUtf16Log(`${dir}${sep}missing.log`)).toBe(false);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("treats a start-only attempt with no exit code as interrupted", () => {
  expect(
    initialAttemptedShaForRestart({
      lastCompletedSha: SHA_1,
      lastAttemptedSha: SHA_2,
    }),
  ).toBeUndefined();
  expect(
    initialAttemptedShaForRestart({
      lastCompletedSha: SHA_1,
      lastAttemptedSha: SHA_2,
      lastExitCode: 1,
    }),
  ).toBe(SHA_2);
  expect(
    initialAttemptedShaForRestart({
      lastCompletedSha: SHA_2,
      lastAttemptedSha: SHA_2,
    }),
  ).toBe(SHA_2);
  expect(
    initialAttemptedShaForRestart({
      lastCompletedSha: SHA_1,
      lastAttemptedSha: SHA_2,
      lastExitCode: 4294967295,
    }),
  ).toBeUndefined();
  expect(
    initialAttemptedShaForRestart({
      lastCompletedSha: SHA_1,
      lastAttemptedSha: SHA_2,
      lastExitCode: 0xc000013a,
    }),
  ).toBeUndefined();
});

it("rebuilds a SHA whose build was killed instead of marking it attempted", async () => {
  let started = 0;
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve) => {
            resolveDone = resolve;
          },
        );
        return {
          sha: SHA_2,
          pid: 50 + started,
          done,
          cancel: async () => {
            resolveDone({ code: null, signal: "SIGTERM" });
          },
        };
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );

  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 4294967295, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.getLastAttemptedSha()).toBeUndefined();
  expect(controller.getInterruptedSha()).toBe(SHA_2);
  expect((await controller.tick(2_000)).action).toBe("started");
  expect(started).toBe(2);
});

it("does not rebuild a SHA whose build exited with a real failure", async () => {
  let started = 0;
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      failureRecordSince: () => true,
      startBuild: () => {
        started += 1;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve) => {
            resolveDone = resolve;
          },
        );
        return {
          sha: SHA_2,
          pid: 70,
          done,
          cancel: async () => {
            resolveDone({ code: null, signal: "SIGTERM" });
          },
        };
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );

  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 1, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.getLastAttemptedSha()).toBe(SHA_2);
  expect(controller.getInterruptedSha()).toBeUndefined();
  expect((await controller.tick(2_000)).action).toBe("idle");
  expect(started).toBe(1);
});

it("waits for a detached build that is still running and rebuilds one whose pid is dead", async () => {
  let started = 0;
  const start = () => {
    started += 1;
    return {
      sha: SHA_2,
      pid: 90,
      done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
      cancel: async () => undefined,
    };
  };
  const live = new MainReleaseWatchController(
    { resolveMainSha: async () => SHA_2, startBuild: start },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: process.pid },
    },
  );
  await live.initialize(0);
  expect((await live.tick(1_000)).action).toBe("running");
  expect(started).toBe(0);
  expect(isProcessAlive(process.pid)).toBe(true);

  const dead = new MainReleaseWatchController(
    { resolveMainSha: async () => SHA_2, startBuild: start },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialAttemptedSha: SHA_2,
      initialExternalBuild: { sha: SHA_2, pid: 2147483646 },
    },
  );
  await dead.initialize(0);
  expect((await dead.tick(1_000)).action).toBe("started");
  expect(started).toBe(1);
  expect(dead.getLastAttemptedSha()).toBeUndefined();
  expect(isProcessAlive(2147483646)).toBe(false);
});

it.effect("does not record an in-flight build as attempted", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    let resolveDone: (result: {
      code: number | null;
      signal: NodeJS.Signals | null;
    }) => void = () => undefined;
    const controller = new MainReleaseWatchController(
      {
        resolveMainSha: async () => SHA_2,
        startBuild: () => {
          const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
            (resolve) => {
              resolveDone = resolve;
            },
          );
          return {
            sha: SHA_2,
            pid: 4242,
            done,
            cancel: async () => {
              resolveDone({ code: null, signal: "SIGTERM" });
            },
          };
        },
      },
      { debounceMs: 0, initialCompletedSha: SHA_1 },
    );
    yield* runWatcherLoop({ stateDir, controller, pollMs: 60_000, maxTicks: 1 });
    const state = JSON.parse(
      yield* fs.readFileString(path.join(stateDir, "watcher-state.json")),
    ) as {
      lastAttemptedSha?: string;
      lastCompletedSha?: string;
      activeBuildSha?: string;
      activeBuildPid?: number;
    };
    expect(state.lastCompletedSha).toBe(SHA_1);
    expect(state.lastAttemptedSha).toBeUndefined();
    expect(state.activeBuildSha).toBe(SHA_2);
    expect(state.activeBuildPid).toBe(4242);
    yield* Effect.promise(() => controller.shutdown());
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reclaims a lock whose pid is dead and waits on a live pid", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const deadLock = path.join(dir, "dead.lock");
    yield* fs.writeFileString(
      deadLock,
      JSON.stringify({ pid: 2147483646, acquiredAt: "2026-01-01T00:00:00.000Z" }),
    );
    expect(yield* withFileLock(deadLock, Effect.succeed("ok"), { timeoutMs: 1_000 })).toBe("ok");

    const liveLock = path.join(dir, "live.lock");
    yield* fs.writeFileString(
      liveLock,
      JSON.stringify({
        pid: process.pid,
        token: "live",
        acquiredAt: "2099-01-01T00:00:00.000Z",
      }),
    );
    const blocked = yield* withFileLock(liveLock, Effect.succeed("nope"), {
      timeoutMs: 200,
      pollMs: 40,
    }).pipe(Effect.flip);
    expect(blocked.message).toContain("Timed out");
    expect(yield* fs.exists(liveLock)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("does not rebuild a SHA that was already attempted", async () => {
  let started = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        return {
          sha: SHA_2,
          pid: 1,
          done: Promise.resolve({ code: 0, signal: null }),
          cancel: async () => undefined,
        };
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1, initialAttemptedSha: SHA_2 },
  );

  await controller.initialize(0);
  expect((await controller.tick(10_000)).action).toBe("idle");
  expect(started).toBe(0);
});

it("cancels an in-flight build when main advances and restarts on the newest SHA", async () => {
  let currentSha = SHA_1;
  const events: Array<WatcherEvent> = [];
  const started: Array<{
    sha: string;
    cancelled: boolean;
    resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
  }> = [];

  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => currentSha,
      startBuild: (sha): RunningBuildHandle => {
        let resolveDone!: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
          resolveDone = r;
        });
        const entry = { sha, cancelled: false, resolveDone };
        started.push(entry);
        return {
          sha,
          pid: 1000 + started.length,
          done,
          cancel: async () => {
            entry.cancelled = true;
            resolveDone({ code: null, signal: "SIGTERM" });
            return true;
          },
        };
      },
      onEvent: (event) => events.push(event),
    },
    { debounceMs: 2_000 },
  );

  // Startup seeds current SHA without building old commits.
  await controller.initialize(0);
  expect((await controller.tick(100)).action).toBe("idle");
  expect(started).toHaveLength(0);

  // Main moves to SHA_2 -> debounces, then starts build.
  currentSha = SHA_2;
  expect((await controller.tick(1_000)).action).toBe("debouncing");
  expect((await controller.tick(3_000)).action).toBe("started");
  expect(started).toHaveLength(1);
  expect(started[0]!.sha).toBe(SHA_2);
  expect(controller.getActiveSha()).toBe(SHA_2);

  // While SHA_2 is still building, main moves to SHA_3 -> cancels SHA_2 and queues SHA_3.
  const SHA_3 = "3".repeat(40);
  currentSha = SHA_3;
  expect((await controller.tick(4_000)).action).toBe("cancelled_and_queued");
  expect(started[0]!.cancelled).toBe(true);
  expect(controller.getActiveSha()).toBeUndefined();

  // After debounce, starts SHA_3 build and completes cleanly.
  expect((await controller.tick(6_000)).action).toBe("started");
  expect(started).toHaveLength(2);
  expect(started[1]!.sha).toBe(SHA_3);
  started[1]!.resolveDone({ code: 0, signal: null });
  await Promise.resolve();
  await Promise.resolve();

  expect(controller.getLastCompletedSha()).toBe(SHA_3);
  expect(controller.getLastAttemptedSha()).toBe(SHA_3);
  expect((await controller.tick(7_000)).action).toBe("idle");
  expect(events.map((e) => e.type)).toEqual([
    "initialized",
    "build_started",
    "build_finished",
    "build_cancelled",
    "build_started",
    "build_finished",
  ]);
  // The child exits during cancel, then the watcher logs the cancel. Superseded means it is not a failure.
  expect(events[2]).toMatchObject({ type: "build_finished", sha: SHA_2, superseded: true });
  expect(events[3]).toMatchObject({
    type: "build_cancelled",
    cancelledSha: SHA_2,
    nextSha: SHA_3,
  });
  expect(events[5]).toMatchObject({
    type: "build_finished",
    sha: SHA_3,
    exitCode: 0,
    superseded: false,
  });
});

it("does not log build_cancelled when a build exits on its own during cancel", async () => {
  let currentSha: string = SHA_1;
  const events: Array<WatcherEvent> = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => currentSha,
      startBuild: (sha) => {
        let resolveDone!: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
          resolveDone = r;
        });
        return {
          sha,
          pid: 4242,
          done,
          cancel: async () => {
            resolveDone({ code: 1, signal: null });
            return undefined;
          },
        };
      },
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0 },
  );
  await controller.initialize(0);
  currentSha = SHA_2;
  expect((await controller.tick(1_000)).action).toBe("started");
  currentSha = "3".repeat(40);
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  await Promise.resolve();
  await Promise.resolve();
  expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
});

it.live(
  "unwraps MCP structuredContent envelopes and fails with DeliveryQueueError on isError responses",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped();
      const helperScript = path.join(tempDir, "fake-acp-mcp.mjs");
      yield* fs.writeFileString(
        helperScript,
        [
          'const toolName = process.argv[2] ?? "";',
          'if (toolName === "android_devices") {',
          "  process.stdout.write(JSON.stringify({",
          "    content: [],",
          "    structuredContent: {",
          "      devices: [{",
          '        clientId: "t3plus-fold8",',
          '        deviceName: "samsung SM-F971B",',
          '        appVariant: "plus",',
          '        source: "ws",',
          '        capabilities: ["files", "installApk"],',
          "      }],",
          "    },",
          "    isError: false,",
          "  }));",
          "  process.exit(0);",
          "}",
          'if (toolName === "android_push_file") {',
          "  process.stdout.write(JSON.stringify({",
          '    content: [{ type: "text", text: "Target Android device is offline" }],',
          "    isError: true,",
          "  }));",
          "  process.exit(0);",
          "}",
          "process.stdout.write(JSON.stringify({ content: [], structuredContent: { ok: true }, isError: false }));",
        ].join("\n"),
      );

      const isWin = (yield* HostProcess.Platform) === "win32";
      const nodeExecutable = yield* HostProcess.ExecutablePath;
      const fakeCmd = path.join(tempDir, isWin ? "fake-acp-mcp.cmd" : "fake-acp-mcp.sh");
      if (isWin) {
        yield* fs.writeFileString(
          fakeCmd,
          `@echo off\r\n"${nodeExecutable}" "${helperScript}" %*\r\n`,
        );
      } else {
        yield* fs.writeFileString(
          fakeCmd,
          `#!/bin/sh\nexec "${nodeExecutable}" "${helperScript}" "$@"\n`,
        );
        yield* fs.chmod(fakeCmd, 0o755);
      }

      const rawDevices = yield* callAcpMcpTool("android_devices", {}, fakeCmd);
      expect(rawDevices).toMatchObject({
        devices: [
          {
            clientId: "t3plus-fold8",
            deviceName: "samsung SM-F971B",
            appVariant: "plus",
          },
        ],
      });

      const bridge = yield* makeMcpAndroidBridgeClient(fakeCmd);
      const devices = yield* bridge.listDevices;
      expect(devices).toEqual([
        {
          clientId: "t3plus-fold8",
          deviceName: "samsung SM-F971B",
          appVariant: "plus",
          source: "ws",
          capabilities: ["files", "installApk"],
        },
      ]);

      const directError = yield* callAcpMcpTool(
        "android_push_file",
        { clientId: "t3plus-fold8", localPath: "C:/artifacts/plus.apk" },
        fakeCmd,
      ).pipe(Effect.flip);
      expect(directError).toBeInstanceOf(DeliveryQueueError);
      expect(directError.message).toContain("Target Android device is offline");

      const pushError = yield* bridge
        .pushFile({ clientId: "t3plus-fold8", localPath: "C:/artifacts/plus.apk" })
        .pipe(Effect.flip);
      expect(pushError).toBeInstanceOf(DeliveryQueueError);
      expect(pushError.message).toContain("Target Android device is offline");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "records queued_on_mailbox with deviceConnected:false for offline mailbox devices and { queued: true } push fallbacks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped();

      yield* enqueueDeliveryItem(stateDir, {
        jobId: `${SHA_1}:plus`,
        sourceSha: SHA_1,
        variant: "plus",
        package: "com.t3tools.t3code",
        kind: "ota",
        artifactPath: "C:/artifacts/plus.t3update",
        artifactSha256: ARTIFACT_SHA,
        runtimeVersion: "rt-1",
        updateCertificate: CERT_FP,
        updateId: "upd-1",
      });
      yield* enqueueDeliveryItem(stateDir, {
        jobId: `${SHA_1}:lite`,
        sourceSha: SHA_1,
        variant: "lite",
        package: "local.t3.lite",
        kind: "apk",
        artifactPath: "C:/artifacts/lite.apk",
        artifactSha256: ARTIFACT_SHA,
        runtimeVersion: "rt-lite-1",
        updateCertificate: CERT_FP,
        versionCode: 24,
      });

      const actCalls: Array<unknown> = [];
      const mailboxOnlyBridge: AndroidBridgeClient = {
        listDevices: Effect.succeed([
          {
            clientId: "fold8-client",
            deviceName: "Fold 8",
            appVariant: "plus",
            source: "mailbox",
          },
        ]),
        pushFile: () => Effect.succeed({ queued: true, jobId: "mb-job-1" }),
        act: (input) =>
          Effect.sync(() => {
            actCalls.push(input);
            return { ok: true };
          }),
      };

      const mailboxDrain = yield* drainDeliveryQueue({ stateDir, bridge: mailboxOnlyBridge });
      expect(mailboxDrain).toEqual({
        deviceConnected: false,
        clientId: "fold8-client",
        delivered: [],
        queuedOnMailbox: [`${SHA_1}:plus`],
        remaining: 1,
      });
      expect(actCalls).toHaveLength(0);

      const afterMailboxDrain = yield* getDeliveryQueueStatus(stateDir);
      expect(
        afterMailboxDrain.items.map((item) => [item.jobId, item.state, item.mailboxJobId]),
      ).toEqual([
        [`${SHA_1}:plus`, "queued_on_mailbox", "mb-job-1"],
        [`${SHA_1}:lite`, "queued", undefined],
      ]);
      expect(afterMailboxDrain.items[0]!.deliveredAt).toBeUndefined();

      // Live WS device whose pushFile falls back to host mailbox ({ queued: true }) also records queued_on_mailbox.
      const fallbackStateDir = yield* fs.makeTempDirectoryScoped();
      yield* enqueueDeliveryItem(fallbackStateDir, {
        jobId: `${SHA_2}:plus`,
        sourceSha: SHA_2,
        variant: "plus",
        package: "com.t3tools.t3code",
        kind: "apk",
        artifactPath: "C:/artifacts/plus.apk",
        artifactSha256: ARTIFACT_SHA,
        runtimeVersion: "rt-2",
        updateCertificate: CERT_FP,
        versionCode: 43,
      });
      const fallbackBridge: AndroidBridgeClient = {
        listDevices: Effect.succeed([
          {
            clientId: "fold8-client",
            deviceName: "Fold 8",
            appVariant: "plus",
            source: "ws",
          },
        ]),
        pushFile: () => Effect.succeed({ queued: true, jobId: "mb-job-2" }),
        act: () => Effect.succeed({ ok: true }),
      };

      const fallbackDrain = yield* drainDeliveryQueue({
        stateDir: fallbackStateDir,
        bridge: fallbackBridge,
      });
      expect(fallbackDrain).toEqual({
        deviceConnected: false,
        clientId: "fold8-client",
        delivered: [],
        queuedOnMailbox: [`${SHA_2}:plus`],
        remaining: 0,
      });

      const afterFallback = yield* getDeliveryQueueStatus(fallbackStateDir);
      expect(afterFallback.items[0]).toMatchObject({
        jobId: `${SHA_2}:plus`,
        state: "queued_on_mailbox",
        mailboxJobId: "mb-job-2",
      });
      expect(afterFallback.items[0]!.deliveredAt).toBeUndefined();

      // Confirming installed from queued_on_mailbox still works cleanly.
      yield* confirmDeliveryState({
        stateDir: fallbackStateDir,
        jobId: `${SHA_2}:plus`,
        state: "installed",
      });
      const afterConfirm = yield* getDeliveryQueueStatus(fallbackStateDir);
      expect(afterConfirm.items[0]!.state).toBe("installed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("fails when a CMake package or autolinked sourceDir is outside the worktree", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-deps-"));
  const outside = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-deps-out-"));
  try {
    const outsidePkg = NodePath.join(outside, "lib");
    NodeFS.mkdirSync(NodePath.join(outsidePkg, "android"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(outsidePkg, "android", "CMakeLists.txt"), "cmake\n");
    const modules = NodePath.join(root, "apps", "mobile", "node_modules");
    NodeFS.mkdirSync(modules, { recursive: true });
    NodeFS.symlinkSync(outsidePkg, NodePath.join(modules, "native-lib"), "junction");
    expect(() => assertWorktreeNativeDeps(root)).toThrow(/outside the release worktree/);

    NodeFS.rmSync(NodePath.join(modules, "native-lib"), { recursive: true, force: true });
    const insidePkg = NodePath.join(root, "vendor", "lib");
    NodeFS.mkdirSync(NodePath.join(insidePkg, "src", "main", "jni"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(insidePkg, "src", "main", "jni", "CMakeLists.txt"),
      "cmake\n",
    );
    NodeFS.symlinkSync(insidePkg, NodePath.join(modules, "native-lib"), "junction");
    expect(() => assertWorktreeNativeDeps(root)).not.toThrow();

    const scope = NodePath.join(modules, "@scope");
    NodeFS.symlinkSync(outside, scope, "junction");
    expect(() => assertWorktreeNativeDeps(root)).toThrow(/outside the release worktree/);
    NodeFS.unlinkSync(scope);
    expect(() => assertWorktreeNativeDeps(root)).not.toThrow();

    const autolinking = NodePath.join(
      root,
      "apps",
      "mobile",
      "android",
      "build",
      "generated",
      "autolinking",
      "autolinking.json",
    );
    NodeFS.mkdirSync(NodePath.dirname(autolinking), { recursive: true });
    NodeFS.writeFileSync(
      autolinking,
      JSON.stringify({ dependencies: [{ sourceDir: outsidePkg }] }),
    );
    expect(() => assertWorktreeNativeDeps(root)).toThrow(/outside the release worktree/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(outside, { recursive: true, force: true });
  }
});

it("classifies a non-zero exit without a failure record as interrupted", () => {
  expect(classifyBuildExit({ code: 0, signal: null, hasFailureRecord: false })).toBe("success");
  expect(classifyBuildExit({ code: 1, signal: null, hasFailureRecord: true })).toBe("failed");
  expect(classifyBuildExit({ code: 1, signal: null, hasFailureRecord: false })).toBe("interrupted");
  expect(classifyBuildExit({ code: 0xc000013a, signal: null, hasFailureRecord: false })).toBe(
    "interrupted",
  );
  expect(classifyBuildExit({ code: 0xc000013a, signal: null, hasFailureRecord: true })).toBe(
    "failed",
  );
});

it("reads a success marker and a failure record from disk", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-outcome-"));
  try {
    writeBuildOutcome(dir, SHA_2, 42, 0, undefined, "attempt-a");
    expect(readBuildOutcome(dir, SHA_2, 42, { attemptId: "attempt-a" })).toBe(0);
    expect(readBuildOutcome(dir, SHA_2, 42, { attemptId: "attempt-b" })).toBeUndefined();
    expect(readBuildOutcome(dir, SHA_2, 42)).toBeUndefined();
    writeBuildOutcome(dir, SHA_1, 7, 0);
    expect(readBuildOutcome(dir, SHA_1, 7, { legacy: true })).toBe(0);
    expect(readBuildOutcome(dir, SHA_1, 7)).toBeUndefined();
    expect(hasFailureRecordSince(dir, SHA_2, 0)).toBe(false);
    const failures = NodePath.join(dir, "failures");
    NodeFS.mkdirSync(failures);
    NodeFS.writeFileSync(
      NodePath.join(failures, `${SHA_2.slice(0, 12)}-1.json`),
      `${JSON.stringify({ sourceSha: SHA_2 })}\n`,
    );
    expect(hasFailureRecordSince(dir, SHA_2, 0)).toBe(true);
    expect(hasFailureRecordSince(dir, SHA_2, Number.MAX_SAFE_INTEGER)).toBe(false);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("does not rebuild an adopted build that already finished", async () => {
  let started = 0;
  const idleHandle = {
    sha: SHA_2,
    pid: 9,
    done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
    cancel: async () => undefined,
  };
  const succeeded = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        return idleHandle;
      },
      readBuildOutcome: () => 0,
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: 2147483646 },
    },
  );
  await succeeded.initialize(0);
  expect((await succeeded.tick(1_000)).action).toBe("idle");
  expect(succeeded.getLastCompletedSha()).toBe(SHA_2);
  expect(started).toBe(0);

  const failed = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        return idleHandle;
      },
      failureRecordSince: () => true,
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: 2147483646, startedAt: 1 },
    },
  );
  await failed.initialize(0);
  expect((await failed.tick(1_000)).action).toBe("idle");
  expect(failed.getLastAttemptedSha()).toBe(SHA_2);
  expect(started).toBe(0);
});

it("stops retrying the same SHA after three interrupted builds", async () => {
  let started = 0;
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve) => {
            resolveDone = resolve;
          },
        );
        return {
          sha: SHA_2,
          pid: started,
          done,
          cancel: async () => undefined,
        };
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    expect((await controller.tick(1_000 + attempt)).action).toBe("started");
    resolveDone({ code: 1, signal: null });
    await Promise.resolve();
    await Promise.resolve();
  }
  expect((await controller.tick(4_000)).action).toBe("idle");
  expect(started).toBe(3);
  expect(controller.getLastAttemptedSha()).toBe(SHA_2);
  expect(controller.stateSnapshot().retriesExhausted).toBe(true);
  expect(
    initialAttemptedShaForRestart({
      lastCompletedSha: SHA_1,
      lastAttemptedSha: SHA_2,
      lastExitCode: 1,
      retriesExhausted: true,
    }),
  ).toBe(SHA_2);
});

it.live("keeps polling when resolving main fails", () =>
  Effect.gen(function* () {
    let calls = 0;
    const controller = new MainReleaseWatchController(
      {
        resolveMainSha: async () => {
          calls += 1;
          if (calls < 3) throw new Error("git");
          return SHA_1;
        },
        startBuild: () => ({
          sha: SHA_1,
          pid: 1,
          done: Promise.resolve({ code: 0, signal: null }),
          cancel: async () => undefined,
        }),
      },
      { debounceMs: 0 },
    );
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-watch-"));
    yield* runWatcherLoop({
      stateDir: dir,
      controller,
      pollMs: 10,
      maxTicks: 2,
    });
    expect(calls).toBeGreaterThan(1);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("reclaims an empty stale lock and does not take a fresh empty one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const stale = path.join(dir, "stale.lock");
    yield* fs.writeFileString(stale, "");
    const old = new Date("2020-01-01T00:00:00.000Z");
    NodeFS.utimesSync(stale, old, old);
    expect(yield* withFileLock(stale, Effect.succeed("ok"), { timeoutMs: 1_000 })).toBe("ok");

    const fresh = path.join(dir, "fresh.lock");
    yield* fs.writeFileString(fresh, "");
    const blocked = yield* withFileLock(fresh, Effect.succeed("nope"), {
      timeoutMs: 250,
      pollMs: 40,
    }).pipe(Effect.flip);
    expect(blocked.message).toContain("Timed out");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("does not let two waiters hold one stale lock", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const lock = path.join(dir, "lock");
    yield* fs.writeFileString(
      lock,
      JSON.stringify({ pid: 2147483646, token: "stale", acquiredAt: "2020-01-01T00:00:00.000Z" }),
    );
    let held = 0;
    let maxHeld = 0;
    const once = withFileLock(
      lock,
      Effect.promise(async () => {
        held += 1;
        maxHeld = Math.max(maxHeld, held);
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Both waiters have to be inside the lock at once, which only a wall-clock overlap can show.
        await new Promise((resolve) => setTimeout(resolve, 80));
        held -= 1;
        return "ok";
      }),
      { timeoutMs: 3_000 },
    );
    const both = yield* Effect.all([once, once], { concurrency: 2 });
    expect(both).toEqual(["ok", "ok"]);
    expect(maxHeld).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("returns when the child exits while a grandchild keeps the pipe open", () =>
  Effect.promise(async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-pipe-"));
    const pidFile = NodePath.join(dir, "grand.pid");
    const script = NodePath.join(dir, "child.mjs");
    NodeFS.writeFileSync(
      script,
      [
        "import { spawn } from 'node:child_process';",
        "import fs from 'node:fs';",
        "process.stdout.write('{\"ok\":true}\\n');",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'inherit', windowsHide: true });",
        "fs.writeFileSync(process.argv[2], String(child.pid));",
        "child.unref();",
        "process.exit(0);",
      ].join("\n"),
    );
    const result = await runLoggedCommand({
      command: process.execPath,
      args: [script, pidFile],
      logPath: NodePath.join(dir, "stage.log"),
      timeoutMs: 8_000,
    });
    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('{"ok":true}');
    const grandPid = Number(NodeFS.readFileSync(pidFile, "utf8"));
    if (HostProcess.Platform.defaultValue() === "win32") {
      NodeChildProcess.spawnSync("taskkill", ["/PID", String(grandPid), "/T", "/F"], {
        windowsHide: true,
      });
    } else {
      try {
        process.kill(grandPid, "SIGTERM");
      } catch {
        // The grandchild already exited.
      }
    }
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }),
);

it("swallows a closed-pipe error on the watcher console", () => {
  const stream = NodeFS.createWriteStream(
    NodePath.join(NodeOS.tmpdir(), `t3-pipe-${process.pid}.log`),
  );
  ignoreBrokenPipe(stream);
  const closed = Object.assign(new Error("closed"), { code: "EPIPE" });
  expect(() => stream.emit("error", closed)).not.toThrow();
  stream.destroy();
});

it("junctions a shortened Android build directory back to android/build", () => {
  const plugin = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../apps/mobile/plugins/withT3PlusAndroidBuildPaths.cjs"),
    "utf8",
  );
  expect(plugin).toContain("t3PlusBuildLink");
  expect(plugin).toContain("mklink");
  expect(plugin).toContain("rmdir");
  expect(plugin).toContain("t3PlusInsideWorktree");
  const { patchProjectBuildGradle } = NodeModule.createRequire(import.meta.url)(
    "../apps/mobile/plugins/withT3PlusAndroidBuildPaths.cjs",
  ) as {
    patchProjectBuildGradle: (contents: string) => string;
  };
  const fresh = patchProjectBuildGradle('apply plugin: "expo-root-project"\n');
  expect(fresh).toContain("rmdir");
  expect(fresh).toContain("NOFOLLOW_LINKS");
  expect(fresh).toContain("sourceSets");
  expect(fresh).not.toContain("cppFlags");
  expect(fresh.indexOf("layout.buildDirectory.set")).toBeGreaterThan(
    fresh.indexOf("t3PlusInsideWorktree"),
  );
  expect(fresh).toContain("withCloseable");
  expect(fresh.indexOf("if (t3PlusHasCmake)")).toBeLessThan(fresh.indexOf("toRealPath()"));
  expect(fresh).toContain("toRealPath()");
  expect(fresh).toContain("resolves outside the release worktree");
  expect(fresh).toContain("android/src/main/jni/CMakeLists.txt");
  expect(fresh).not.toContain("length() > 150");
  expect(() =>
    patchProjectBuildGradle(
      "def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))\nsub.layout.buildDirectory.set(new File(t3PlusShortCxxDir, \"b\"))\n",
    ),
  ).toThrow(/subprojects/);
  const oldest = patchProjectBuildGradle(
    'subprojects { sub ->\n  def t3PlusShortCxxDir = new File(t3PlusCxxRoot, "x")\n  sub.layout.buildDirectory.set(t3PlusShortBuild)\n}\napply plugin: "expo-root-project"\n',
  );
  expect(oldest.indexOf("def t3PlusShortBuild")).toBeLessThan(
    oldest.indexOf("t3PlusShortBuild.mkdirs()"),
  );
  expect(oldest).toContain("sourceSets");
  expect(oldest).not.toContain("cppFlags");
  const stale = patchProjectBuildGradle(
    "subprojects { sub ->\n  def t3PlusShortCxxDir = new File(t3PlusCxxRoot, String.format('%06x', sub.path.hashCode() & 0xffffff))\n  def t3PlusBuildLink = new File(sub.projectDir, \"build\")\n  def t3PlusLinkReady = false\n  if (!t3PlusLinkReady) t3PlusBuildLink.deleteDir()\n  sub.layout.buildDirectory.set(t3PlusShortBuild)\n}\n",
  );
  expect(stale).toContain("rmdir");
  expect(stale).not.toContain("t3PlusLinkReady");
  const gradle = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../apps/mobile/scripts/build-android-plus.ps1"),
    "utf8",
  );
  expect(gradle).toContain("assert-android-worktree-deps.ts");
  expect(gradle).toContain(".cache\\t3code\\tools\\ninja.exe");
  expect(gradle).toContain(".t3\\android-release\\tools\\ninja.exe");
  expect(gradle).toContain("--no-daemon");
  expect(gradle).toContain("-Pkotlin.compiler.execution.strategy=in-process");
  expect(gradle).not.toContain("-Dkotlin.compiler.execution.strategy");
  const drain = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../scripts/drain-android-release-loop.ps1"),
    "utf8",
  );
  expect(drain).toContain("Local\\T3Code-Android-Delivery-Drain");
  expect(drain).toContain("taskkill.exe /PID $proc.Id /T /F");
  const watcher = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "watch-personal-android-release.ts"),
    "utf8",
  );
  expect(watcher).toContain("T3_ANDROID_ESCALATION_WEBHOOK_URL");
  const release = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "run-personal-android-release.ts"),
    "utf8",
  );
  expect(release).toContain('"--frozen-lockfile"');
  expect(release).toContain('"@t3tools/mobile..."');
  expect(release).not.toContain('"/d", "/s", "/c"');
  expect(release).toContain("corepack.js");
  expect(release.indexOf("clearBuildOutcome(stateDir")).toBeLessThan(
    release.indexOf("while (true)"),
  );
  expect(release.indexOf("writeFileSync(releaseOwnedPath(worktreeDir)")).toBeLessThan(
    release.search(/\[\s*"worktree",\s*"add"/),
  );
  const quarantineCall = release.lastIndexOf("quarantineReleaseWorktree(");
  expect(release).toContain("resolveInstallSpawn");
  expect(release).toContain("timeoutMs: GIT_WORKTREE_ADD_TIMEOUT_MS");
  expect(release).toContain("const GIT_WORKTREE_ADD_TIMEOUT_MS = 300_000");
  expect(release).toContain("holding run.lock");
  expect(release).toContain("waitForBoolean");
  expect(release).toContain('"worktree-busy"');
  expect(release).not.toContain(".git-op");
  expect(release).not.toContain('spawnSync("git"');
  const deleteFn = release.slice(
    release.indexOf("export async function deleteQuarantinedReleaseWorktree"),
    release.indexOf("export async function removeReleaseWorktree"),
  );
  expect(deleteFn).not.toContain("forgetOwnedFile");
  const deleteCall = release.lastIndexOf("deleteQuarantinedReleaseWorktree(");
  const quarantineFn = release.slice(
    release.indexOf("export async function quarantineReleaseWorktree"),
    release.indexOf("export async function removeReleaseWorktree"),
  );
  expect(quarantineFn.indexOf("NodeFS.renameSync")).toBeLessThan(
    quarantineFn.indexOf('["worktree", "remove"'),
  );
  const gitLogFn = release.slice(
    release.indexOf("function gitWorktreeLog"),
    release.indexOf("export function worktreeCleanupDecision"),
  );
  expect(gitLogFn).not.toContain("tmpdir");
  expect(quarantineCall).toBeGreaterThan(
    release.indexOf('path.join(options.stateDir, "run.lock")'),
  );
  expect(deleteCall).toBeGreaterThan(quarantineCall);
  expect(release).not.toContain("deferredDeletes.push(cleanup.fallbackDir)");
  expect(release).not.toContain("deferredDeletes.push(stale.fallbackDir)");
  expect(release).not.toContain("deferredDeletes.push(trashed.fallbackDir)");
  expect(release).toContain('stage: "native-deps"');
  expect(release).toContain('"--force", "--force"');
  expect(release.indexOf("assertWorktreeNativeDeps(worktreeDir)")).toBeLessThan(
    release.indexOf("Could not mark the build worktree ready"),
  );
  expect(release.indexOf("writeBuildOutcome(options.stateDir")).toBeLessThan(
    release.lastIndexOf("Effect.ensuring"),
  );
  expect(drain).toContain("$stdoutTask.Wait(5000)");
  expect(drain).toContain("90 * 60 * 1000");
  expect(drain).toContain('`"$PSCommandPath`"');
});

it("quotes a drain relaunch whose path contains spaces", () => {
  if (HostProcess.Platform.defaultValue() !== "win32") return;
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-space-"));
  const dir = NodePath.join(root, "t3 drain space");
  NodeFS.mkdirSync(dir);
  const result = NodePath.join(dir, "result.txt");
  const script = NodePath.join(dir, "probe.ps1");
  NodeFS.writeFileSync(
    script,
    `param([switch]$Detached)\n[System.IO.File]::WriteAllText('${result.replaceAll("'", "''")}', "Detached=$Detached")\n`,
    "utf8",
  );
  const launch = NodePath.join(dir, "launch.ps1");
  NodeFS.writeFileSync(
    launch,
    `$relaunch = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script.replaceAll('"', '`"')}" -Detached'\nStart-Process -FilePath powershell.exe -WindowStyle Hidden -Wait -ArgumentList $relaunch | Out-Null\n`,
    "utf8",
  );
  NodeChildProcess.spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", launch],
    { timeout: 20_000, windowsHide: true },
  );
  expect(NodeFS.readFileSync(result, "utf8")).toContain("Detached=True");
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it("restores an interrupted count and a recorded failure across a restart", async () => {
  const saved = {
    lastCompletedSha: SHA_1,
    lastAttemptedSha: SHA_2,
    lastExitCode: 1,
    interruptedSha: SHA_2,
    interruptedCount: 2,
    activeBuildPid: 2147483646,
    activeBuildSha: SHA_2,
    activeBuildStartedAt: 1,
  };
  const options = watchRestartOptions(saved, { debounceMs: 0, buildOnStart: false });
  expect(options.initialInterruptedCount).toBe(2);
  expect(options.initialInterruptedSha).toBe(SHA_2);
  expect(options.initialLastExitCode).toBe(1);
  expect(options.initialExternalBuild?.pid).toBe(2147483646);
  let started = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        return {
          sha: SHA_2,
          pid: 1,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
            () => undefined,
          ),
          cancel: async () => undefined,
        };
      },
      readBuildOutcome: () => 1,
    },
    options,
  );
  await controller.initialize(0);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
  expect((await controller.tick(1_000)).action).toBe("idle");
  expect(started).toBe(0);
  expect(controller.getLastAttemptedSha()).toBe(SHA_2);
  expect(controller.stateSnapshot().lastExitCode).toBe(1);

  const exhausted: WatcherEvent[] = [];
  const counted = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        return {
          sha: SHA_2,
          pid: started,
          done: Promise.resolve({ code: 1, signal: null }),
          cancel: async () => undefined,
        };
      },
      onEvent: (event) => exhausted.push(event),
    },
    watchRestartOptions(
      { lastCompletedSha: SHA_1, interruptedSha: SHA_2, interruptedCount: 2 },
      { debounceMs: 0, buildOnStart: false },
    ),
  );
  await counted.initialize(0);
  expect((await counted.tick(1_000)).action).toBe("started");
  await Promise.resolve();
  await Promise.resolve();
  expect(counted.stateSnapshot().retriesExhausted).toBe(true);
  expect(counted.getLastAttemptedSha()).toBe(SHA_2);
  expect(exhausted.some((event) => event.type === "retries_exhausted")).toBe(true);
});

it("does not mark the current SHA complete while its build is still saved", async () => {
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        throw new Error("should not start");
      },
      externalBuildMatch: () => "ours",
    },
    {
      debounceMs: 0,
      buildOnStart: false,
      initialExternalBuild: { sha: SHA_2, pid: process.pid, startedAt: Date.parse("2099-01-01") },
    },
  );
  await controller.initialize(0);
  expect(controller.getLastCompletedSha()).toBeUndefined();
  expect((await controller.tick(1_000)).action).toBe("running");
});

it("settles a finished build whose pid now belongs to someone else", async () => {
  let started = 0;
  let cancelled = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started += 1;
        return {
          sha: SHA_2,
          pid: 3,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
            () => undefined,
          ),
          cancel: async () => undefined,
        };
      },
      readBuildOutcome: () => 0,
      externalBuildMatch: () => "other",
      cancelExternal: async () => {
        cancelled += 1;
      },
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: process.pid },
    },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("idle");
  expect(started).toBe(0);
  expect(cancelled).toBe(0);
  expect(controller.getLastCompletedSha()).toBe(SHA_2);
});

it.live("returns a spawn error without waiting for the stage timeout", () =>
  Effect.promise(async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-enoent-"));
    const result = await runLoggedCommand({
      command: NodePath.join(dir, "missing-command.exe"),
      args: [],
      logPath: NodePath.join(dir, "stage.log"),
      timeoutMs: 30_000,
    });
    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }),
);

it("captures launcher stdout and stderr from a real child", () => {
  if (HostProcess.Platform.defaultValue() !== "win32") return;
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
  const script = NodePath.join(import.meta.dirname, "start-android-release-watcher.ps1");
  const ran = NodeChildProcess.spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-ProbeLogDir", dir],
    { timeout: 20_000, windowsHide: true },
  );
  const log = NodeFS.readFileSync(NodePath.join(dir, "watcher.err.log"), "utf8");
  expect(ran.status).toBe(0);
  for (let i = 0; i < 5; i += 1) {
    expect(log).toContain(`err-${i}`);
    expect(log).toContain(`out-${i}`);
  }
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("lets only one process hold a reclaimed lock", async () => {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-lock-race-"));
  const lock = NodePath.join(dir, "lock");
  const log = NodePath.join(dir, "holders.log");
  const child = NodePath.join(dir, "holder.mts");
  NodeFS.writeFileSync(
    lock,
    JSON.stringify({ pid: 2147483646, token: "stale", acquiredAt: "2020-01-01T00:00:00.000Z" }),
  );
  NodeFS.writeFileSync(
    child,
    [
      'import * as NodeFS from "node:fs";',
      `import { runWithFileLock } from ${JSON.stringify(NodeURL.pathToFileURL(NodePath.join(root, "scripts", "lib", "android-version-allocator.ts")).href)};`,
      "const lockPath = process.argv[2];",
      "const logPath = process.argv[3];",
      "await runWithFileLock(lockPath, async () => {",
      '  NodeFS.appendFileSync(logPath, "enter\\n");',
      "  await new Promise((resolve) => setTimeout(resolve, 40));",
      '  const text = NodeFS.readFileSync(logPath, "utf8");',
      "  const open = (text.match(/enter/g) ?? []).length - (text.match(/leave/g) ?? []).length;",
      '  if (open !== 1) NodeFS.appendFileSync(logPath, "overlap\\n");',
      '  NodeFS.appendFileSync(logPath, "leave\\n");',
      '  return "ok";',
      "});",
    ].join("\n"),
  );
  const stderr: string[] = [];
  try {
    const children = Array.from({ length: 8 }, () =>
      NodeChildProcess.spawn(process.execPath, ["--experimental-strip-types", child, lock, log], {
        cwd: root,
        windowsHide: true,
      }),
    );
    const codes = await Promise.all(
      children.map(
        (proc) =>
          new Promise<number | null>((resolve) => {
            proc.stderr?.on("data", (chunk: Buffer) => {
              stderr.push(chunk.toString("utf8"));
            });
            proc.on("exit", (code) => resolve(code));
          }),
      ),
    );
    const text = NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8") : "";
    expect(codes, stderr.join("").slice(-2_000)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(text).not.toContain("overlap");
    expect(text.match(/leave/g)?.length).toBe(8);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("does not seed lastCompleted while a SHA is already in progress", async () => {
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        throw new Error("should not start");
      },
    },
    {
      debounceMs: 0,
      buildOnStart: false,
      initialAttemptedSha: SHA_2,
      initialLastExitCode: 1,
    },
  );
  await controller.initialize(0);
  expect(controller.getLastCompletedSha()).toBeUndefined();
});

it("stops waiting on an unidentified build after the build budget", async () => {
  const events: WatcherEvent[] = [];
  const startedAt = Date.parse("2099-01-01T00:00:00.000Z");
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => ({
        sha: SHA_2,
        pid: 4,
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
        cancel: async () => undefined,
      }),
      externalBuildMatch: () => "unknown",
      onEvent: (event) => events.push(event),
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: process.pid, startedAt },
    },
  );
  await controller.initialize(0);
  expect((await controller.tick(startedAt + 1_000)).action).toBe("running");
  expect(events.some((event) => event.type === "external_build_unknown")).toBe(true);
  const later = await controller.tick(startedAt + MAX_EXTERNAL_BUILD_MS);
  expect(later.action).not.toBe("running");
});

it("treats a recorded success as finished even when the process also got a signal", async () => {
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => ({
        sha: SHA_2,
        pid: 1,
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          resolveDone = resolve;
        }),
        cancel: async () => undefined,
      }),
      readBuildOutcome: () => 0,
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 0, signal: "SIGTERM" });
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.getLastCompletedSha()).toBe(SHA_2);
  expect(controller.getInterruptedSha()).toBeUndefined();
});

it("does not count a skipped build as an interruption", async () => {
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => ({
        sha: SHA_2,
        pid: 1,
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          resolveDone = resolve;
        }),
        cancel: async () => undefined,
      }),
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "lock-busy",
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 1, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.getInterruptedSha()).toBeUndefined();
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
});

it("does not rebuild a dry-run SHA until main changes", async () => {
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  let starts = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: 1,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            resolveDone = resolve;
          }),
          cancel: async () => undefined,
        };
      },
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "dry-run",
    },
    { debounceMs: 0, initialCompletedSha: SHA_1, dryRun: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 0, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect((await controller.tick(2_000)).action).toBe("idle");
  expect(starts).toBe(1);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
  expect(controller.stateSnapshot().lastCompletedSha).toBe(SHA_1);
});

it("does not park a skipped external build that also has a failure record", async () => {
  let started = false;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        started = true;
        return {
          sha: SHA_2,
          pid: 2,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
            () => undefined,
          ),
          cancel: async () => undefined,
        };
      },
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "lock-busy",
      failureRecordSince: () => true,
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: process.pid, startedAt: 1_000 },
    },
  );
  await controller.initialize(0);
  expect((await controller.tick(2_000)).action).toBe("started");
  expect(started).toBe(true);
  expect(controller.getLastAttemptedSha()).toBeUndefined();
});

it("does not kill a live process that already skipped", async () => {
  let cancelled = false;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_1,
      startBuild: () => {
        throw new Error("should not start");
      },
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "dry-run",
      externalBuildMatch: () => "ours",
      cancelExternal: async () => {
        cancelled = true;
      },
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: process.pid, startedAt: 4_102_444_800_000 },
    },
  );
  await controller.initialize(0);
  expect((await controller.tick(4_102_444_801_000)).action).toBe("idle");
  expect(cancelled).toBe(false);
});

it("alerts once after repeated lock-busy skips and keeps trying", async () => {
  const events: WatcherEvent[] = [];
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  let starts = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: 1,
          attemptId: "attempt-lock",
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            resolveDone = resolve;
          }),
          cancel: async () => undefined,
        };
      },
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "lock-busy",
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  const finishSkip = async (nowMs: number) => {
    expect((await controller.tick(nowMs)).action).toBe("started");
    resolveDone({ code: 1, signal: null });
    await Promise.resolve();
    await Promise.resolve();
  };
  await finishSkip(1_000);
  await finishSkip(2_000);
  await finishSkip(3_000);
  await finishSkip(4_000);
  expect(starts).toBe(MAX_CONSECUTIVE_LOCK_SKIPS + 1);
  expect(events.filter((event) => event.type === "lock_busy_repeated")).toEqual([
    { type: "lock_busy_repeated", sha: SHA_2, attemptId: "attempt-lock" },
  ]);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
});

it("retries an occupied worktree with backoff and alerts once", async () => {
  const events: WatcherEvent[] = [];
  const detail = "Release worktree C:\\t3rel\\0123456789 is still in use";
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  let starts = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: starts,
          attemptId: "attempt-wt",
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            resolveDone = resolve;
          }),
          cancel: async () => undefined,
        };
      },
      readAttemptOutcome: () => ({
        skipped: true,
        reason: "worktree-busy",
        exitCode: undefined,
        detail,
      }),
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  const finish = async (nowMs: number) => {
    expect((await controller.tick(nowMs)).action).toBe("started");
    resolveDone({ code: 1, signal: null });
    await Promise.resolve();
    await Promise.resolve();
  };
  let now = 1_000;
  await finish(now);
  expect((await controller.tick(now + WORKTREE_BUSY_BACKOFF_MS[0] - 1)).action).toBe("debouncing");
  now += WORKTREE_BUSY_BACKOFF_MS[0];
  await finish(now);
  now += WORKTREE_BUSY_BACKOFF_MS[1];
  await finish(now);
  expect(events.filter((event) => event.type === "worktree_busy_repeated")).toEqual([
    { type: "worktree_busy_repeated", sha: SHA_2, message: detail, attemptId: "attempt-wt" },
  ]);
  expect((await controller.tick(now + WORKTREE_BUSY_BACKOFF_MS[2] - 1)).action).toBe("debouncing");
  now += WORKTREE_BUSY_BACKOFF_MS[2];
  await finish(now);
  expect(starts).toBe(4);
  expect(events.filter((event) => event.type === "worktree_busy_repeated")).toHaveLength(1);
  expect(controller.getLastAttemptedSha()).toBeUndefined();
});

it("retries the next main commit while a worktree is still in use", async () => {
  const nextMain = "3".repeat(40);
  let sha = SHA_2;
  const starts: string[] = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => sha,
      startBuild: (next) => {
        starts.push(next);
        return {
          sha: next,
          pid: starts.length,
          done: Promise.resolve({ code: 1, signal: null }),
          cancel: async () => undefined,
        };
      },
      readAttemptOutcome: () => ({
        skipped: true,
        reason: "worktree-busy",
        exitCode: undefined,
        detail: "Release worktree C:\\held is still in use",
      }),
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  await Promise.resolve();
  await Promise.resolve();
  sha = nextMain;
  expect((await controller.tick(1_001)).action).toBe("started");
  expect(starts).toEqual([SHA_2, nextMain]);
});

it("reads --state-dir=path as well as the split flag", () => {
  expect(stateDirFromArgs(["node", "watch", "--state-dir=C:/t3/state"])).toBe("C:/t3/state");
  expect(stateDirFromArgs(["node", "watch", "--state-dir", "C:/t3/other"])).toBe("C:/t3/other");
});

it("reuses one virtual store and rejects it after a local mobile dependency changes", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-install-"));
  const tree = NodePath.join(root, "release");
  const store = NodePath.join(tree, "node_modules", ".pnpm");
  const source = "apps/mobile/modules/t3-terminal/index.ts";
  const pending: string[] = [];
  try {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(tree, source)), { recursive: true });
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd: tree, windowsHide: true });
    git("init", "-q");
    const change = (file: string, text: string) => {
      NodeFS.writeFileSync(NodePath.join(tree, file), text);
      git("add", "--", file);
    };
    change(source, "before");
    const cache = () => releaseInstallCache(tree, pending, () => true);
    const save = cache();
    NodeFS.mkdirSync(store, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(store, "package"), "cached");
    save?.();
    expect(NodeFS.existsSync(store)).toBe(false);
    change("apps/mobile/screen.ts", "UI");
    const saveAgain = cache();
    expect(NodeFS.readFileSync(NodePath.join(store, "package"), "utf8")).toBe("cached");
    saveAgain?.();
    change(source, "after");
    cache();
    expect(NodeFS.existsSync(store)).toBe(false);
    expect(pending).toHaveLength(1);
    expect(NodePath.dirname(pending[0]!)).toBe(root);
    NodeFS.mkdirSync(store, { recursive: true });
    releaseInstallCache(tree, pending, () => false)?.();
    expect(NodeFS.existsSync(store)).toBe(true);
    cache()?.();
    const marker = NodePath.join(`${tree}.pnpm-v1`, ".t3-install-key");
    NodeFS.utimesSync(marker, 1, 1);
    cache();
    expect(NodeFS.existsSync(store)).toBe(false);
    expect(pending).toHaveLength(2);
    NodeFS.mkdirSync(`${tree}.pnpm-v1`);
    expect(cache()).toBeUndefined();
    expect(NodeFS.existsSync(`${tree}.pnpm-v1`)).toBe(true);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("prunes only sha-named release worktrees and logs each removal", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-prune-"));
  try {
    const repo = NodePath.join(root, "repo");
    const trees = NodePath.join(root, "trees");
    const keep = NodePath.join(trees, "0123456789");
    const stale = NodePath.join(trees, "abcdef0123");
    const notes = NodePath.join(trees, "notes");
    const bare = NodePath.join(trees, "1111111111");
    const ownedOnly = NodePath.join(trees, "fedcba9876");
    const inTreeOwned = NodePath.join(trees, "abc123def0");
    for (const dir of [repo, keep, stale, notes, bare, ownedOnly, inTreeOwned]) {
      NodeFS.mkdirSync(dir, { recursive: true });
    }
    NodeFS.writeFileSync(NodePath.join(keep, ".git"), "gitdir: keep\n");
    NodeFS.writeFileSync(NodePath.join(stale, ".git"), "gitdir: stale\n");
    NodeFS.writeFileSync(NodePath.join(stale, ".t3-release-worktree"), `${SHA_2}\n`);
    NodeFS.writeFileSync(`${ownedOnly}.owned`, `${SHA_1}\n`);
    NodeFS.writeFileSync(NodePath.join(inTreeOwned, ".t3-release-owned"), `${SHA_2}\n`);
    NodeFS.writeFileSync(NodePath.join(notes, "keep.txt"), "notes");
    NodeFS.writeFileSync(NodePath.join(bare, "readme.txt"), "not ours");
    const trash = NodePath.join(trees, ".trash-1-1");
    const liveTrash = NodePath.join(trees, `.trash-${process.pid}-4102444800000`);
    NodeFS.mkdirSync(trash);
    NodeFS.mkdirSync(liveTrash);
    NodeFS.writeFileSync(NodePath.join(trash, "left.txt"), "x");
    NodeFS.writeFileSync(NodePath.join(liveTrash, "keep.txt"), "x");
    const log = NodePath.join(root, "prune.log");
    await pruneOtherReleaseWorktrees(repo, trees, keep, log);
    expect(NodeFS.existsSync(keep)).toBe(true);
    expect(NodeFS.existsSync(notes)).toBe(true);
    expect(NodeFS.existsSync(bare)).toBe(true);
    expect(NodeFS.existsSync(stale)).toBe(false);
    expect(NodeFS.existsSync(ownedOnly)).toBe(false);
    expect(NodeFS.existsSync(`${ownedOnly}.owned`)).toBe(false);
    expect(NodeFS.existsSync(inTreeOwned)).toBe(false);
    expect(NodeFS.existsSync(trash)).toBe(false);
    expect(NodeFS.existsSync(liveTrash)).toBe(true);
    expect(NodeFS.readFileSync(log, "utf8")).toContain("abcdef0123");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("removes a worktree junction without deleting its target", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-wt-rm-"));
  const target = NodePath.join(root, "store");
  const tree = NodePath.join(root, "tree");
  NodeFS.mkdirSync(target);
  NodeFS.writeFileSync(NodePath.join(target, "keep.txt"), "x");
  NodeFS.mkdirSync(tree);
  NodeFS.symlinkSync(target, NodePath.join(tree, "link"), "junction");
  await removeReleaseWorktree(root, tree);
  expect(NodeFS.readFileSync(NodePath.join(target, "keep.txt"), "utf8")).toBe("x");
  expect(NodeFS.existsSync(tree)).toBe(false);
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it.live("spawns corepack --version through the resolved command", () =>
  Effect.promise(async () => {
    const spawn = corepackCommand(HostProcess.Platform.defaultValue(), ["--version"]);
    const logPath = NodePath.join(NodeOS.tmpdir(), `t3-corepack-${process.pid}.log`);
    const result = await runLoggedCommand({
      command: spawn.command,
      args: [...spawn.args],
      logPath,
      timeoutMs: 30_000,
      env: { CI: "true", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
    });
    expect(result.code).toBe(0);
    expect(result.timedOut).toBe(false);
  }),
);

it.live("passes a spaced corepack argument as one argv entry", () =>
  Effect.promise(async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-corepack-argv-"));
    const script = NodePath.join(dir, "corepack.js");
    const out = NodePath.join(dir, "argv.json");
    const logPath = NodePath.join(dir, "corepack.log");
    NodeFS.writeFileSync(
      script,
      'require("node:fs").writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)));\n',
    );
    const spawn = corepackCommand("win32", [out, "my package", "%TEMP%\\a b"], script);
    expect(spawn.command).toBe(process.execPath);
    const result = await runLoggedCommand({
      command: spawn.command,
      args: [...spawn.args],
      logPath,
      timeoutMs: 15_000,
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(NodeFS.readFileSync(out, "utf8"))).toEqual(["my package", "%TEMP%\\a b"]);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }),
);

it("drops a stale skipped outcome before that pid can hide a later kill", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-outcome-"));
  writeSkippedBuildOutcome(dir, SHA_1, 42, "lock-busy", undefined, "attempt-a");
  expect(isSkippedBuildOutcome(dir, SHA_1, 42, { attemptId: "attempt-a" })).toBe(true);
  clearBuildOutcome(dir, SHA_1, 42);
  expect(isSkippedBuildOutcome(dir, SHA_1, 42, { attemptId: "attempt-a" })).toBe(false);
  expect(readBuildOutcome(dir, SHA_1, 42)).toBeUndefined();
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("renames a release worktree aside before deleting it", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-trash-"));
  const repo = NodePath.join(root, "repo");
  const tree = NodePath.join(root, "0123456789");
  NodeFS.mkdirSync(repo);
  NodeFS.mkdirSync(tree);
  NodeFS.writeFileSync(NodePath.join(tree, "keep.txt"), "x");
  NodeFS.writeFileSync(`${tree}.owned`, `${SHA_1}\n`);
  const trash = await quarantineReleaseWorktree(repo, tree);
  const logs = NodeFS.readdirSync(NodePath.join(root, "logs"));
  expect(logs.some((name) => name.startsWith("t3-android-git-"))).toBe(true);
  expect(NodeFS.existsSync(tree)).toBe(false);
  expect(NodeFS.existsSync(`${tree}.owned`)).toBe(false);
  expect(trash.trashDir).toBeDefined();
  expect(trash.trashDir !== undefined && NodeFS.existsSync(trash.trashDir)).toBe(true);
  NodeFS.writeFileSync(`${tree}.owned`, `${SHA_2}\n`);
  if (trash.trashDir !== undefined) await deleteQuarantinedReleaseWorktree(trash.trashDir, tree);
  expect(NodeFS.readFileSync(`${tree}.owned`, "utf8")).toBe(`${SHA_2}\n`);
  expect(trash.trashDir !== undefined && NodeFS.existsSync(trash.trashDir)).toBe(false);
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it("names a git failure when the worktree directory is already gone", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gone-"));
  const repo = NodePath.join(root, "not-a-repo");
  const tree = NodePath.join(root, "0123456789");
  NodeFS.mkdirSync(repo);
  const cleanup = await quarantineReleaseWorktree(repo, tree);
  const message = worktreePendingMessage(tree, cleanup.pendingReason);
  expect(cleanup.status).toBe("pending");
  expect(message).not.toContain("still in use");
  expect(message).toMatch(/git worktree/);
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it("keeps a new checkout after quarantining a path with an open file", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-held-"));
  const repo = NodePath.join(root, "repo");
  const tree = NodePath.join(root, "0123456789");
  NodeFS.mkdirSync(repo);
  NodeFS.mkdirSync(tree);
  NodeFS.writeFileSync(NodePath.join(tree, "keep.txt"), "held");
  const init = NodeChildProcess.spawnSync("git", ["init"], { cwd: repo, windowsHide: true });
  expect(init.status).toBe(0);
  const held = NodeFS.openSync(NodePath.join(tree, "keep.txt"), "r");
  try {
    const cleanup = await quarantineReleaseWorktree(repo, tree);
    if (HostProcess.Platform.defaultValue() === "win32") {
      expect(cleanup.status).toBe("pending");
      expect(cleanup.pendingReason).toBe("present");
      expect(cleanup.fallbackDir).toBe(tree);
      expect(pathsDeletedAfterLockRelease(cleanup)).toEqual([]);
      expect(worktreePendingMessage(tree, cleanup.pendingReason)).toContain("still in use");
    } else {
      expect(cleanup.status).toBe("renamed");
      expect(pathsDeletedAfterLockRelease(cleanup)).toEqual([cleanup.trashDir]);
      NodeFS.mkdirSync(tree);
    }
    NodeFS.closeSync(held);
    NodeFS.writeFileSync(NodePath.join(tree, "marker.txt"), "new-checkout");
    for (const dir of pathsDeletedAfterLockRelease(cleanup)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
    expect(NodeFS.readFileSync(NodePath.join(tree, "marker.txt"), "utf8")).toBe("new-checkout");
  } finally {
    try {
      NodeFS.closeSync(held);
    } catch {
      // The holder is already released before the new checkout is written.
    }
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("resolves corepack.js from a Node 24 install when Node 26 has none", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-corepack-"));
  const node26 = NodePath.join(root, "v26.12.1");
  const older = NodePath.join(root, "v24.8.0", "node_modules", "corepack", "dist", "corepack.js");
  const script = NodePath.join(root, "v24.13.1", "node_modules", "corepack", "dist", "corepack.js");
  const newest = NodePath.join(root, "v24.20.0", "node_modules", "corepack", "dist", "corepack.js");
  NodeFS.mkdirSync(node26);
  NodeFS.mkdirSync(NodePath.dirname(older), { recursive: true });
  NodeFS.mkdirSync(NodePath.dirname(script), { recursive: true });
  NodeFS.mkdirSync(NodePath.dirname(newest), { recursive: true });
  NodeFS.writeFileSync(older, "");
  NodeFS.writeFileSync(script, "");
  NodeFS.writeFileSync(newest, "");
  expect(resolveCorepackEntry(NodePath.join(node26, "node.exe"), false)).toBe(newest);
  const empty = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-corepack-empty-"));
  expect(() => resolveCorepackEntry(NodePath.join(empty, "missing", "node.exe"), false)).toThrow(
    /corepack\.js/,
  );
  NodeFS.rmSync(empty, { recursive: true, force: true });
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it.effect("a missing corepack entry is an install failure", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.try({
      try: () =>
        resolveCorepackEntry(NodePath.join(NodeOS.tmpdir(), "t3-no-node-26", "node.exe"), false),
      catch: (cause) =>
        new PipelineError({
          stage: "install",
          message: thrownMessage(cause),
        }),
    }).pipe(Effect.exit);
    const error = Exit.isFailure(exit)
      ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      : undefined;
    expect(isPipelineError(error)).toBe(true);
    if (isPipelineError(error)) expect(error.stage).toBe("install");
  }),
);

it("keeps a dry-run skip from looking finished and a lock-busy skip from looking failed", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-skip-"));
  const started = "2099-01-01T00:00:01.000Z";
  const pid = process.pid;
  writeSkippedBuildOutcome(dir, SHA_1, pid, "dry-run", started, "attempt-a");
  writeSkippedBuildOutcome(dir, SHA_2, pid, "lock-busy", started);
  const dry = JSON.parse(
    NodeFS.readFileSync(NodePath.join(dir, "builds", `${SHA_1}-${pid}.json`), "utf8"),
  ) as { exitCode?: unknown; protocol?: unknown; skipped?: unknown };
  const busy = JSON.parse(
    NodeFS.readFileSync(NodePath.join(dir, "builds", `${SHA_2}-${pid}.json`), "utf8"),
  ) as { exitCode?: unknown };
  expect(dry).toMatchObject({ protocol: 2, skipped: true, exitCode: 1 });
  expect(busy.exitCode).toBeUndefined();
  expect(readBuildOutcome(dir, SHA_1, pid, { attemptId: "attempt-a" })).toBeUndefined();
  expect(isSkippedBuildOutcome(dir, SHA_1, pid, { attemptId: "attempt-a" })).toBe(true);
  expect(isSkippedBuildOutcome(dir, SHA_1, pid, { attemptId: "other" })).toBe(false);
  expect(isSkippedBuildOutcome(dir, SHA_2, pid, { legacy: true })).toBe(true);
  expect(isSkippedBuildOutcome(dir, SHA_2, pid)).toBe(false);
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("does not treat a lock-busy alert as a finished build failure", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-alert-"));
  const failures = NodePath.join(dir, "failures");
  NodeFS.mkdirSync(failures);
  NodeFS.writeFileSync(
    NodePath.join(failures, `${SHA_1.slice(0, 12)}-alert.json`),
    `${JSON.stringify({ sourceSha: SHA_1, terminal: false, stage: "lock-busy" })}\n`,
  );
  expect(hasFailureRecordSince(dir, SHA_1, 0)).toBe(false);
  NodeFS.writeFileSync(
    NodePath.join(failures, `${SHA_1.slice(0, 12)}-real.json`),
    `${JSON.stringify({ sourceSha: SHA_1, stage: "build-apk:plus" })}\n`,
  );
  expect(hasFailureRecordSince(dir, SHA_1, 0)).toBe(true);
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("retries a cleanup only when the worktree path is gone and unregistered", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-reuse-"));
  NodeChildProcess.spawnSync("git", ["init"], { cwd: root });
  const missing = NodePath.join(root, "0123456789");
  expect(await worktreePathIsReusable(root, missing)).toBe(true);
  NodeFS.mkdirSync(missing);
  expect(await worktreePathIsReusable(root, missing)).toBe(false);
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it("retries a dry-run skip unless the watcher itself is in dry-run mode", async () => {
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  let starts = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: 1,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            resolveDone = resolve;
          }),
          cancel: async () => undefined,
        };
      },
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "dry-run",
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 0, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect((await controller.tick(2_000)).action).toBe("started");
  expect(starts).toBe(2);
});

it("retries an unknown skip instead of treating it as a dry run", async () => {
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  let starts = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: 1,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            resolveDone = resolve;
          }),
          cancel: async () => undefined,
        };
      },
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => undefined,
    },
    { debounceMs: 0, initialCompletedSha: SHA_1, dryRun: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  resolveDone({ code: 0, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect((await controller.tick(2_000)).action).toBe("started");
  expect(starts).toBe(2);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
});

it("does not cancel a build after its skip is already published", async () => {
  let main: string = SHA_1;
  let cancelCalls = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => main,
      startBuild: () => ({
        sha: SHA_1,
        pid: 4242,
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
        cancel: async () => {
          cancelCalls += 1;
        },
      }),
      isSkippedBuildOutcome: () => true,
      readSkippedBuildReason: () => "lock-busy",
    },
    { debounceMs: 0, buildOnStart: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  main = SHA_2;
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  expect(cancelCalls).toBe(0);
});

it("still cancels a live build when main moves and nothing was published", async () => {
  let main: string = SHA_1;
  let cancelCalls = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => main,
      startBuild: () => ({
        sha: SHA_1,
        pid: 4242,
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
        cancel: async () => {
          cancelCalls += 1;
        },
      }),
      isSkippedBuildOutcome: () => false,
      readBuildOutcome: () => undefined,
    },
    { debounceMs: 0, buildOnStart: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  main = SHA_2;
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  expect(cancelCalls).toBe(1);
});

it("resets the lock-busy streak after any other outcome", async () => {
  const events: WatcherEvent[] = [];
  let resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
    undefined;
  let mode: "skip" | "fail" = "skip";
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => ({
        sha: SHA_2,
        pid: 1,
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          resolveDone = resolve;
        }),
        cancel: async () => undefined,
      }),
      isSkippedBuildOutcome: () => mode === "skip",
      readSkippedBuildReason: () => "lock-busy",
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  const finish = async (nowMs: number) => {
    expect((await controller.tick(nowMs)).action).toBe("started");
    resolveDone({ code: 1, signal: null });
    await Promise.resolve();
    await Promise.resolve();
  };
  mode = "skip";
  await finish(1_000);
  mode = "skip";
  await finish(2_000);
  mode = "fail";
  await finish(3_000);
  mode = "skip";
  await finish(4_000);
  mode = "skip";
  await finish(5_000);
  expect(events.filter((event) => event.type === "lock_busy_repeated")).toHaveLength(0);
});

it.live("skips a second delivery drain while the first is still pushing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    yield* enqueueDeliveryItem(stateDir, {
      jobId: `${SHA_1}:plus`,
      sourceSha: SHA_1,
      variant: "plus",
      package: "com.t3tools.t3code",
      kind: "apk",
      artifactPath: "C:/artifacts/plus.apk",
      artifactSha256: ARTIFACT_SHA,
      runtimeVersion: "rt-1",
      updateCertificate: CERT_FP,
      versionCode: 24,
    });
    const pushing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let pushes = 0;
    const bridge: AndroidBridgeClient = {
      listDevices: Effect.succeed([
        { clientId: "fold8-client", deviceName: "Fold 8", appVariant: "plus" },
      ]),
      pushFile: () =>
        Effect.gen(function* () {
          pushes += 1;
          yield* Deferred.succeed(pushing, undefined);
          yield* Deferred.await(release);
          return { ok: true };
        }),
      act: () => Effect.succeed({ ok: true }),
    };
    const fiber = yield* drainDeliveryQueue({ stateDir, bridge }).pipe(Effect.forkScoped);
    yield* Deferred.await(pushing);
    const second = yield* drainDeliveryQueue({ stateDir, bridge });
    expect(pushes).toBe(1);
    expect(second.delivered).toEqual([]);
    expect(second.remaining).toBe(1);
    yield* Deferred.succeed(release, undefined);
    const finished = yield* Fiber.join(fiber);
    expect(finished.delivered).toEqual([`${SHA_1}:plus`]);
    expect(pushes).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("keeps lock-busy when a dry run also lost the lock", () => {
  expect(releaseSkipReason(true, "lock-busy")).toBe("lock-busy");
  expect(releaseSkipReason(false, "lock-busy")).toBe("lock-busy");
  expect(releaseSkipReason(true, "build")).toBe("dry-run");
  expect(releaseSkipReason(false, "build")).toBeUndefined();
});

it("waits for git to exit before treating a worktree path as reusable", () => {
  expect(worktreeCleanupDecision({ renamed: true, gitExited: true, reusable: true })).toBe(
    "renamed",
  );
  expect(worktreeCleanupDecision({ renamed: true, gitExited: false, reusable: true })).toBe(
    "pending",
  );
  expect(worktreeCleanupDecision({ renamed: false, gitExited: false, reusable: true })).toBe(
    "pending",
  );
  expect(worktreeCleanupDecision({ renamed: false, gitExited: true, reusable: true })).toBe(
    "removed",
  );
  expect(worktreeCleanupDecision({ renamed: false, gitExited: true, reusable: false })).toBe(
    "pending",
  );
});

it("does not ask git to remove a worktree directory that is already gone", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-wt-gone-"));
  NodeChildProcess.spawnSync("git", ["init"], { cwd: root });
  const tree = NodePath.join(root, "0123456789");
  const logs = NodePath.join(root, "logs");
  NodeFS.mkdirSync(logs);
  const cleanup = await quarantineReleaseWorktree(root, tree, logs);
  expect(cleanup.status).toBe("ready");
  const names = NodeFS.readdirSync(logs);
  expect(names.some((name) => name.includes("-remove-"))).toBe(false);
  NodeFS.rmSync(root, { recursive: true, force: true });
});

it("matches a terminal failure by attempt id and keeps sha plus mtime for legacy only", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-attempt-fail-"));
  const failures = NodePath.join(dir, "failures");
  NodeFS.mkdirSync(failures);
  NodeFS.writeFileSync(
    NodePath.join(failures, `${SHA_1.slice(0, 12)}-old.json`),
    `${JSON.stringify({ sourceSha: SHA_1, stage: "build", attemptId: "attempt-old" })}\n`,
  );
  expect(hasFailureRecordSince(dir, SHA_1, 0, { attemptId: "attempt-new" })).toBe(false);
  NodeFS.writeFileSync(
    NodePath.join(failures, `${SHA_1.slice(0, 12)}-new.json`),
    `${JSON.stringify({ sourceSha: SHA_1, stage: "build", attemptId: "attempt-new" })}\n`,
  );
  expect(hasFailureRecordSince(dir, SHA_1, 0, { attemptId: "attempt-new" })).toBe(true);
  NodeFS.writeFileSync(
    NodePath.join(failures, `${SHA_1.slice(0, 12)}-advisory.json`),
    `${JSON.stringify({ sourceSha: SHA_1, stage: "build", attemptId: "attempt-new", terminal: false })}\n`,
  );
  expect(hasFailureRecordSince(dir, SHA_1, 0, { attemptId: "attempt-other" })).toBe(false);
  NodeFS.writeFileSync(
    NodePath.join(failures, `${SHA_1.slice(0, 12)}-legacy.json`),
    `${JSON.stringify({ sourceSha: SHA_1, stage: "build" })}\n`,
  );
  expect(hasFailureRecordSince(dir, SHA_1, 0, { attemptId: "attempt-other" })).toBe(false);
  expect(hasFailureRecordSince(dir, SHA_1, 0, { legacy: true })).toBe(true);
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("settles a success that lands while cancel is running", async () => {
  let main: string = SHA_1;
  let cancelCalls = 0;
  const events: Array<WatcherEvent> = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => main,
      startBuild: () => ({
        sha: SHA_1,
        pid: 4242,
        attemptId: "attempt-late",
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
        cancel: async () => {
          cancelCalls += 1;
          return true;
        },
      }),
      readAttemptOutcome: () => {
        if (cancelCalls === 0) return undefined;
        return { skipped: false, reason: undefined, exitCode: 0 };
      },
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0, buildOnStart: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  main = SHA_2;
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  expect(cancelCalls).toBe(1);
  expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
});

it("keeps an adopted build when cancel cannot tell that the process is ours", async () => {
  let cancelCalls = 0;
  const events: Array<WatcherEvent> = [];
  const startedAt = 4_102_444_800_000;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        throw new Error("should not start");
      },
      externalBuildMatch: () => "ours",
      cancelExternal: async () => {
        cancelCalls += 1;
        return false;
      },
      onEvent: (event) => {
        events.push(event);
      },
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_1, pid: process.pid, startedAt },
    },
  );
  await controller.initialize(0);
  expect((await controller.tick(startedAt + 1_000)).action).toBe("running");
  expect(cancelCalls).toBe(1);
  expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
  expect((await controller.tick(startedAt + 2_000)).action).toBe("running");
});

it("does not cancel a build that published an exit code before cancel", async () => {
  let main: string = SHA_1;
  let cancelCalls = 0;
  let reads = 0;
  const events: Array<WatcherEvent> = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => main,
      startBuild: () => ({
        sha: SHA_1,
        pid: 4242,
        attemptId: "attempt-1",
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
        cancel: async () => {
          cancelCalls += 1;
        },
      }),
      readAttemptOutcome: () => {
        reads += 1;
        if (reads < 2) return undefined;
        return { skipped: false, reason: undefined, exitCode: 0 };
      },
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0, buildOnStart: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  main = SHA_2;
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  expect(cancelCalls).toBe(0);
  expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
});

it("lets a runner that has started finalizing publish before cancel", async () => {
  let main: string = SHA_1;
  let cancelCalls = 0;
  let reads = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => main,
      startBuild: () => ({
        sha: SHA_1,
        pid: 7,
        attemptId: "fin",
        done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => undefined),
        cancel: async () => {
          cancelCalls += 1;
        },
      }),
      readAttemptOutcome: () => {
        reads += 1;
        if (reads < 3) return undefined;
        return { skipped: false, reason: undefined, exitCode: 0 };
      },
      attemptIsFinalizing: () => reads < 3,
    },
    { debounceMs: 0, buildOnStart: true },
  );
  await controller.initialize(0);
  expect((await controller.tick(1_000)).action).toBe("started");
  main = SHA_2;
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  expect(cancelCalls).toBe(0);
  expect(controller.getLastCompletedSha()).toBe(SHA_1);
});

it("parks an unknown skip reason after three attempts", async () => {
  let starts = 0;
  const events: Array<WatcherEvent> = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: starts,
          done: Promise.resolve({ code: 1, signal: null }),
          cancel: async () => undefined,
        };
      },
      readAttemptOutcome: () => ({ skipped: true, reason: "mystery", exitCode: undefined }),
      onEvent: (event) => {
        events.push(event);
      },
    },
    { debounceMs: 0, initialCompletedSha: SHA_1 },
  );
  await controller.initialize(0);
  for (const nowMs of [1_000, 2_000, 3_000]) {
    expect((await controller.tick(nowMs)).action).toBe("started");
    await Promise.resolve();
    await Promise.resolve();
  }
  expect((await controller.tick(4_000)).action).toBe("idle");
  expect(starts).toBe(3);
  expect(events.some((event) => event.type === "retries_exhausted")).toBe(true);
});

it.effect("keeps an advisory failure record from replacing the terminal one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* escalateReleaseFailure({
      stateDir: dir,
      payload: { sourceSha: SHA_1, stage: "lock-busy", message: "busy" },
      terminal: false,
      notify: "owner",
    });
    yield* escalateReleaseFailure({
      stateDir: dir,
      payload: { sourceSha: SHA_1, stage: "build", message: "broke" },
      notify: "owner",
    });
    const names = yield* fs.readDirectory(path.join(dir, "failures"));
    expect(names.filter((name) => name.includes("-advisory-"))).toHaveLength(1);
    expect(names.filter((name) => name.includes("-terminal-"))).toHaveLength(1);
    expect(hasFailureRecordSince(dir, SHA_1, 0)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("spawns a Windows corepack.cmd when an extensionless shim is first on PATH", () =>
  Effect.gen(function* () {
    if (HostProcess.Platform.defaultValue() !== "win32") return;
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-corepack-cmd-"));
    const nodeDir = NodePath.join(root, "node");
    const bin = NodePath.join(root, "bin");
    const worktree = NodePath.join(root, "wt");
    NodeFS.mkdirSync(nodeDir);
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(worktree);
    NodeFS.writeFileSync(NodePath.join(nodeDir, "node.exe"), "");
    NodeFS.writeFileSync(NodePath.join(bin, "corepack"), "not-a-command\n");
    NodeFS.writeFileSync(NodePath.join(bin, "corepack.cmd"), "@echo off\r\necho fallback-ok\r\n");
    const env = windowsCommandEnv(bin);
    const spawn = yield* resolveInstallSpawn({
      args: [],
      worktreeDir: worktree,
      nodePath: NodePath.join(nodeDir, "node.exe"),
      env,
    });
    expect(spawn.shell).toBe(true);
    const result = yield* Effect.promise(() =>
      runLoggedCommand({
        command: spawn.command,
        args: [...spawn.args],
        shell: true,
        logPath: NodePath.join(worktree, "corepack.log"),
        timeoutMs: 15_000,
        env,
      }),
    );
    expect(result.code).toBe(0);
    expect(result.exited).toBe(true);
    expect(result.stdout).toContain("fallback-ok");
    NodeFS.rmSync(root, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("refuses a pnpm whose version does not match the packageManager pin", () =>
  Effect.gen(function* () {
    if (HostProcess.Platform.defaultValue() !== "win32") return;
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-pnpm-pin-"));
    const nodeDir = NodePath.join(root, "node");
    const bin = NodePath.join(root, "bin");
    const worktree = NodePath.join(root, "wt");
    NodeFS.mkdirSync(nodeDir);
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(worktree);
    NodeFS.writeFileSync(NodePath.join(nodeDir, "node.exe"), "");
    NodeFS.writeFileSync(
      NodePath.join(worktree, "package.json"),
      `${JSON.stringify({ packageManager: "pnpm@12.14.0" })}\n`,
    );
    NodeFS.writeFileSync(
      NodePath.join(bin, "pnpm.cmd"),
      `@echo off\r\ncd > "${NodePath.join(worktree, "pnpm-cwd.txt")}"\r\nexit /b 7\r\n`,
    );
    const env = windowsCommandEnv(bin);
    const exited = yield* resolveInstallSpawn({
      args: ["pnpm", "install"],
      worktreeDir: worktree,
      nodePath: NodePath.join(nodeDir, "node.exe"),
      env,
    }).pipe(Effect.flip);
    expect(exited._tag).toBe("PipelineError");
    expect(exited.stage).toBe("install");
    expect(exited.message).toContain("exited 7");
    expect(
      NodeFS.readFileSync(NodePath.join(worktree, "pnpm-cwd.txt"), "utf8").toLowerCase(),
    ).toContain("wt");
    NodeFS.writeFileSync(NodePath.join(bin, "pnpm.cmd"), "@echo off\r\necho 9.9.9\r\n");
    const error = yield* resolveInstallSpawn({
      args: ["pnpm", "install"],
      worktreeDir: worktree,
      nodePath: NodePath.join(nodeDir, "node.exe"),
      env,
    }).pipe(Effect.flip);
    expect(error._tag).toBe("PipelineError");
    expect(error.stage).toBe("install");
    expect(error.message).toContain("12.14.0");
    NodeFS.writeFileSync(NodePath.join(bin, "pnpm.cmd"), "@echo off\r\necho 12.14.0\r\n");
    const spawn = yield* resolveInstallSpawn({
      args: ["pnpm", "install"],
      worktreeDir: worktree,
      nodePath: NodePath.join(nodeDir, "node.exe"),
      env,
    });
    expect(spawn.shell).toBe(true);
    NodeFS.rmSync(root, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("fails a stage when its stop never settles", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-stop-"));
  let pid: number | undefined;
  try {
    const result = await runLoggedCommand({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1e9)"],
      logPath: NodePath.join(dir, "stage.log"),
      timeoutMs: 30,
      timeoutGraceMs: 40,
      stopProcess: () => new Promise(() => undefined),
    });
    pid = result.pid;
    expect(result.timedOut).toBe(true);
    expect(result.code).toBeNull();
  } finally {
    if (pid !== undefined) await killProcessTree(pid);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("holds a git worktree command until the child exits", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-git-hold-"));
  const logPath = NodePath.join(dir, "remove.log");
  const notices: string[] = [];
  let pid: number | undefined;
  try {
    const result = await runLoggedCommand({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1e9)"],
      logPath,
      timeoutMs: 1_000,
      waitForExit: true,
      stillRunningLabel: "remove",
      onStillRunning: (message) => {
        notices.push(message);
        const match = /pid (\d+)/.exec(message);
        const parsed = match?.[1] !== undefined ? Number(match[1]) : undefined;
        if (parsed !== undefined) {
          pid = parsed;
          void killProcessTree(parsed);
        }
      },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(
      /git worktree remove still running after 1s, pid \d+; holding run\.lock/,
    );
    expect(result.timedOut).toBe(false);
    expect(result.exited).toBe(true);
    expect(NodeFS.readFileSync(logPath, "utf8")).toContain("holding run.lock");
  } finally {
    if (pid !== undefined) await killProcessTree(pid);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("does not log build_cancelled when an adopted stop fails and the runner exits on its own", async () => {
  const stillHeld = await confirmProcessStop(process.pid, {
    kill: async () => false,
    isAlive: () => true,
    exited: Promise.resolve(false),
  });
  expect(stillHeld).toBe(false);
  const selfExited = await confirmProcessStop(process.pid, {
    kill: async () => false,
    isAlive: () => false,
    exited: Promise.resolve(true),
  });
  expect(selfExited).toBeUndefined();
  const events: Array<WatcherEvent> = [];
  const startedAt = 4_102_444_800_000;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        throw new Error("should not start");
      },
      externalBuildMatch: () => "ours",
      cancelExternal: () => Promise.resolve(selfExited),
      readAttemptOutcome: () => undefined,
      onEvent: (event) => {
        events.push(event);
      },
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_1, pid: process.pid, startedAt },
    },
  );
  await controller.initialize(0);
  expect((await controller.tick(startedAt + 1_000)).action).toBe("cancelled_and_queued");
  expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
});

const ADOPTED_STARTED_AT = 4_102_444_800_000;

function spawnHeldChild(script: string): number {
  const child = NodeChildProcess.spawn(process.execPath, ["-e", script], {
    stdio: "ignore",
    windowsHide: true,
  });
  if (child.pid === undefined) throw new Error("held child did not start");
  return child.pid;
}

function watchAdoptedPid(input: {
  readonly pid: number;
  readonly events: WatcherEvent[];
  readonly cancelExternal: (pid: number) => Promise<boolean | undefined>;
  readonly stateDir?: string;
  readonly startBuild?: () => RunningBuildHandle;
}): MainReleaseWatchController {
  return new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild:
        input.startBuild ??
        (() => {
          throw new Error("should not start");
        }),
      externalBuildMatch: () => "ours",
      cancelExternal: (pid) => input.cancelExternal(pid),
      readAttemptOutcome: (sha, pid, attempt) =>
        input.stateDir ? readAttemptOutcome(input.stateDir, sha, pid, attempt) : undefined,
      onEvent: (event) => {
        input.events.push(event);
      },
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: {
        sha: SHA_1,
        pid: input.pid,
        startedAt: ADOPTED_STARTED_AT,
        attemptId: "attempt-adopted",
      },
    },
  );
}

it("does not log build_cancelled when a pid-only stop fails and the process exits", async () => {
  const pid = spawnHeldChild("setInterval(() => process.exit(0), 200)");
  const events: WatcherEvent[] = [];
  try {
    const controller = watchAdoptedPid({
      pid,
      events,
      cancelExternal: (target) => confirmProcessStop(target, { kill: async () => false }),
    });
    await controller.initialize(0);
    expect((await controller.tick(ADOPTED_STARTED_AT + 1_000)).action).toBe("cancelled_and_queued");
    expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
  } finally {
    await killProcessTree(pid);
  }
});

it("keeps tracking when a pid-only stop fails and the process stays alive", async () => {
  const pid = spawnHeldChild("setInterval(() => {}, 1e9)");
  const events: WatcherEvent[] = [];
  try {
    const controller = watchAdoptedPid({
      pid,
      events,
      cancelExternal: (target) => confirmProcessStop(target, { kill: async () => false }),
    });
    await controller.initialize(0);
    expect((await controller.tick(ADOPTED_STARTED_AT + 1_000)).action).toBe("running");
    expect((await controller.tick(ADOPTED_STARTED_AT + 2_000)).action).toBe("running");
    expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
    expect(isProcessAlive(pid)).toBe(true);
  } finally {
    await killProcessTree(pid);
  }
});

it("logs one build_cancelled when a pid-only stop kills the process", async () => {
  const pid = spawnHeldChild("setInterval(() => {}, 1e9)");
  const events: WatcherEvent[] = [];
  let started = false;
  try {
    const controller = watchAdoptedPid({
      pid,
      events,
      cancelExternal: (target) => confirmProcessStop(target),
      startBuild: () => {
        started = true;
        return {
          sha: SHA_2,
          pid: 1,
          done: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
            () => undefined,
          ),
          cancel: async () => false,
        };
      },
    });
    await controller.initialize(0);
    expect((await controller.tick(ADOPTED_STARTED_AT + 1_000)).action).toBe("cancelled_and_queued");
    expect(events.filter((event) => event.type === "build_cancelled")).toEqual([
      { type: "build_cancelled", cancelledSha: SHA_1, nextSha: SHA_2 },
    ]);
    expect((await controller.tick(ADOPTED_STARTED_AT + 2_000)).action).toBe("started");
    expect(started).toBe(true);
  } finally {
    await killProcessTree(pid);
  }
});

it("prefers an outcome published during a pid-only stop over build_cancelled", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-adopted-outcome-"));
  const pid = spawnHeldChild("setInterval(() => {}, 1e9)");
  const events: WatcherEvent[] = [];
  try {
    const controller = watchAdoptedPid({
      pid,
      events,
      stateDir: dir,
      cancelExternal: async (target) => {
        writeBuildOutcome(dir, SHA_1, target, 0, undefined, "attempt-adopted");
        return confirmProcessStop(target);
      },
    });
    await controller.initialize(0);
    expect((await controller.tick(ADOPTED_STARTED_AT + 1_000)).action).toBe("cancelled_and_queued");
    expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
    expect(controller.getLastCompletedSha()).toBe(SHA_1);
  } finally {
    await killProcessTree(pid);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("records a worktree-busy skip without an exit code", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-wt-busy-"));
  const message = "Release worktree C:\\held is still in use";
  writeSkippedBuildOutcome(dir, SHA_1, 42, "worktree-busy", undefined, "attempt-a", message);
  expect(readSkippedBuildReason(dir, SHA_1, 42, { attemptId: "attempt-a" })).toBe("worktree-busy");
  expect(readAttemptOutcome(dir, SHA_1, 42, { attemptId: "attempt-a" })?.detail).toBe(message);
  expect(readBuildOutcome(dir, SHA_1, 42, { attemptId: "attempt-a" })).toBeUndefined();
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("redacts absolute paths before truncating owner alerts", () => {
  const text = redactOwnerAlertText(
    String.raw`Failure C:\Users\elias\private\secrets.txt and D:\build\output.apk`,
    String.raw`C:\Users\elias`,
  );
  expect(text).toContain("~/secrets.txt");
  expect(text).toContain("output.apk");
  expect(text).not.toContain("private");
  expect(text).not.toContain("D:");
});

it("counts only APK-relevant commits in git history and returns undefined for non-ancestors", async () => {
  const repo = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-rel-count-"));
  const git = (args: readonly string[]) => {
    const res = NodeChildProcess.spawnSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  const commit = (files: Readonly<Record<string, string | null>>, message: string) => {
    for (const [rel, content] of Object.entries(files)) {
      const full = NodePath.join(repo, rel);
      if (content === null) {
        NodeFS.rmSync(full, { force: true });
      } else {
        NodeFS.mkdirSync(NodePath.dirname(full), { recursive: true });
        NodeFS.writeFileSync(full, content);
      }
    }
    git(["add", "-A"]);
    git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };
  try {
    git(["init"]);
    git(["config", "user.email", "test@example.invalid"]);
    git(["config", "user.name", "Test"]);
    const base = commit({ "apps/mobile/src/App.tsx": "v0\n" }, "base");
    const c1 = commit(
      {
        "docs/readme.md": "doc\n",
        "oxlint-plugin-t3code/rule.ts": "lint\n",
        "packages/source-control-github/src/server/driver.ts": "srv\n",
      },
      "irrelevant",
    );
    expect(await countRelevantCommitsSince(repo, base, c1)).toBe(0);

    const c2 = commit(
      { "apps/mobile/src/App.tsx": "v1\n", "apps/mobile/src/features/home/List.tsx": "v1\n" },
      "fix(mobile): shorter list",
    );
    const c3 = commit({ "pnpm-lock.yaml": "lock\n" }, "unclassified counts as relevant");
    const c4 = commit(
      { "apps/mobile/src/App.tsx": null, "apps/web/src/App.tsx": "v1\n" },
      "moved out of mobile still counts as relevant",
    );
    expect(await countRelevantCommitsSince(repo, base, c2)).toBe(1);
    expect(await countRelevantCommitsSince(repo, base, c3)).toBe(2);
    expect(await countRelevantCommitsSince(repo, base, c4)).toBe(3);
    expect(await countRelevantCommitsSince(repo, c4, base)).toBeUndefined();
    expect(await appChangesSince(repo, base, c3, "lite")).toEqual([
      { c: c3.slice(0, 9), s: "Unclassified counts as relevant", p: [] },
      { c: c2.slice(0, 9), s: "Shorter list", p: ["threads"] },
      { c: c1.slice(0, 9) },
    ]);
  } finally {
    NodeFS.rmSync(repo, { recursive: true, force: true });
  }
});

it("supersedes an in-flight build only after 3 relevant commits and skips irrelevant main moves", async () => {
  expect(SUPERSEDE_RELEVANT_COMMIT_THRESHOLD).toBe(3);
  const SHA_3 = "3".repeat(40);
  const SHA_4 = "4".repeat(40);
  const SHA_5 = "5".repeat(40);
  const SHA_6 = "6".repeat(40);
  const SHA_7 = "7".repeat(40);
  const SHA_8 = "8".repeat(40);
  const counts = new Map<string, number>([
    [`${SHA_1}..${SHA_2}`, 0],
    [`${SHA_2}..${SHA_3}`, 1],
    [`${SHA_3}..${SHA_4}`, 0],
    [`${SHA_3}..${SHA_5}`, 1],
    [`${SHA_3}..${SHA_6}`, 2],
    [`${SHA_3}..${SHA_7}`, 3],
    [`${SHA_2}..${SHA_7}`, 4],
    [`${SHA_7}..${SHA_8}`, 0],
  ]);
  let currentSha: string = SHA_1;
  const startedShas: string[] = [];
  const skippedRecorded: Array<{ sha: string; reason: string }> = [];
  const events: WatcherEvent[] = [];
  const handles: Array<{
    sha: string;
    cancelled: boolean;
    resolveDone: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
  }> = [];

  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => currentSha,
      countRelevantCommits: async (from, to) => counts.get(`${from}..${to}`),
      recordSkippedOutcome: (sha, reason) => skippedRecorded.push({ sha, reason }),
      onEvent: (event) => events.push(event),
      startBuild: (sha) => {
        startedShas.push(sha);
        let resolveDone!: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
          resolveDone = r;
        });
        const entry = { sha, cancelled: false, resolveDone };
        handles.push(entry);
        return {
          sha,
          pid: 2000 + handles.length,
          done,
          cancel: async () => {
            entry.cancelled = true;
            resolveDone({ code: null, signal: "SIGTERM" });
            return true;
          },
        };
      },
    },
    { debounceMs: 0 },
  );

  await controller.initialize(0);
  // Irrelevant commit skips without starting a build or creating a worktree.
  currentSha = SHA_2;
  expect((await controller.tick(1_000)).action).toBe("skipped");
  expect(startedShas).toEqual([]);
  expect(skippedRecorded).toEqual([{ sha: SHA_2, reason: "irrelevant" }]);
  expect(controller.getLastCompletedSha()).toBe(SHA_2);
  expect((await controller.tick(2_000)).action).toBe("idle");

  // Relevant commit starts a build.
  currentSha = SHA_3;
  expect((await controller.tick(3_000)).action).toBe("started");
  expect(startedShas).toEqual([SHA_3]);

  // 0, 1, and 2 relevant commits since SHA_3 do NOT supersede the active build.
  for (const sha of [SHA_4, SHA_5, SHA_6]) {
    currentSha = sha;
    expect((await controller.tick(4_000)).action).toBe("running");
    expect(handles[0]!.cancelled).toBe(false);
  }

  // 3rd relevant commit supersedes the active build and queues SHA_7.
  currentSha = SHA_7;
  expect((await controller.tick(5_000)).action).toBe("cancelled_and_queued");
  expect(handles[0]!.cancelled).toBe(true);
  expect((await controller.tick(6_000)).action).toBe("started");
  expect(startedShas).toEqual([SHA_3, SHA_7]);

  // While SHA_7 builds, an irrelevant commit SHA_8 lands: does not cancel, and is skipped after SHA_7 completes.
  currentSha = SHA_8;
  expect((await controller.tick(7_000)).action).toBe("running");
  handles[1]!.resolveDone({ code: 0, signal: null });
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.getLastCompletedSha()).toBe(SHA_7);
  expect((await controller.tick(8_000)).action).toBe("skipped");
  expect(startedShas).toEqual([SHA_3, SHA_7]);
  expect(skippedRecorded).toEqual([
    { sha: SHA_2, reason: "irrelevant" },
    { sha: SHA_8, reason: "irrelevant" },
  ]);
  expect(events.filter((e) => e.type === "build_skipped")).toEqual([
    { type: "build_skipped", sha: SHA_2, reason: "irrelevant" },
    { type: "build_skipped", sha: SHA_8, reason: "irrelevant" },
  ]);
});

it.live.each(["measure:lite", "measure-apk:lite", "pack-ota:lite", "build-apk:lite"])(
  "queues Plus once, before Lite is built, when %s fails and is tried again",
  (stage) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const ledgerDir = path.join(stateDir, "ledger");
      const releasesDir = path.join(stateDir, "releases");
      const jobs = (["plus", "lite"] as const).map((variant) => ({
        jobId: `${SHA_1}:${variant}`,
        sourceSha: SHA_1,
        variant,
        package: variant === "plus" ? "com.t3tools.t3code" : "local.t3.lite",
        action: "apk" as const,
        reason: "native-change",
      }));
      const built: Array<string> = [];
      const jobIds = getDeliveryQueueStatus(stateDir).pipe(
        Effect.map(({ items }) => items.map((item) => item.jobId)),
      );
      // Nothing but the state directory links the attempts, so the second can be a new process.
      const attempt = (retry: boolean) =>
        executePairedReleaseJobs({
          stateDir,
          ledgerDir,
          releasesDir,
          sourceSha: SHA_1,
          ledgerPlan: { approvalId: "measure", sourceSha: SHA_1, jobs },
          jobs: jobs.map((job) =>
            stage === `measure:${job.variant}` && !retry ? { ...job, action: "fail" } : job,
          ),
          buildJob: Effect.fnUntraced(function* (job) {
            built.push(`${job.variant}${retry ? " again" : ""}`);
            if (job.variant === "lite") {
              expect(yield* Effect.orDie(jobIds)).toEqual([`${SHA_1}:plus`]);
              if (!retry) return yield* new PipelineError({ stage, message: "timeout" });
            }
            const artifactPath = path.join(stateDir, `${job.variant}.apk`);
            yield* Effect.orDie(fs.writeFileString(artifactPath, job.variant));
            return {
              variant: job.variant,
              releaseRecord: { sourceSha: job.sourceSha, variant: job.variant, action: "apk" },
              deliveryItem: {
                jobId: job.jobId,
                sourceSha: job.sourceSha,
                variant: job.variant,
                package: job.package,
                kind: "apk" as const,
                artifactPath,
                artifactSha256: yield* Effect.orDie(sha256File(artifactPath)),
                runtimeVersion: "rt-1",
                updateCertificate: CERT_FP,
                versionCode: 1,
              },
            };
          }),
        });
      expect((yield* Effect.flip(attempt(false))).stage).toBe(stage);
      expect(releaseFailureDisposition({ attempt: 1, stage })).toBe("retry-silently");
      expect(yield* jobIds).toEqual([`${SHA_1}:plus`]);
      expect(yield* fs.exists(path.join(releasesDir, `${SHA_1}-plus.json`))).toBe(true);
      expect(yield* fs.exists(path.join(ledgerDir, `${SHA_1}.json`))).toBe(false);

      expect(yield* attempt(true)).toMatchObject([{ variant: "plus" }, { variant: "lite" }]);
      expect(built.filter((variant) => variant.startsWith("plus"))).toEqual(["plus"]);
      expect(built.at(-1)).toBe("lite again");
      expect(yield* jobIds).toEqual([`${SHA_1}:plus`, `${SHA_1}:lite`]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each([
  { plus: "pack-ota:plus", lite: "pack-ota:lite" },
  { plus: "measure:plus", lite: "build-apk:lite" },
])("names every app that failed: $plus and $lite", (stages) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const jobs = (["plus", "lite"] as const).map((variant) => ({
      jobId: `${SHA_1}:${variant}`,
      sourceSha: SHA_1,
      variant,
      package: variant,
      action: stages[variant].startsWith("measure:") ? ("fail" as const) : ("ota" as const),
      reason: `no ${variant}`,
    }));
    const failure = yield* executePairedReleaseJobs({
      stateDir,
      ledgerDir: stateDir,
      releasesDir: stateDir,
      sourceSha: SHA_1,
      ledgerPlan: {},
      jobs,
      buildJob: ({ variant }) =>
        Effect.fail(new PipelineError({ stage: stages[variant], message: `no ${variant}` })),
    }).pipe(Effect.flip);
    expect(failure.stage).toBe(`${stages.plus} and ${stages.lite}`);
    expect(failure.message).toBe(`${stages.plus}: no plus; ${stages.lite}: no lite`);
    expect(releaseFailureDisposition({ attempt: 1, stage: failure.stage })).toBe("retry-silently");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("leaves out an update with the same content as the newest release of its app", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const releasesDir = path.join(stateDir, "releases");
    const artifact = (commit: string) => path.join(stateDir, `${commit}.t3update`);
    const release = Effect.fn("release")(function* (
      commit: string,
      action: "apk" | "ota",
      contentHash?: string,
    ) {
      const sourceSha = commit.repeat(40);
      yield* fs.writeFileString(artifact(commit), commit);
      const job = {
        jobId: `${sourceSha}:plus`,
        sourceSha,
        variant: "plus" as const,
        package: "com.t3tools.t3code",
        action,
        reason: null,
      };
      const [built] = yield* executePairedReleaseJobs({
        stateDir,
        ledgerDir: path.join(stateDir, "ledger"),
        releasesDir,
        sourceSha,
        ledgerPlan: { sourceSha, jobs: [job] },
        jobs: [job],
        buildJob: () =>
          Effect.succeed({
            variant: job.variant,
            releaseRecord: { sourceSha, variant: job.variant, action, contentHash },
            deliveryItem: {
              jobId: job.jobId,
              sourceSha,
              variant: job.variant,
              package: job.package,
              kind: action,
              artifactPath: artifact(commit),
              artifactSha256: NodeCrypto.createHash("sha256").update(commit).digest("hex"),
              runtimeVersion: "rt-1",
              updateCertificate: CERT_FP,
            },
          }),
      });
      return built?.action;
    });
    expect(yield* release("1", "ota", "content-1")).toBe("ota");
    expect(yield* release("2", "ota", "content-1")).toBe("skip");
    expect(yield* release("3", "ota", "content-2")).toBe("ota");
    expect(yield* release("4", "apk")).toBe("apk");
    expect(yield* release("5", "ota", "content-2")).toBe("ota");
    yield* fs.remove(artifact("5"));
    expect(yield* release("6", "ota", "content-2")).toBe("ota");
    const queue = yield* getDeliveryQueueStatus(stateDir);
    expect(queue.items.map((item) => item.sourceSha[0])).toEqual(["1", "3", "4", "5", "6"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("releases Plus alone and refuses another plan for a commit that is out", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const releasesDir = path.join(stateDir, "releases");
    const jobs = [
      {
        jobId: `${SHA_2}:plus`,
        sourceSha: SHA_2,
        variant: "plus" as const,
        package: "com.t3tools.t3code",
        action: "apk" as const,
        reason: "native-change",
      },
      {
        jobId: `${SHA_2}:lite`,
        sourceSha: SHA_2,
        variant: "lite" as const,
        package: "local.t3.lite",
        action: "skip" as const,
        reason: "No Lite files changed since the newest release.",
      },
    ];
    let builds = 0;
    const release = (approvalId: string) =>
      executePairedReleaseJobs({
        stateDir,
        ledgerDir: path.join(stateDir, "ledger"),
        releasesDir,
        sourceSha: SHA_2,
        ledgerPlan: { approvalId, sourceSha: SHA_2, jobs },
        jobs,
        buildJob: (job) => {
          builds += 1;
          return Effect.succeed({
            variant: job.variant,
            releaseRecord: { sourceSha: SHA_2, variant: "plus", action: "apk" },
            deliveryItem: {
              jobId: job.jobId,
              sourceSha: SHA_2,
              variant: "plus" as const,
              package: job.package,
              kind: "apk" as const,
              artifactPath: path.join(stateDir, "plus.apk"),
              artifactSha256: ARTIFACT_SHA,
              runtimeVersion: "rt-1",
              updateCertificate: CERT_FP,
              versionCode: 55,
            },
          });
        },
      });
    yield* release("first");
    expect(yield* fs.readDirectory(releasesDir)).toEqual([`${SHA_2}-plus.json`]);
    expect((yield* getDeliveryQueueStatus(stateDir)).items.map((item) => item.jobId)).toEqual([
      `${SHA_2}:plus`,
    ]);
    const conflict = yield* release("second").pipe(Effect.flip);
    expect(conflict.message).toContain("A different personal Android plan already exists");
    expect(builds).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("logs build_finished with superseded:false and settles when a build exits on its own during cancel", async () => {
  let currentSha: string = SHA_1;
  const events: Array<WatcherEvent> = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => currentSha,
      startBuild: (sha) => {
        let resolveDone!: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
          resolveDone = r;
        });
        return {
          sha,
          pid: 4242,
          done,
          cancel: async () => {
            resolveDone({ code: 0, signal: null });
            return undefined;
          },
        };
      },
      onEvent: (event) => events.push(event),
    },
    { debounceMs: 0 },
  );
  await controller.initialize(0);
  currentSha = SHA_2;
  expect((await controller.tick(1_000)).action).toBe("started");
  currentSha = "3".repeat(40);
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  await Promise.resolve();
  await Promise.resolve();
  expect(events.some((event) => event.type === "build_cancelled")).toBe(false);
  expect(events.filter((event) => event.type === "build_finished")).toEqual([
    { type: "build_finished", sha: SHA_2, exitCode: 0, superseded: false },
  ]);
  expect(controller.getLastCompletedSha()).toBe(SHA_2);
});

it("does not re-attach an already-exited build when cancel times out and returns false", async () => {
  const SHA_3 = "3".repeat(40);
  let currentSha: string = SHA_1;
  const startedShas: string[] = [];
  const events: Array<WatcherEvent> = [];
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => currentSha,
      startBuild: (sha) => {
        startedShas.push(sha);
        let resolveDone!: (result: { code: number | null; signal: NodeJS.Signals | null }) => void;
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
          resolveDone = r;
        });
        return {
          sha,
          pid: 5000 + startedShas.length,
          done,
          cancel: async () => {
            resolveDone({ code: 0, signal: null });
            await Promise.resolve();
            return false;
          },
        };
      },
      onEvent: (event) => events.push(event),
    },
    { debounceMs: 0 },
  );
  await controller.initialize(0);
  currentSha = SHA_2;
  expect((await controller.tick(1_000)).action).toBe("started");
  currentSha = SHA_3;
  expect((await controller.tick(2_000)).action).toBe("cancelled_and_queued");
  expect(controller.getActiveSha()).toBeUndefined();
  expect(controller.getLastCompletedSha()).toBe(SHA_2);
  expect(events.filter((event) => event.type === "build_finished")).toEqual([
    { type: "build_finished", sha: SHA_2, exitCode: 0, superseded: false },
  ]);
  expect((await controller.tick(3_000)).action).toBe("started");
  expect(startedShas).toEqual([SHA_2, SHA_3]);
});

it("preserves heldOutcome.detail and emits build_finished when adopted external builds settle", async () => {
  const detail = "Release worktree C:\\t3rel\\2222222222 is still in use (pid 999)";
  const events: Array<WatcherEvent> = [];
  let starts = 0;
  const controller = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        starts += 1;
        return {
          sha: SHA_2,
          pid: 6000 + starts,
          attemptId: `attempt-${starts}`,
          done: Promise.resolve({ code: 1, signal: null }),
          cancel: async () => undefined,
        };
      },
      readAttemptOutcome: (_sha, _pid, attempt) => ({
        skipped: true,
        reason: "worktree-busy",
        exitCode: undefined,
        ...(attempt.attemptId === "attempt-adopted" ? { detail } : {}),
      }),
      onEvent: (event) => events.push(event),
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: 2147483646, attemptId: "attempt-adopted" },
    },
  );
  await controller.initialize(0);
  let now = 1_000;
  // Tick 1 settles the adopted build's worktree-busy skip (count = 1) and enters backoff.
  expect((await controller.tick(now)).action).toBe("debouncing");
  expect(events.filter((event) => event.type === "build_finished")).toEqual([
    { type: "build_finished", sha: SHA_2, exitCode: null, superseded: false },
  ]);
  // Two more retries hit count = 3 and emit worktree_busy_repeated with the preserved detail.
  now += WORKTREE_BUSY_BACKOFF_MS[0];
  expect((await controller.tick(now)).action).toBe("started");
  await Promise.resolve();
  await Promise.resolve();
  now += WORKTREE_BUSY_BACKOFF_MS[1];
  expect((await controller.tick(now)).action).toBe("started");
  await Promise.resolve();
  await Promise.resolve();
  expect(events.filter((event) => event.type === "worktree_busy_repeated")).toEqual([
    { type: "worktree_busy_repeated", sha: SHA_2, message: detail, attemptId: "attempt-2" },
  ]);

  // Also verify adopted build settling with success logs build_finished(0, superseded: false).
  const okEvents: Array<WatcherEvent> = [];
  const okController = new MainReleaseWatchController(
    {
      resolveMainSha: async () => SHA_2,
      startBuild: () => {
        throw new Error("should not start");
      },
      readBuildOutcome: () => 0,
      onEvent: (event) => okEvents.push(event),
    },
    {
      debounceMs: 0,
      initialCompletedSha: SHA_1,
      initialExternalBuild: { sha: SHA_2, pid: 2147483646 },
    },
  );
  await okController.initialize(0);
  expect((await okController.tick(1_000)).action).toBe("idle");
  expect(okEvents.filter((event) => event.type === "build_finished")).toEqual([
    { type: "build_finished", sha: SHA_2, exitCode: 0, superseded: false },
  ]);
});

it.live(
  "does not self-block or leak a lock when post-create readFile hits transient or repeated EBUSY",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const transientLock = path.join(dir, "transient.lock");
      let transientReads = 0;
      const transientResult = yield* withFileLock(transientLock, Effect.succeed("acquired"), {
        timeoutMs: 1_000,
        pollMs: 25,
        readLockFile: async (filePath, encoding) => {
          transientReads += 1;
          if (transientReads === 1) {
            throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
          }
          return NodeFS.readFileSync(filePath, encoding);
        },
      });
      expect(transientResult).toBe("acquired");
      expect(transientReads).toBe(2);
      expect(yield* fs.exists(transientLock)).toBe(false);

      // Even if all post-create readFile retries fail with EBUSY right after wx creation,
      // the creator still treats the lock as owned so ensuring() releases it cleanly.
      const repeatedLock = path.join(dir, "repeated.lock");
      const repeatedResult = yield* withFileLock(repeatedLock, Effect.succeed("owned"), {
        timeoutMs: 1_000,
        pollMs: 25,
        readLockFile: async () => {
          throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        },
      });
      expect(repeatedResult).toBe("owned");
      expect(yield* fs.exists(repeatedLock)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("retries renameReplacing on Windows EBUSY/EPERM and cleans temp file on failure", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-rename-"));
  try {
    const src = NodePath.join(dir, "a.tmp");
    const dst = NodePath.join(dir, "target.json");
    NodeFS.writeFileSync(src, "next");
    let attempts = 0;
    await renameReplacing(src, dst, {
      removeSourceOnError: true,
      renameImpl: async (from, to) => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error("locked"), { code: attempts === 1 ? "EBUSY" : "EPERM" });
        }
        NodeFS.renameSync(from, to);
      },
    });
    expect(attempts).toBe(3);
    expect(NodeFS.readFileSync(dst, "utf8")).toBe("next");
    expect(NodeFS.existsSync(src)).toBe(false);

    // Non-transient failure cleans up the temp file when removeSourceOnError is true.
    const badSrc = NodePath.join(dir, "bad.tmp");
    NodeFS.writeFileSync(badSrc, "stale");
    await expect(
      renameReplacing(badSrc, dst, {
        removeSourceOnError: true,
        renameImpl: async () => {
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        },
      }),
    ).rejects.toThrow("missing");
    expect(NodeFS.existsSync(badSrc)).toBe(false);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it.live("writes watcher-heartbeat.json at most every 30s and swallows write errors", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const hbPath = path.join(dir, "watcher-heartbeat.json");

    expect(WATCHER_HEARTBEAT_INTERVAL_MS).toBe(30_000);
    const writeHb = createWatcherHeartbeatWriter(dir, { pid: 9876 });
    expect(writeHb(1_000_000, SHA_1)).toBe(true);
    expect(JSON.parse(NodeFS.readFileSync(hbPath, "utf8"))).toEqual({
      at: 1_000_000,
      pid: 9876,
      sha: SHA_1,
    });
    expect(writeHb(1_029_999, SHA_2)).toBe(false);
    expect(JSON.parse(NodeFS.readFileSync(hbPath, "utf8"))).toEqual({
      at: 1_000_000,
      pid: 9876,
      sha: SHA_1,
    });
    expect(writeHb(1_030_000, SHA_2)).toBe(true);
    expect(JSON.parse(NodeFS.readFileSync(hbPath, "utf8"))).toEqual({
      at: 1_030_000,
      pid: 9876,
      sha: SHA_2,
    });
    expect(writeHb(1_000_000, SHA_1)).toBe(true);
    expect(JSON.parse(NodeFS.readFileSync(hbPath, "utf8"))).toEqual({
      at: 1_000_000,
      pid: 9876,
      sha: SHA_1,
    });
    expect(NodeFS.readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    const blockedDir = path.join(dir, "not-a-directory");
    NodeFS.writeFileSync(blockedDir, "file");
    expect(() =>
      writeWatcherHeartbeat(blockedDir, { at: 1_060_000, pid: 9876, sha: SHA_1 }),
    ).not.toThrow();

    const loopDir = yield* fs.makeTempDirectoryScoped();
    let calls = 0;
    const controller = new MainReleaseWatchController(
      {
        resolveMainSha: async () => {
          calls += 1;
          return calls <= 2 ? SHA_1 : SHA_2;
        },
        startBuild: () => {
          throw new Error("should not start");
        },
      },
      { debounceMs: 60_000 },
    );
    yield* runWatcherLoop({ stateDir: loopDir, controller, pollMs: 1, maxTicks: 2 });
    const loopHb = JSON.parse(
      NodeFS.readFileSync(path.join(loopDir, "watcher-heartbeat.json"), "utf8"),
    ) as { at: number; pid: number; sha: string | null };
    expect(loopHb.pid).toBe(process.pid);
    expect(loopHb.sha).toBe(SHA_1);
    expect(typeof loopHb.at).toBe("number");
    expect(NodeFS.readdirSync(loopDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("writes sanitized build-progress.json across stages, heavy-queue waits, and failures", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const progressPath = path.join(dir, "build-progress.json");

    let tick = 1_700_000_000_000;
    const dryRunTracker = createBuildProgressTracker({
      stateDir: dir,
      sourceSha: SHA_1,
      enabled: false,
      now: () => tick,
    });
    dryRunTracker.startAttempt(1);
    dryRunTracker.setStage("worktree");
    expect(NodeFS.existsSync(progressPath)).toBe(false);

    const tracker = createBuildProgressTracker({
      stateDir: dir,
      sourceSha: SHA_1,
      commitSubject: "feat(mobile): live build monitor",
      attemptId: "attempt-1",
      now: () => tick,
    });
    tracker.startAttempt(1);
    tick += 1_000;
    tracker.setStage("worktree", { activeLogFile: `${SHA_1.slice(0, 10)}-worktree.log` });
    tick += 1_000;
    tracker.setPlan([
      {
        jobId: "j-plus",
        sourceSha: SHA_1,
        variant: "plus",
        package: "com.t3tools.t3code",
        action: "apk",
        reason: "native-changed",
        detail: "UpdatesActivity.kt changed",
      },
      {
        jobId: "j-lite",
        sourceSha: SHA_1,
        variant: "lite",
        package: "local.t3.lite",
        action: "skip",
        reason: "No Lite changes",
      },
    ]);
    tick += 1_000;
    tracker.setHeavyQueue("plus", "release plus", {
      state: "waiting",
      since: tick,
      waitingForMemory: false,
      aheadCount: 1,
      running: [{ kind: "check", label: "check:changed", minutes: 4 }],
    });
    const waiting = JSON.parse(NodeFS.readFileSync(progressPath, "utf8")) as {
      state: string;
      stage: string;
      heavyQueue?: { state: string; aheadCount: number; running: Array<{ kind: string }> };
      jobs: Array<{ variant: string; status: string }>;
    };
    expect(waiting.state).toBe("running");
    expect(waiting.stage).toBe("building");
    expect(waiting.heavyQueue?.state).toBe("waiting");
    expect(waiting.heavyQueue?.aheadCount).toBe(1);
    expect(waiting.heavyQueue?.running[0]?.kind).toBe("check");
    expect(waiting.jobs).toEqual([
      expect.objectContaining({ variant: "plus", status: "waiting-turn" }),
      expect.objectContaining({ variant: "lite", status: "skipped" }),
    ]);

    tick += 5_000;
    tracker.setHeavyQueue("plus", "release plus", { state: "running", since: tick });
    tracker.updateJob(
      "plus",
      { status: "building", versionCode: 74, logFile: `${SHA_1.slice(0, 10)}-build-apk-plus.log` },
      { activeVariant: "plus", activeLogFile: `${SHA_1.slice(0, 10)}-build-apk-plus.log` },
    );
    const building = JSON.parse(NodeFS.readFileSync(progressPath, "utf8")) as {
      heavyQueue?: unknown;
      activeVariant?: string;
      activeLogFile?: string;
      jobs: Array<{ variant: string; status: string; versionCode?: number }>;
    };
    expect(building.heavyQueue).toBeUndefined();
    expect(building.activeVariant).toBe("plus");
    expect(building.activeLogFile).toBe(`${SHA_1.slice(0, 10)}-build-apk-plus.log`);
    expect(building.jobs[0]).toMatchObject({
      variant: "plus",
      status: "building",
      versionCode: 74,
    });

    tick += 2_000;
    tracker.finish("failed", {
      stage: "build-apk:plus",
      message: "Error in C:\\Users\\secret\\t3code\\apps\\mobile\\build.gradle: failed",
    });
    const failed = JSON.parse(NodeFS.readFileSync(progressPath, "utf8")) as {
      state: string;
      stage: string;
      error?: { stage: string; message: string };
    };
    expect(failed.state).toBe("failed");
    expect(failed.stage).toBe("failed");
    expect(failed.error?.stage).toBe("build-apk:plus");
    expect(failed.error?.message).not.toContain("C:\\Users\\secret");
    expect(failed.error?.message).toContain("build.gradle");
    expect(NodeFS.readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
