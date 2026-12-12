// @effect-diagnostics nodeBuiltinImport:off -- The pin parity test reads the Kotlin sources from the checkout.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { selectWinner } from "./AndroidReleaseDelivery.ts";
import { classifySignerFailure, type InboxItem, releases } from "./androidReleaseArtifact.ts";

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
      undefined,
      new Map(),
    ),
  ).toBe(rows[4]);
  expect(
    selectWinner(
      rows.filter((r) => r.variant === "lite"),
      versions,
      undefined,
      new Map(),
    ),
  ).toBe(rows[3]);
});
it("keeps a pending APK ahead of OTAs and only admits later matching-runtime imports", () => {
  const apk = row("plus", "apk"),
    earlier = row("plus", "old", "ota"),
    later = row("plus", "new", "ota");
  const other = { ...later, artifactSha256: "other", runtimeVersion: "r2" };
  const versions = new Map([["apk", 64]]);
  const confirmed = new Map([["apk", { state: "installed" }]]);
  expect(selectWinner([earlier, apk, later, other], versions, undefined, new Map())).toBe(apk);
  expect(selectWinner([earlier, apk, other], versions, undefined, confirmed)).toBe(apk);
  expect(selectWinner([earlier, apk, later, other], versions, undefined, confirmed)).toBe(later);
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

it("keeps a restored older OTA behind a later producer record despite its inbox position", () => {
  const imported = row("lite", "new", "ota"),
    restored = row("lite", "old", "ota");
  expect(
    selectWinner(
      [imported, restored],
      new Map(),
      { installed: true, runtime: "r1", versionCode: 42 },
      new Map(),
      new Map([
        ["new", 200],
        ["old", 100],
      ]),
    ),
  ).toBe(imported);
});
