import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect, it } from "@effect/vitest";

import {
  certificateFingerprint,
  readVariantCertificateFingerprint,
} from "./lib/android-candidate-proof.ts";
import {
  type AndroidBridgeClient,
  callAcpMcpTool,
  confirmDeliveryState,
  DeliveryQueueError,
  drainDeliveryQueue,
  enqueueDeliveryItem,
  getDeliveryQueueStatus,
  makeMcpAndroidBridgeClient,
} from "./lib/android-delivery-queue.ts";
import {
  initialAttemptedShaForRestart,
  MainReleaseWatchController,
  rotateLegacyUtf16Log,
  runWatcherLoop,
  type RunningBuildHandle,
  type WatcherEvent,
} from "./lib/android-release-watcher.ts";
import {
  allocateAndroidVersionCode,
  isProcessAlive,
  withFileLock,
} from "./lib/android-version-allocator.ts";
import {
  escalateReleaseFailure,
  linkInstalledModules,
  readCommittedAndroidVersionFloor,
  releaseFailureDisposition,
} from "./run-personal-android-release.ts";

const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const CERT_FP = "a".repeat(64);
const ARTIFACT_SHA = "f".repeat(64);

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
      expect(first.versionCode).toBe(42);
      expect(first.reused).toBe(false);

      // Same SHA + content reuses allocation idempotently.
      const repeat = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_1,
      });
      expect(repeat.versionCode).toBe(42);
      expect(repeat.reused).toBe(true);

      // Different SHA gets strictly higher versionCode.
      const second = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: SHA_2,
      });
      expect(second.versionCode).toBe(43);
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
        24, 25, 26,
      ]);

      const floored = yield* allocateAndroidVersionCode({
        stateDir,
        packageName: "com.t3tools.t3code",
        sourceSha: "3".repeat(40),
        floorVersionCode: 50,
      });
      expect(floored.versionCode).toBe(51);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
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
          installed: true,
          privateRouteVerified: true,
        },
      });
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

it("rotates a PowerShell UTF-16 log and leaves a UTF-8 log in place", () => {
  const sep = process.platform === "win32" ? "\\" : "/";
  const base = process.env.TEMP || process.env.TMPDIR || "/tmp";
  const dir = NodeFS.mkdtempSync(`${base}${sep}t3-watcher-log-`);
  try {
    const log = `${dir}${sep}watcher.log`;
    NodeFS.writeFileSync(log, Buffer.from([0xff, 0xfe, 0x41, 0x00]));
    expect(rotateLegacyUtf16Log(log)).toBe(true);
    expect(NodeFS.existsSync(log)).toBe(false);
    expect(NodeFS.readFileSync(`${log}.utf16`).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));

    NodeFS.writeFileSync(log, "{\"type\":\"ok\"}\n");
    expect(rotateLegacyUtf16Log(log)).toBe(false);
    expect(NodeFS.readFileSync(log, "utf8")).toBe("{\"type\":\"ok\"}\n");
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
      JSON.stringify({ pid: process.pid, acquiredAt: "2026-01-01T00:00:00.000Z" }),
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
    "build_cancelled",
    "build_finished",
    "build_started",
    "build_finished",
  ]);
  // Cancelled build is marked superseded so it is never treated as a failure.
  expect(events[3]).toMatchObject({ type: "build_finished", sha: SHA_2, superseded: true });
  expect(events[5]).toMatchObject({
    type: "build_finished",
    sha: SHA_3,
    exitCode: 0,
    superseded: false,
  });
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

it.live("copies installed modules into a detached build worktree", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = yield* fs.makeTempDirectoryScoped();
    const worktreeDir = yield* fs.makeTempDirectoryScoped();
    const source = path.join(repoRoot, "scripts", "node_modules");
    yield* fs.makeDirectory(source, { recursive: true });
    yield* fs.writeFileString(path.join(source, "marker.txt"), "ok");

    const packageDir = path.join(repoRoot, "packages", "contracts");
    yield* fs.makeDirectory(packageDir, { recursive: true });
    yield* fs.writeFileString(path.join(packageDir, "marker.txt"), "pkg");
    const mobileScope = path.join(repoRoot, "apps", "mobile", "node_modules", "@t3tools");
    yield* fs.makeDirectory(mobileScope, { recursive: true });
    NodeFS.symlinkSync(packageDir, path.join(mobileScope, "contracts"), "junction");

    const storeDir = path.join(
      repoRoot,
      "node_modules",
      ".pnpm",
      "effect",
      "node_modules",
      "effect",
    );
    yield* fs.makeDirectory(storeDir, { recursive: true });
    NodeFS.symlinkSync(
      storeDir,
      path.join(repoRoot, "apps", "mobile", "node_modules", "effect"),
      "junction",
    );

    yield* linkInstalledModules(repoRoot, worktreeDir);
    const linked = yield* fs.readFileString(
      path.join(worktreeDir, "scripts", "node_modules", "marker.txt"),
    );
    expect(linked).toBe("ok");
    expect(
      NodeFS.lstatSync(path.join(worktreeDir, "apps", "mobile", "node_modules")).isSymbolicLink(),
    ).toBe(false);

    const copiedPackage = path.join(
      worktreeDir,
      "apps",
      "mobile",
      "node_modules",
      "@t3tools",
      "contracts",
    );
    expect(NodeFS.readlinkSync(copiedPackage).toLowerCase()).toBe(
      path.join(worktreeDir, "packages", "contracts").toLowerCase(),
    );
    expect(
      NodeFS.readlinkSync(
        path.join(worktreeDir, "apps", "mobile", "node_modules", "effect"),
      ).toLowerCase(),
    ).toBe(storeDir.toLowerCase());
    expect(NodeFS.readlinkSync(path.join(mobileScope, "contracts")).toLowerCase()).toBe(
      packageDir.toLowerCase(),
    );

    yield* linkInstalledModules(repoRoot, worktreeDir);
    const again = yield* fs.readFileString(
      path.join(worktreeDir, "scripts", "node_modules", "marker.txt"),
    );
    expect(again).toBe("ok");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
