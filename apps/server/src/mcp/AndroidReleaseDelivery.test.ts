// oxlint-disable effecttsgo/node-builtin-import -- The pin parity test reads the Kotlin sources from the checkout.
import { releaseAlertCommandId } from "./releaseAlertCommandId.ts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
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
