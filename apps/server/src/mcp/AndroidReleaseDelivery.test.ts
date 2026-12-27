// oxlint-disable effecttsgo/node-builtin-import -- The pin parity test reads the Kotlin sources from the checkout.
import { releaseAlertCommandId } from "./releaseAlertCommandId.ts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as NodeOS from "node:os";
import {
  extractBuildTaskFromLog,
  readAndroidReleaseBuildStatus,
  sanitizeBuildText,
} from "./androidReleaseBuildStatus.ts";
import {
  fileStamp,
  checkPublication,
  newestOta,
  selectWinner,
  invalidReleaseAlertText,
  delayedReleaseAlertText,
  heldReleaseAlertText,
} from "./AndroidReleaseDelivery.ts";
import {
  classifySignerFailure,
  signerFailure,
  type InboxItem,
  releases,
} from "./androidReleaseArtifact.ts";

const row = (
  variant: InboxItem["variant"],
  id: string,
  kind: InboxItem["kind"] = "apk",
): InboxItem => ({
  sourceSha: "a".repeat(40),
  artifactPath: id,
  artifactSha256: id,
  variant,
  package: releases[variant].package,
  kind,
  runtimeVersion: "r1",
  updateCertificate: "d".repeat(64),
});
it("orders the five APKs from the cutover inbox by manifest version per package", () => {
  const rows = [
    row("plus", "p62"),
    row("lite", "l35"),
    row("plus", "p63"),
    row("lite", "l36"),
    row("plus", "p64"),
  ];
  const versions = new Map([
    ["p62", 62],
    ["p63", 63],
    ["p64", 64],
    ["l35", 35],
    ["l36", 36],
  ]);
  expect(
    selectWinner(
      rows.filter((r) => r.variant === "plus"),
      versions,
    ),
  ).toBe(rows[4]);
  expect(
    selectWinner(
      rows.filter((r) => r.variant === "lite"),
      versions,
    ),
  ).toBe(rows[3]);
});
it("ignores OTA rows even if their digest and version are known", () => {
  const ota = row("lite", "old", "ota");
  expect(selectWinner([ota], new Map([["old", 99]]))).toBeUndefined();
});
it("lets an OTA win only when it follows every APK in the queue", () => {
  const apk = row("plus", "apk1");
  const ota = row("plus", "ota1", "ota");
  expect(newestOta([apk, ota])).toBe(ota);
  expect(newestOta([ota, apk])).toBeUndefined();
  expect(newestOta([ota])).toBe(ota);
  expect(newestOta([apk])).toBeUndefined();
});
it("uses the same release pins as the two Android package checks", () => {
  const native = NodePath.resolve(import.meta.dirname, "../../../mobile/native");
  for (const [variant, file, key] of [
    ["plus", "update-archive/UpdatePeer.kt", "PLUS_SIGNER"],
    [
      "lite",
      "t3plus-android-control/src/main/kotlin/com/t3tools/t3code/plus/control/LitePairGate.kt",
      "CERT_SHA256",
    ],
  ] as const) {
    const pin = NodeFS.readFileSync(NodePath.join(native, file), "utf8").match(
      new RegExp("const val " + key + ' = "([0-9a-f]{64})"'),
    )?.[1];
    expect(releases[variant].pin).toBe(pin);
  }
});

it("classifies verifier evidence independently of JVM or spawn failures", () => {
  const failure = (stderr: string, code: number | string = 1) =>
    Object.assign(new Error(stderr), { code, stderr });
  expect(classifySignerFailure(failure("DOES NOT VERIFY\nERROR: No signatures")).message).toBe(
    "APK verification failed",
  );
  for (const error of [
    failure("Error: Invalid or corrupt jarfile"),
    failure("OutOfMemoryError"),
    failure("java not found", "ENOENT"),
    failure("UnsupportedClassVersionError"),
  ])
    expect(classifySignerFailure(error).message).toBe(error.message);
});

it("requires positive signer evidence for a terminal rejection", () => {
  expect(signerFailure("Wrong jar main. Exiting normally.", "abc")?.invalid).not.toBe(true);
  expect(
    signerFailure("Signer #1 certificate SHA-256 digest: " + "d".repeat(64), "a".repeat(64))
      ?.invalid,
  ).toBe(true);
  expect(
    signerFailure("Signer #1 certificate SHA-256 digest: " + "a".repeat(64), "a".repeat(64)),
  ).toBeUndefined();
});
it.effect("rejects a changed inbox or receipt file before publishing verified bytes", () =>
  Effect.gen(function* () {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "release-check-"));
    try {
      const inbox = NodePath.join(dir, "inbox.json"),
        floor = NodePath.join(dir, "installed.json");
      NodeFS.writeFileSync(inbox, "{}");
      const stamp = yield* fileStamp(inbox);
      yield* checkPublication(inbox, stamp, floor, "");
      NodeFS.writeFileSync(floor, "{}");
      expect((yield* checkPublication(inbox, stamp, floor, "").pipe(Effect.result))._tag).toBe(
        "Failure",
      );
      const floorStamp = yield* fileStamp(floor);
      NodeFS.writeFileSync(inbox, "changed");
      expect(
        (yield* checkPublication(inbox, stamp, floor, floorStamp).pipe(Effect.result))._tag,
      ).toBe("Failure");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }),
);

it("binds retry IDs to the episode, target and text across send routes", () => {
  const episode =
    "server:android-release-alert:build:" +
    "1".repeat(40) +
    ":build:111111111111-123-terminal-deadbeef.json";
  const key = releaseAlertCommandId(episode, "intake", "failure");
  expect(key).toBeDefined();
  expect(releaseAlertCommandId(episode, "intake", "failure")).toBe(key);
  expect(releaseAlertCommandId(episode, "another", "failure")).not.toBe(key);
  expect(releaseAlertCommandId(episode, "intake", "different")).not.toBe(key);
  expect(releaseAlertCommandId("unrelated", "intake", "failure")).toBeUndefined();
});

it("explains why a Lite APK with a mismatched signer was skipped", () => {
  const item = row("lite", "lite-vc35.apk");
  const body = invalidReleaseAlertText(
    item,
    35,
    "AndroidReleaseDeliveryError: APK signer mismatch",
    true,
  );
  expect(body).toContain("Package: local.t3.lite");
  expect(body).toContain("versionCode: 35 (reported by release record)");
  expect(body).toContain("Artifact: lite-vc35.apk");
  expect(body).toContain("Source: aaaaaaaaaa");
  expect(body).toContain("does not match the T3 Lite release key");
  expect(body).toContain("This APK was skipped");
  expect(body).toContain("If this was a test build, no action is needed");
});

it("explains a staged APK is waiting for installation", () => {
  const body = delayedReleaseAlertText(
    row("lite", "lite42.apk"),
    42,
    "staged_notified",
    4,
    releases.lite.package,
  );
  expect(body).toContain("T3 Lite vc42 is on the Fold waiting for your install tap.");
  expect(body).toContain("Open the install notification on the phone.");
  expect(body).not.toContain("tooling");
});

it("explains which other job is present when an offer is held", () => {
  const item = row("plus", "plus.apk");
  expect(heldReleaseAlertText(item, 69, "offer revoked externally", "manual-job-1")).toContain(
    "job manual-job-1",
  );
  expect(heldReleaseAlertText(item, 69, "Mailbox digest changed", "manual-job-1")).toContain(
    "job manual-job-1",
  );
  expect(heldReleaseAlertText(item, 69, "offer revoked externally")).toContain(
    "no other active mailbox job was found",
  );
});

it("sanitizes log lines and picks the active Gradle task over UP-TO-DATE tasks", () => {
  expect(
    sanitizeBuildText(
      "\u001b[32mBuilding\u001b[0m C:\\Users\\elias\\t3code\\apps\\mobile\\build.gradle",
    ),
  ).toBe("Building build.gradle");
  expect(sanitizeBuildText("old progress\rProgress: resolved 120, reused 120")).toBe(
    "Progress: resolved 120, reused 120",
  );
  expect(
    extractBuildTaskFromLog([
      "> Task :app:preBuild UP-TO-DATE",
      "> Task :app:compileReleaseKotlin",
      "> Task :app:mergeReleaseResources UP-TO-DATE",
    ]),
  ).toBe(":app:compileReleaseKotlin");
});

it.effect(
  "reads live build status, falls back to watcher state, and transitions through delivering and failed",
  () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "release-build-status-"));
      try {
        const now = 1_750_000_000_000;
        const clock = yield* TestClock.make();
        yield* clock.setTime(now);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
        yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;

        const sha = "a".repeat(40);
        const shortSha = sha.slice(0, 10);
        const logsDir = NodePath.join(dir, "logs");
        NodeFS.mkdirSync(logsDir, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(logsDir, `${shortSha}-build-apk-plus.log`),
          [
            "Running expo prebuild (--clean=False)...",
            "> Task :t3plus-android-control:compileReleaseKotlin",
            "> Task :app:compileReleaseKotlin",
            "Compiling C:\\Users\\secret\\t3code\\apps\\mobile\\Main.kt",
          ].join("\n"),
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "watcher-heartbeat.json"),
          JSON.stringify({ at: now - 10_000, pid: 101, sha }),
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "build-progress.json"),
          JSON.stringify({
            version: 1,
            state: "running",
            sourceSha: sha,
            commitSubject: "feat(mobile): live build monitor",
            pid: 202,
            attemptId: "att-1",
            attempt: 1,
            stage: "building",
            stageStartedAt: now - 60_000,
            startedAt: now - 120_000,
            updatedAt: now - 5_000,
            activeVariant: "plus",
            activeLogFile: `${shortSha}-build-apk-plus.log`,
            heavyQueue: {
              state: "waiting",
              label: "release plus",
              since: now - 30_000,
              waitingForMemory: false,
              aheadCount: 1,
              running: [{ kind: "check", label: "check:changed", minutes: 3 }],
            },
            jobs: [
              {
                variant: "plus",
                action: "apk",
                status: "waiting-turn",
                versionCode: 74,
                reason: "UpdatesActivity.kt changed",
              },
            ],
          }),
        );

        let alivePids = new Set([101, 202]);
        const readStatus = () =>
          readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: (pid) => alivePids.has(pid),
            systemUptimeMs: 3_600_000,
          }).pipe(Effect.provideService(Clock.Clock, clock));

        const running = yield* readStatus();
        expect(running.configured).toBe(true);
        expect(running.watcherRunning).toBe(true);
        expect(running.build?.state).toBe("building");
        expect(running.build?.currentTask).toBe(":app:compileReleaseKotlin");
        expect(running.build?.heavyQueue?.aheadCount).toBe(1);
        expect(running.build?.logTail.at(-1)).toBe("Compiling Main.kt");

        // Dead build PID is NOT treated as running, even if build-progress.json still says running.
        alivePids = new Set([101]);
        expect((yield* readStatus()).build).toBeNull();

        // Older runner fallback via watcher-state.json when build-progress.json is absent.
        NodeFS.unlinkSync(NodePath.join(dir, "build-progress.json"));
        NodeFS.writeFileSync(
          NodePath.join(dir, "watcher-state.json"),
          JSON.stringify({
            version: 1,
            activeBuildPid: 303,
            activeBuildSha: sha,
            activeBuildStartedAt: now - 90_000,
            updatedAt: "2025-06-15T12:00:00.000Z",
          }),
        );
        alivePids = new Set([101, 303]);
        const fallback = yield* readStatus();
        expect(fallback.build?.state).toBe("building");
        expect(fallback.build?.activeVariant).toBe("plus");
        expect(fallback.build?.currentTask).toBe(":app:compileReleaseKotlin");

        // Once the build finishes and enters android_release_intent as offered, state becomes delivering.
        alivePids = new Set([101]);
        yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES('job-1','queued')`;
        yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,winner) VALUES('d1','plus',74,'job-1','offered',${now - 5_000},${JSON.stringify({ sourceSha: sha, variant: "plus", kind: "apk" })},1)`;
        const delivering = yield* readStatus();
        expect(delivering.build?.state).toBe("delivering");
        expect(delivering.build?.jobs[0]).toMatchObject({
          variant: "plus",
          versionCode: 74,
          deliveryState: "offered",
        });

        // Once installed, build becomes null (clean idle).
        yield* sql`UPDATE android_release_intent SET state='installed' WHERE digest='d1'`;
        expect((yield* readStatus()).build).toBeNull();

        // Recent unresolved failure is surfaced.
        NodeFS.writeFileSync(
          NodePath.join(dir, "build-progress.json"),
          JSON.stringify({
            version: 1,
            state: "failed",
            sourceSha: "b".repeat(40),
            pid: 404,
            stage: "build-apk:plus",
            startedAt: now - 30_000,
            updatedAt: now - 10_000,
            error: {
              stage: "build-apk:plus",
              message: "Gradle failed in C:\\Users\\me\\app\\build.gradle",
            },
          }),
        );
        const failed = yield* readStatus();
        expect(failed.build?.state).toBe("failed");
        expect(failed.build?.error?.stage).toBe("build-apk:plus");
        expect(failed.build?.error?.message).toBe("Gradle failed in build.gradle");
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("preserves Windows CRLF log tails and multi-line CRLF error messages", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
    yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;

    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-build-status-crlf-"));
    try {
      NodeFS.mkdirSync(NodePath.join(dir, "logs"), { recursive: true });
      const now = yield* Clock.currentTimeMillis;

      expect(sanitizeBuildText("> Task :app:compileReleaseKotlin\r")).toBe(
        "> Task :app:compileReleaseKotlin",
      );
      expect(sanitizeBuildText("Downloading 10%\rDownloading 85%\r\n")).toBe("Downloading 85%");
      expect(
        sanitizeBuildText("Gradle failed\r\nExecution failed in C:\\work\\app.gradle\r\n"),
      ).toBe("Gradle failed Execution failed in app.gradle");

      const sha1 = "1".repeat(40);
      const logFile = `${sha1.slice(0, 10)}-build-apk-plus.log`;
      NodeFS.writeFileSync(
        NodePath.join(dir, "logs", logFile),
        [
          "> Task :app:bundleReleaseJsAndAssets\r\n",
          "Downloading 20%\rDownloading 100%\r\n",
          "\u001b[32m> Task :app:compileReleaseKotlin\u001b[0m\r\n",
        ].join(""),
      );
      NodeFS.writeFileSync(
        NodePath.join(dir, "build-progress.json"),
        JSON.stringify({
          version: 1,
          state: "running",
          sourceSha: sha1,
          pid: 5001,
          stage: "building",
          startedAt: now - 30_000,
          updatedAt: now - 1_000,
          activeVariant: "plus",
          activeLogFile: logFile,
          jobs: [{ variant: "plus", action: "apk", status: "building" }],
        }),
      );
      const crlfStatus = yield* readAndroidReleaseBuildStatus({
        releaseDir: dir,
        sql,
        isPidAlive: (pid) => pid === 5001,
        systemUptimeMs: 3_600_000,
      });
      expect(crlfStatus.build?.currentTask).toBe(":app:compileReleaseKotlin");
      expect(crlfStatus.build?.logTail).toEqual([
        "> Task :app:bundleReleaseJsAndAssets",
        "Downloading 100%",
        "> Task :app:compileReleaseKotlin",
      ]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("does not let an in-flight Plus delivery hide a Lite build or delivery failure", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
    yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;

    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-build-status-fail-"));
    try {
      const now = yield* Clock.currentTimeMillis;

      // Same-commit partial failure: Plus is delivering while Lite failed to build.
      const sha2 = "2".repeat(40);
      NodeFS.writeFileSync(
        NodePath.join(dir, "build-progress.json"),
        JSON.stringify({
          version: 1,
          state: "failed",
          sourceSha: sha2,
          commitSubject: "feat: paired release",
          pid: 5002,
          stage: "build-apk:lite",
          startedAt: now - 120_000,
          updatedAt: now - 5_000,
          jobs: [
            { variant: "plus", action: "apk", status: "published", versionCode: 81 },
            {
              variant: "lite",
              action: "apk",
              status: "failed",
              versionCode: 41,
              reason: "Lite signing failed",
            },
          ],
          error: {
            stage: "build-apk:lite",
            message: "Lite signing failed",
          },
        }),
      );
      yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES ('job-plus-2','queued')`;
      yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
        'd-plus-2','plus',81,'job-plus-2','offered',${now - 10_000},
        ${JSON.stringify({ sourceSha: sha2, variant: "plus", kind: "apk" })},NULL,1
      )`;

      const partialFailure = yield* readAndroidReleaseBuildStatus({
        releaseDir: dir,
        sql,
        isPidAlive: () => false,
        systemUptimeMs: 3_600_000,
      });
      expect(partialFailure.build?.state).toBe("failed");
      expect(partialFailure.build?.sourceSha).toBe(sha2);
      expect(partialFailure.build?.error?.stage).toBe("build-apk:lite");
      expect(partialFailure.build?.jobs).toEqual([
        expect.objectContaining({
          variant: "plus",
          status: "published",
          deliveryState: "offered",
        }),
        expect.objectContaining({
          variant: "lite",
          status: "failed",
          reason: "Lite signing failed",
        }),
      ]);

      // Older Plus delivery (sha2) must not hide a newer commit failure (sha3).
      const sha3 = "3".repeat(40);
      NodeFS.writeFileSync(
        NodePath.join(dir, "build-progress.json"),
        JSON.stringify({
          version: 1,
          state: "failed",
          sourceSha: sha3,
          pid: 5003,
          stage: "planner",
          startedAt: now - 4_000,
          updatedAt: now - 2_000,
          error: { stage: "planner", message: "Planner failed on sha3" },
        }),
      );
      const newerFailure = yield* readAndroidReleaseBuildStatus({
        releaseDir: dir,
        sql,
        isPidAlive: () => false,
        systemUptimeMs: 3_600_000,
      });
      expect(newerFailure.build?.state).toBe("failed");
      expect(newerFailure.build?.sourceSha).toBe(sha3);
      expect(newerFailure.build?.error?.message).toBe("Planner failed on sha3");

      // Same-commit delivery failure on Lite must not be hidden by in-flight Plus delivery.
      const sha5 = "5".repeat(40);
      yield* sql`DELETE FROM android_release_intent`;
      yield* sql`DELETE FROM android_update_mailbox_jobs`;
      NodeFS.writeFileSync(
        NodePath.join(dir, "build-progress.json"),
        JSON.stringify({
          version: 1,
          state: "completed",
          sourceSha: sha5,
          pid: 5005,
          stage: "done",
          startedAt: now - 60_000,
          updatedAt: now - 10_000,
          jobs: [
            { variant: "plus", action: "apk", status: "published", versionCode: 85 },
            { variant: "lite", action: "ota", status: "published" },
          ],
        }),
      );
      yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES ('job-plus-5','queued'),('job-lite-5','failed')`;
      yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
        'd-plus-5','plus',85,'job-plus-5','offered',${now - 5_000},
        ${JSON.stringify({ sourceSha: sha5, variant: "plus", kind: "apk" })},NULL,1
      ),(
        'd-lite-5','lite-ota',NULL,'job-lite-5','failed',${now - 4_000},
        ${JSON.stringify({ sourceSha: sha5, variant: "lite", kind: "ota" })},'Phone rejected OTA archive',0
      )`;
      const deliveryFailure = yield* readAndroidReleaseBuildStatus({
        releaseDir: dir,
        sql,
        isPidAlive: () => false,
        systemUptimeMs: 3_600_000,
      });
      expect(deliveryFailure.build?.state).toBe("failed");
      expect(deliveryFailure.build?.sourceSha).toBe(sha5);
      expect(deliveryFailure.build?.error?.message).toBe("Phone rejected OTA archive");
      expect(deliveryFailure.build?.jobs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ variant: "plus", deliveryState: "offered" }),
          expect.objectContaining({
            variant: "lite",
            deliveryState: "failed",
            reason: "Phone rejected OTA archive",
          }),
        ]),
      );
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "keeps in-flight deliveries scoped to one commit SHA instead of mixing older commits",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;

      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-build-status-sha-"));
      try {
        const now = yield* Clock.currentTimeMillis;
        const sha4 = "4".repeat(40);
        const sha5 = "5".repeat(40);
        NodeFS.writeFileSync(
          NodePath.join(dir, "build-progress.json"),
          JSON.stringify({
            version: 1,
            state: "completed",
            sourceSha: sha5,
            commitSubject: "feat: plus only",
            pid: 5005,
            stage: "done",
            startedAt: now - 60_000,
            updatedAt: now - 10_000,
            jobs: [
              { variant: "plus", action: "apk", status: "published", versionCode: 85 },
              { variant: "lite", action: "skip", status: "skipped", reason: "No Lite changes" },
            ],
          }),
        );
        yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES ('job-plus-5','queued'),('job-lite-4','queued')`;
        yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
        'd-plus-5','plus',85,'job-plus-5','offered',${now - 5_000},
        ${JSON.stringify({ sourceSha: sha5, variant: "plus", kind: "apk" })},NULL,1
      ),(
        'd-lite-4','lite',40,'job-lite-4','offered',${now - 60_000},
        ${JSON.stringify({ sourceSha: sha4, variant: "lite", kind: "apk" })},NULL,1
      )`;

        const scopedDelivery = yield* readAndroidReleaseBuildStatus({
          releaseDir: dir,
          sql,
          isPidAlive: () => false,
          systemUptimeMs: 3_600_000,
        });
        expect(scopedDelivery.build?.state).toBe("delivering");
        expect(scopedDelivery.build?.sourceSha).toBe(sha5);
        expect(scopedDelivery.build?.jobs).toEqual([
          expect.objectContaining({
            variant: "plus",
            action: "apk",
            versionCode: 85,
            deliveryState: "offered",
          }),
          expect.objectContaining({
            variant: "lite",
            action: "skip",
            status: "skipped",
            deliveryState: null,
          }),
        ]);
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "does not let a stale watcher failure hide a newer completed build awaiting delivery (different or same SHA)",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;

      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-build-status-watcher-"));
      try {
        NodeFS.mkdirSync(NodePath.join(dir, "failures"), { recursive: true });
        const now = yield* Clock.currentTimeMillis;

        // 1. Stale watcher failure on shaOld must not mask a newer completed progress on shaNew awaiting drain.
        const shaPrev = "0".repeat(40);
        const shaOld = "a".repeat(40);
        const shaNew = "b".repeat(40);
        NodeFS.writeFileSync(
          NodePath.join(dir, "watcher-state.json"),
          JSON.stringify({
            version: 1,
            lastCompletedSha: shaPrev,
            lastAttemptedSha: shaOld,
            lastExitCode: 1,
            updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 600_000)),
          }),
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "failures", `${shaOld.slice(0, 12)}-failed.json`),
          JSON.stringify({
            sourceSha: shaOld,
            stage: "build-apk:plus",
            message: "Older watcher build failed",
          }),
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "build-progress.json"),
          JSON.stringify({
            version: 1,
            state: "completed",
            sourceSha: shaNew,
            commitSubject: "feat: newer successful build",
            pid: 6001,
            stage: "done",
            startedAt: now - 60_000,
            updatedAt: now - 5_000,
            jobs: [{ variant: "plus", action: "apk", status: "published", versionCode: 90 }],
          }),
        );

        const newerCompleted = yield* readAndroidReleaseBuildStatus({
          releaseDir: dir,
          sql,
          isPidAlive: () => false,
          systemUptimeMs: 3_600_000,
        });
        expect(newerCompleted.build?.state).toBe("delivering");
        expect(newerCompleted.build?.sourceSha).toBe(shaNew);
        expect(newerCompleted.build?.jobs).toEqual([
          expect.objectContaining({
            variant: "plus",
            status: "published",
            deliveryState: "verifying",
          }),
        ]);

        // 2. Same SHA failed earlier in watcher-state, then succeeded on retry in build-progress.json.
        NodeFS.writeFileSync(
          NodePath.join(dir, "build-progress.json"),
          JSON.stringify({
            version: 1,
            state: "completed",
            sourceSha: shaOld,
            commitSubject: "fix: retried same SHA",
            pid: 6002,
            stage: "done",
            startedAt: now - 45_000,
            updatedAt: now - 4_000,
            jobs: [{ variant: "plus", action: "apk", status: "published", versionCode: 91 }],
          }),
        );
        const retriedSameSha = yield* readAndroidReleaseBuildStatus({
          releaseDir: dir,
          sql,
          isPidAlive: () => false,
          systemUptimeMs: 3_600_000,
        });
        expect(retriedSameSha.build?.state).toBe("delivering");
        expect(retriedSameSha.build?.sourceSha).toBe(shaOld);

        // Once delivered/staged, the stale watcher failure must stay suppressed (idle).
        yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
          'd-plus-old-retry','plus',91,NULL,'staged',${now - 2_000},
          ${JSON.stringify({ sourceSha: shaOld, variant: "plus", kind: "apk" })},NULL,1
        )`;
        const afterStaged = yield* readAndroidReleaseBuildStatus({
          releaseDir: dir,
          sql,
          isPidAlive: () => false,
          systemUptimeMs: 3_600_000,
        });
        expect(afterStaged.build).toBeNull();

        // 3. Conversely, a NEWER watcher failure (from an older runner without build-progress.json)
        // must still surface over an older completed build-progress.json.
        const shaLaterFail = "c".repeat(40);
        NodeFS.writeFileSync(
          NodePath.join(dir, "watcher-state.json"),
          JSON.stringify({
            version: 1,
            lastCompletedSha: shaOld,
            lastAttemptedSha: shaLaterFail,
            lastExitCode: 1,
            updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 1_000)),
          }),
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "failures", `${shaLaterFail.slice(0, 12)}-failed.json`),
          JSON.stringify({
            sourceSha: shaLaterFail,
            stage: "build-apk:lite",
            message: "Lite failed on newer watcher run",
          }),
        );
        const newerWatcherFail = yield* readAndroidReleaseBuildStatus({
          releaseDir: dir,
          sql,
          isPidAlive: () => false,
          systemUptimeMs: 3_600_000,
        });
        expect(newerWatcherFail.build?.state).toBe("failed");
        expect(newerWatcherFail.build?.sourceSha).toBe(shaLaterFail);
        expect(newerWatcherFail.build?.error?.message).toBe("Lite failed on newer watcher run");
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "handles reoffered older artifacts, newer terminal failures, watcher restarts, versioned retries, cleanup window, and busy skips",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;
      yield* sql`CREATE TABLE android_release_reoffered(digest TEXT PRIMARY KEY,prior_job TEXT NOT NULL)`;

      const now = yield* Clock.currentTimeMillis;

      // 1. Reoffer of an older Lite artifact after Plus published & Lite failed must not hide the new failure.
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-reoffer-"));
        try {
          const shaOld = "1".repeat(40);
          const shaNew = "2".repeat(40);
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "failed",
              sourceSha: shaNew,
              pid: 7001,
              attemptId: "att-new",
              stage: "build-apk:lite",
              startedAt: now - 90_000,
              updatedAt: now - 20_000,
              jobs: [
                { variant: "plus", action: "apk", status: "published", versionCode: 90 },
                { variant: "lite", action: "apk", status: "failed", reason: "Lite build failed" },
              ],
              error: { stage: "build-apk:lite", message: "Lite build failed" },
            }),
          );
          yield* sql`DELETE FROM android_release_intent`;
          yield* sql`DELETE FROM android_update_mailbox_jobs`;
          yield* sql`DELETE FROM android_release_reoffered`;
          yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES ('j-plus-new','queued')`;
          yield* sql`INSERT INTO android_release_reoffered(digest,prior_job) VALUES ('d-lite-old','j-lite-prior')`;
          yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
            'd-plus-new','plus',90,'j-plus-new','offered',${now - 25_000},
            ${JSON.stringify({ sourceSha: shaNew, variant: "plus", kind: "apk" })},NULL,1
          ),(
            'd-lite-old','lite',40,NULL,'pending',${now - 5_000},
            ${JSON.stringify({ sourceSha: shaOld, variant: "lite", kind: "apk" })},NULL,1
          )`;

          const status = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(status.build?.state).toBe("failed");
          expect(status.build?.sourceSha).toBe(shaNew);
          expect(status.build?.error?.message).toBe("Lite build failed");
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }

      // 2. Newer terminal failure from attempt B supersedes stale failed build-progress from attempt A
      //    (both identical SHA and distinct SHA).
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-attempt-b-"));
        try {
          NodeFS.mkdirSync(NodePath.join(dir, "failures"), { recursive: true });
          const shaA = "3".repeat(40);
          const shaB = "4".repeat(40);
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "failed",
              sourceSha: shaA,
              pid: 7002,
              attemptId: "att-A",
              stage: "planner",
              startedAt: now - 120_000,
              updatedAt: now - 100_000,
              error: { stage: "planner", message: "Stale error A" },
            }),
          );
          // Same SHA, attempt B fails later without updating progress.
          NodeFS.writeFileSync(
            NodePath.join(dir, "failures", `${shaA.slice(0, 12)}-b1-terminal.json`),
            JSON.stringify({
              sourceSha: shaA,
              attemptId: "att-B1",
              stage: "build-apk:lite",
              message: "Newer same-SHA error B1",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 30_000)),
            }),
          );
          yield* sql`DELETE FROM android_release_intent`;
          yield* sql`DELETE FROM android_update_mailbox_jobs`;
          yield* sql`DELETE FROM android_release_reoffered`;

          const sameShaB = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(sameShaB.build?.state).toBe("failed");
          expect(sameShaB.build?.sourceSha).toBe(shaA);
          expect(sameShaB.build?.error?.message).toBe("Newer same-SHA error B1");

          // Distinct SHA, attempt B2 fails even later.
          NodeFS.writeFileSync(
            NodePath.join(dir, "watcher-state.json"),
            JSON.stringify({
              version: 1,
              lastAttemptedSha: shaB,
              lastExitCode: 1,
              updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 10_000)),
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "failures", `${shaB.slice(0, 12)}-b2-terminal.json`),
            JSON.stringify({
              sourceSha: shaB,
              attemptId: "att-B2",
              stage: "build-apk:plus",
              message: "Newer distinct-SHA error B2",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 10_000)),
            }),
          );
          const distinctShaB = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(distinctShaB.build?.state).toBe("failed");
          expect(distinctShaB.build?.sourceSha).toBe(shaB);
          expect(distinctShaB.build?.error?.message).toBe("Newer distinct-SHA error B2");
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }

      // 3. Watcher restart rewrites watcher-state.json.updatedAt while keeping old exit code;
      //    must NOT resurrect the previous failure after a newer successful retry.
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-restart-"));
        try {
          NodeFS.mkdirSync(NodePath.join(dir, "failures"), { recursive: true });
          const shaPrev = "0".repeat(40);
          const shaX = "5".repeat(40);
          NodeFS.writeFileSync(
            NodePath.join(dir, "failures", `${shaX.slice(0, 12)}-old-terminal.json`),
            JSON.stringify({
              sourceSha: shaX,
              attemptId: "att-fail",
              stage: "build-apk:plus",
              message: "Old failure before retry",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 300_000)),
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "completed",
              sourceSha: shaX,
              pid: 7003,
              attemptId: "att-ok",
              stage: "done",
              startedAt: now - 120_000,
              updatedAt: now - 60_000,
              jobs: [{ variant: "plus", action: "apk", status: "published", versionCode: 95 }],
            }),
          );
          // Watcher restarts AFTER the retry succeeded and rewrites updatedAt to now - 5s.
          NodeFS.writeFileSync(
            NodePath.join(dir, "watcher-state.json"),
            JSON.stringify({
              version: 1,
              lastCompletedSha: shaPrev,
              lastAttemptedSha: shaX,
              lastExitCode: 1,
              updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 5_000)),
            }),
          );
          const afterRestart = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(afterRestart.build?.state).toBe("delivering");
          expect(afterRestart.build?.sourceSha).toBe(shaX);
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }

      // 4. Same-SHA retry publishing Lite v92 must NOT inherit failed delivery of Lite v81.
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-v92-"));
        try {
          const shaSame = "6".repeat(40);
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "completed",
              sourceSha: shaSame,
              pid: 7004,
              attemptId: "att-v92",
              stage: "done",
              startedAt: now - 40_000,
              updatedAt: now - 5_000,
              jobs: [
                { variant: "plus", action: "apk", status: "published", versionCode: 90 },
                { variant: "lite", action: "apk", status: "published", versionCode: 92 },
              ],
            }),
          );
          yield* sql`DELETE FROM android_release_intent`;
          yield* sql`DELETE FROM android_update_mailbox_jobs`;
          yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES ('j-plus-90','queued'),('j-lite-81','failed')`;
          yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
            'd-plus-90','plus',90,'j-plus-90','offered',${now - 10_000},
            ${JSON.stringify({ sourceSha: shaSame, variant: "plus", kind: "apk" })},NULL,1
          ),(
            'd-lite-81','lite',81,'j-lite-81','failed',${now - 120_000},
            ${JSON.stringify({ sourceSha: shaSame, variant: "lite", kind: "apk" })},'Old v81 signer mismatch',1
          )`;

          const statusV92 = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(statusV92.build?.state).toBe("delivering");
          expect(statusV92.build?.error).toBeNull();
          expect(statusV92.build?.jobs).toEqual([
            expect.objectContaining({
              variant: "plus",
              versionCode: 90,
              deliveryState: "offered",
            }),
            expect.objectContaining({
              variant: "lite",
              versionCode: 92,
              deliveryState: "verifying",
            }),
          ]);
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }

      // 5. Between writeBuildOutcome(exitCode: 0) and cleanup finish, monitor must NOT flash old failure;
      //    and a lock-busy skip must NOT erase an unresolved failure (unlike a clean no-op).
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-cleanup-"));
        try {
          NodeFS.mkdirSync(NodePath.join(dir, "builds"), { recursive: true });
          NodeFS.mkdirSync(NodePath.join(dir, "failures"), { recursive: true });
          const shaOld = "7".repeat(40);
          const shaNew = "8".repeat(40);
          yield* sql`DELETE FROM android_release_intent`;
          yield* sql`DELETE FROM android_update_mailbox_jobs`;
          NodeFS.writeFileSync(
            NodePath.join(dir, "watcher-state.json"),
            JSON.stringify({
              version: 1,
              lastAttemptedSha: shaOld,
              lastExitCode: 1,
              updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 200_000)),
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "failures", `${shaOld.slice(0, 12)}-old-terminal.json`),
            JSON.stringify({
              sourceSha: shaOld,
              attemptId: "att-old",
              stage: "build-apk:plus",
              message: "Old failure on shaOld",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 200_000)),
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "running",
              sourceSha: shaNew,
              pid: 7005,
              attemptId: "att-cleanup",
              stage: "delivering",
              startedAt: now - 50_000,
              updatedAt: now - 2_000,
              jobs: [{ variant: "plus", action: "apk", status: "published", versionCode: 96 }],
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "builds", `${shaNew}-7005.json`),
            JSON.stringify({
              sha: shaNew,
              pid: 7005,
              attemptId: "att-cleanup",
              exitCode: 0,
              startedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 50_000)),
              finishedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 1_000)),
            }),
          );

          const duringCleanup = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: (pid) => pid === 7005,
            systemUptimeMs: 3_600_000,
          });
          expect(duringCleanup.build?.state).toBe("delivering");
          expect(duringCleanup.build?.sourceSha).toBe(shaNew);

          // Now verify lock-busy skip does NOT clear the unresolved failure on shaOld.
          NodeFS.rmSync(NodePath.join(dir, "builds", `${shaNew}-7005.json`));
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "skipped",
              sourceSha: shaNew,
              pid: 7006,
              attemptId: "att-busy",
              stage: "lock",
              startedAt: now - 5_000,
              updatedAt: now - 1_000,
              jobs: [],
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "builds", `${shaNew}-7006.json`),
            JSON.stringify({
              sha: shaNew,
              pid: 7006,
              attemptId: "att-busy",
              skipped: true,
              reason: "lock-busy",
              startedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 5_000)),
              finishedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 1_000)),
            }),
          );
          const afterBusySkip = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(afterBusySkip.build?.state).toBe("failed");
          expect(afterBusySkip.build?.sourceSha).toBe(shaOld);
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "surfaces a newer manual failure on lastCompletedSha while still rejecting older failures superseded by completion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE android_update_mailbox_jobs(job_id TEXT PRIMARY KEY,state TEXT NOT NULL)`;

      const now = yield* Clock.currentTimeMillis;

      // 1. Earlier completion on shaX (even >24h ago, with watcher restart afterward) must NOT hide
      //    a newer manual retry failure on the same shaX (neither as idle nor as delivering).
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-manual-same-sha-"));
        try {
          NodeFS.mkdirSync(NodePath.join(dir, "builds"), { recursive: true });
          NodeFS.mkdirSync(NodePath.join(dir, "failures"), { recursive: true });
          const shaX = "9".repeat(40);
          // Previous successful build completed 30h ago.
          NodeFS.writeFileSync(
            NodePath.join(dir, "builds", `${shaX}-8001.json`),
            JSON.stringify({
              sha: shaX,
              pid: 8001,
              attemptId: "att-old-ok",
              exitCode: 0,
              startedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 31 * 3_600_000)),
              finishedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 30 * 3_600_000)),
            }),
          );
          // Watcher restarted recently while still holding lastCompletedSha = shaX.
          NodeFS.writeFileSync(
            NodePath.join(dir, "watcher-state.json"),
            JSON.stringify({
              version: 1,
              lastCompletedSha: shaX,
              lastAttemptedSha: shaX,
              lastExitCode: 0,
              updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 2_000)),
            }),
          );
          // New manual retry of shaX fails 30s ago.
          NodeFS.writeFileSync(
            NodePath.join(dir, "build-progress.json"),
            JSON.stringify({
              version: 1,
              state: "failed",
              sourceSha: shaX,
              pid: 8002,
              attemptId: "att-manual-fail",
              stage: "build-apk:lite",
              startedAt: now - 90_000,
              updatedAt: now - 30_000,
              jobs: [
                { variant: "plus", action: "apk", status: "published", versionCode: 99 },
                { variant: "lite", action: "apk", status: "failed", reason: "Manual retry failed" },
              ],
              error: { stage: "build-apk:lite", message: "Manual retry failed" },
            }),
          );
          yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,state) VALUES ('j-plus-99','queued')`;
          yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,reason,winner) VALUES (
            'd-plus-99','plus',99,'j-plus-99','offered',${now - 35_000},
            ${JSON.stringify({ sourceSha: shaX, variant: "plus", kind: "apk" })},NULL,1
          )`;

          const manualFail = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(manualFail.build?.state).toBe("failed");
          expect(manualFail.build?.sourceSha).toBe(shaX);
          expect(manualFail.build?.error?.message).toBe("Manual retry failed");

          // Same case without builds/<sha>-*.json (using watcher-state completion timestamp < failureAt).
          NodeFS.rmSync(NodePath.join(dir, "builds", `${shaX}-8001.json`));
          NodeFS.writeFileSync(
            NodePath.join(dir, "watcher-state.json"),
            JSON.stringify({
              version: 1,
              lastCompletedSha: shaX,
              lastAttemptedSha: shaX,
              lastExitCode: 0,
              updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 300_000)),
            }),
          );
          const manualFailNoOutcome = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(manualFailNoOutcome.build?.state).toBe("failed");
          expect(manualFailNoOutcome.build?.sourceSha).toBe(shaX);
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }

      // 2. Regression check: an OLD failure on shaX BEFORE shaX later completed cleanly
      //    must still be rejected (both via watcher-state and via builds/ outcome).
      {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gap-old-fail-cleared-"));
        try {
          NodeFS.mkdirSync(NodePath.join(dir, "failures"), { recursive: true });
          const shaX = "e".repeat(40);
          yield* sql`DELETE FROM android_release_intent`;
          yield* sql`DELETE FROM android_update_mailbox_jobs`;
          NodeFS.writeFileSync(
            NodePath.join(dir, "failures", `${shaX.slice(0, 12)}-old-terminal.json`),
            JSON.stringify({
              sourceSha: shaX,
              attemptId: "att-old-fail",
              stage: "build-apk:plus",
              message: "Old failure before clean completion",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 300_000)),
            }),
          );
          NodeFS.writeFileSync(
            NodePath.join(dir, "watcher-state.json"),
            JSON.stringify({
              version: 1,
              lastCompletedSha: shaX,
              lastAttemptedSha: shaX,
              lastExitCode: 0,
              updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 60_000)),
            }),
          );
          const supersededByWatcher = yield* readAndroidReleaseBuildStatus({
            releaseDir: dir,
            sql,
            isPidAlive: () => false,
            systemUptimeMs: 3_600_000,
          });
          expect(supersededByWatcher.build).toBeNull();
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
