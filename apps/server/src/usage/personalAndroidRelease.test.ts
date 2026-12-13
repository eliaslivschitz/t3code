// oxlint-disable effecttsgo/node-builtin-import -- fork code outside an Effect service boundary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { readPersonalAndroidRelease } from "./personalAndroidRelease.ts";

const REPO = NodePath.join(NodeOS.tmpdir(), "t3-android-repo");
const SHA_PLUS = "1111111111111111111111111111111111111111";
const SHA_TRIED = "2222222222222222222222222222222222222222";
const CERT = "ab".repeat(32);

const fixture = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  id: "personal-android-release",
  title: "Personal Android",
  home: NodePath.join(REPO, "apps", "mobile", "android"),
  updatedAt: "2026-12-10T12:00:00.000Z",
  status: "failed",
  pid: 4242,
  startup: { command: "node", args: ["watch.ts"] },
  paths: { keystore: "C:\\Users\\someone\\.t3\\personal-android\\signing\\plus.jks" },
  alias: "plus-upload",
  repoRoot: REPO,
  watcher: { running: true, repoRoot: REPO },
  release: {
    lastCompletedSha: SHA_PLUS,
    lastAttemptedSha: SHA_TRIED,
    plus: { lastVersionCode: 50, installedVersionCode: 49, installed: true },
    lite: { lastVersionCode: 32, installedVersionCode: null, installed: false },
  },
  failure: { stage: "gradle", message: "assembleRelease failed" },
  signing: {
    plus: { present: true, storeFile: "C:\\secret\\signing\\plus.jks" },
    lite: { present: true, storeFile: "lite-upload.p12", certSha256: CERT },
  },
  ...overrides,
});

const tempBase = (manifest: string | null) => {
  const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-android-release-"));
  if (manifest !== null) {
    NodeFS.mkdirSync(NodePath.join(baseDir, "personal-android"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(baseDir, "personal-android", "manifest.json"), manifest);
  }
  return baseDir;
};

const read = (baseDir: string, workspaceRoot = REPO) =>
  readPersonalAndroidRelease({ baseDir, workspaceRoot }).pipe(Effect.provide(NodeServices.layer));

describe("readPersonalAndroidRelease", () => {
  it.effect("returns null when the manifest is absent", () =>
    Effect.gen(function* () {
      expect(yield* read(tempBase(null))).toBeNull();
    }),
  );

  it.effect("maps the real shape to the allow-listed object", () =>
    Effect.gen(function* () {
      const release = yield* read(tempBase(JSON.stringify(fixture())));
      expect(release).toStrictEqual({
        title: "Personal Android",
        home: NodePath.join(REPO, "apps", "mobile", "android"),
        updatedAt: "2026-12-10T12:00:00.000Z",
        status: "failed",
        watcherRunning: true,
        lastCompletedSha: SHA_PLUS,
        lastAttemptedSha: SHA_TRIED,
        plus: { lastVersionCode: 50, installedVersionCode: 49, installed: true },
        lite: { lastVersionCode: 32, installedVersionCode: null, installed: false },
        failure: { stage: "gradle", message: "assembleRelease failed" },
        signing: {
          plus: { present: true, storeFile: "plus.jks", certSha256: null },
          lite: { present: true, storeFile: "lite-upload.p12", certSha256: CERT },
        },
      });
      const serialized = JSON.stringify(release);
      for (const key of ["pid", "startup", "paths", "alias", "repoRoot"]) {
        expect(serialized).not.toContain(`"${key}"`);
      }
    }),
  );

  it.effect("returns null when the watcher belongs to another repo", () =>
    Effect.gen(function* () {
      const other = NodePath.join(NodeOS.tmpdir(), "t3-other-repo");
      expect(yield* read(tempBase(JSON.stringify(fixture())), other)).toBeNull();
    }),
  );

  it.effect("returns null for malformed JSON", () =>
    Effect.gen(function* () {
      expect(yield* read(tempBase("{ not json"))).toBeNull();
    }),
  );

  it.effect("returns null for an unsupported version", () =>
    Effect.gen(function* () {
      expect(yield* read(tempBase(JSON.stringify(fixture({ version: 2 }))))).toBeNull();
    }),
  );

  it.effect("returns null for an unknown status", () =>
    Effect.gen(function* () {
      expect(yield* read(tempBase(JSON.stringify(fixture({ status: "exploded" }))))).toBeNull();
    }),
  );

  it.effect("keeps only the file name of a signing store and drops a bad cert", () =>
    Effect.gen(function* () {
      const release = yield* read(
        tempBase(
          JSON.stringify(
            fixture({
              signing: {
                plus: { present: true, storeFile: "C:\\x\\signing\\a.jks", certSha256: "not-hex" },
              },
            }),
          ),
        ),
      );
      expect(release?.signing.plus).toStrictEqual({
        present: true,
        storeFile: "a.jks",
        certSha256: null,
      });
      expect(release?.signing.lite).toBeNull();
    }),
  );

  it.effect("keeps the first line of a long failure message within 200 characters", () =>
    Effect.gen(function* () {
      const message = `${"x".repeat(300)}\nsecond line`;
      const release = yield* read(
        tempBase(JSON.stringify(fixture({ failure: { stage: "gradle", message } }))),
      );
      const failure = release?.failure;
      expect(failure?.message.includes("\n")).toBe(false);
      expect(failure?.message.length ?? 0).toBeLessThanOrEqual(200);
      expect(failure?.message.endsWith("…")).toBe(true);
    }),
  );
});
