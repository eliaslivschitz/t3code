// oxlint-disable effecttsgo/node-builtin-import -- The pin parity test reads the Kotlin sources from the checkout.
import { releaseAlertCommandId } from "./releaseAlertCommandId.ts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeOS from "node:os";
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
