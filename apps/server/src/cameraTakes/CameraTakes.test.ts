// oxlint-disable effecttsgo/node-builtin-import -- fork code outside an Effect service boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, type CameraTakeCreateUploadUrlInput } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as CameraTakes from "./CameraTakes.ts";

const mediaRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-camera-takes-"));

const layerTest = CameraTakes.layer.pipe(
  Layer.provideMerge(AssetSigner.layer),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-takes-cfg-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  Layer.provide(
    Layer.succeed(HostProcess.Environment, { T3_CAMERA_MEDIA_DIR: mediaRoot } as NodeJS.ProcessEnv),
  ),
);

// Antivirus and the search indexer hold a file for a moment after it closes, so the next open is EBUSY.
const lockingFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    let locked = false;
    return FileSystem.FileSystem.of({
      ...fileSystem,
      writeFile: (path, data, options) =>
        Effect.suspend(() => {
          if (!path.endsWith(".part")) return fileSystem.writeFile(path, data, options);
          if (locked) {
            locked = false;
            return Effect.fail(
              PlatformError.systemError({
                _tag: "Busy",
                module: "FileSystem",
                method: "writeFile",
                syscall: "open",
                pathOrDescriptor: path,
              }),
            );
          }
          return fileSystem.writeFile(path, data, options).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                locked = true;
              }),
            ),
          );
        }),
    });
  }),
);

const lockingLayerTest = CameraTakes.layer.pipe(
  Layer.provide(lockingFileSystem),
  Layer.provideMerge(AssetSigner.layer),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-takes-cfg-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  Layer.provide(
    Layer.succeed(HostProcess.Environment, { T3_CAMERA_MEDIA_DIR: mediaRoot } as NodeJS.ProcessEnv),
  ),
);

// 2026-12-08 around 22:15 UTC; the folder name follows the server's local day.
const CAPTURED_AT = 1_796_768_130_000;
const bytes = new Uint8Array(Array.from({ length: 1000 }, (_, index) => index % 251));
const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const input = (overrides: Partial<CameraTakeCreateUploadUrlInput> = {}) =>
  ({
    takeId: "take-0001-abcd",
    projectId: ProjectId.make("project-1"),
    projectTitle: 'Vlog: "Day 1"',
    fileName: "2026-12-08_221530_wide_4K30.mp4",
    mimeType: "video/mp4",
    sizeBytes: bytes.byteLength,
    sha256,
    capturedAt: CAPTURED_AT,
    capture: {
      lens: "wide",
      width: 3840,
      height: 2160,
      fps: 30,
      videoCodec: "hevc",
      videoBitrate: 45_000_000,
      dynamicRange: "sdr",
      audioDevice: "DJI Mic Mini",
      audioSampleRate: 16_000,
      audioChannels: 1,
      durationMs: 1000,
    },
    ...overrides,
  }) satisfies CameraTakeCreateUploadUrlInput;

const tokenOf = (relativeUrl: string) => relativeUrl.split("/").at(-1) ?? "";

describe("CameraTakes", () => {
  it.effect("resumes a chunked upload, verifies SHA-256 and files it by project and date", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input());
      expect(minted).toMatchObject({ receivedBytes: 0, complete: false });
      const claims = yield* cameraTakes.validateToken(tokenOf(minted.relativeUrl));
      expect(claims).not.toBeNull();

      const first = yield* cameraTakes.appendChunk(claims!, 0, Stream.make(bytes.slice(0, 400)));
      expect(first).toEqual({ ok: true, state: { receivedBytes: 400, complete: false } });

      const stale = yield* cameraTakes.appendChunk(claims!, 0, Stream.make(bytes.slice(0, 400)));
      expect(stale).toMatchObject({ ok: false, status: 409, state: { receivedBytes: 400 } });

      const resumed = yield* cameraTakes.createUploadUrl(input());
      expect(resumed.receivedBytes).toBe(400);

      const last = yield* cameraTakes.appendChunk(claims!, 400, Stream.make(bytes.slice(400)));
      expect(last.ok).toBe(true);
      const path = last.ok ? last.state.path! : "";
      expect(path).toBe(
        NodePath.join(
          mediaRoot,
          "Vlog_ _Day 1_",
          CameraTakes.localDateFolder(CAPTURED_AT),
          "2026-12-08_221530_wide_4K30.mp4",
        ),
      );
      expect(new Uint8Array(NodeFS.readFileSync(path))).toEqual(bytes);
      const sidecar = JSON.parse(NodeFS.readFileSync(`${path}.t3take.json`, "utf8"));
      expect(sidecar).toMatchObject({ takeId: "take-0001-abcd" });
      expect(sidecar.capture.audioDevice).toBe("DJI Mic Mini");

      const again = yield* cameraTakes.createUploadUrl(input());
      expect(again).toMatchObject({ complete: true, receivedBytes: bytes.byteLength, path });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("restarts a take whose bytes do not match the announced SHA-256", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(
        input({ takeId: "take-0002-abcd", sha256: "0".repeat(64) }),
      );
      const claims = yield* cameraTakes.validateToken(tokenOf(minted.relativeUrl));
      const result = yield* cameraTakes.appendChunk(claims!, 0, Stream.make(bytes));
      expect(result).toMatchObject({ ok: false, status: 422, state: { receivedBytes: 0 } });
      expect((yield* cameraTakes.status(claims!)).receivedBytes).toBe(0);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("rejects tampered tokens and oversized chunks", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0003-abcd" }));
      const token = tokenOf(minted.relativeUrl);
      expect(yield* cameraTakes.validateToken(`${token}x`)).toBeNull();
      expect(yield* cameraTakes.validateToken("not-a-token")).toBeNull();
      const claims = yield* cameraTakes.validateToken(token);
      const tooBig = yield* cameraTakes.appendChunk(
        claims!,
        0,
        Stream.make(new Uint8Array(bytes.byteLength + 1)),
      );
      expect(tooBig).toMatchObject({ ok: false, status: 400 });
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("stores a chunk while Windows briefly locks the part file after each write", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0006-abcd" }));
      const claims = yield* cameraTakes.validateToken(tokenOf(minted.relativeUrl));
      // An HTTP body arrives in many small pieces.
      const first = yield* cameraTakes.appendChunk(
        claims!,
        0,
        Stream.make(bytes.slice(0, 200), bytes.slice(200, 400)),
      );
      expect(first).toEqual({ ok: true, state: { receivedBytes: 400, complete: false } });
      const last = yield* cameraTakes.appendChunk(claims!, 400, Stream.make(bytes.slice(400)));
      expect(last.ok).toBe(true);
      const path = last.ok ? last.state.path! : "";
      expect(new Uint8Array(NodeFS.readFileSync(path))).toEqual(bytes);
    }).pipe(Effect.provide(lockingLayerTest)),
  );

  it.effect("keeps every take inside the media folder whatever the phone sends", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(
        input({
          takeId: "take-0004-abcd",
          projectId: ProjectId.make("../../../escaped"),
          projectTitle: "...",
          fileName: "payload.bat",
        }),
      );
      const claims = yield* cameraTakes.validateToken(tokenOf(minted.relativeUrl));
      const result = yield* cameraTakes.appendChunk(claims!, 0, Stream.make(bytes));
      expect(result.ok).toBe(true);
      const path = result.ok ? result.state.path! : "";
      expect(path).toBe(
        NodePath.join(mediaRoot, "Camera", CameraTakes.localDateFolder(CAPTURED_AT), "payload.mp4"),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("reads a finished edit and refuses a file outside the media folder", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0005-abcd" }));
      const claims = yield* cameraTakes.validateToken(tokenOf(minted.relativeUrl));
      const stored = yield* cameraTakes.appendChunk(claims!, 0, Stream.make(bytes));
      const source = stored.ok ? stored.state.path! : "";
      expect((yield* cameraTakes.readEdit("take-0005-abcd")).status).toBe("waiting");

      const captioned = source.replace(/\.mp4$/u, ".captioned.mp4");
      NodeFS.writeFileSync(captioned, bytes);
      NodeFS.writeFileSync(
        `${source}.t3edit.json`,
        JSON.stringify({
          version: 1,
          takeId: "take-0005-abcd",
          status: "ready",
          hook: "Stop scrolling",
          caption: "A short caption",
          outputPath: captioned,
          error: null,
          updatedAt: "2026-12-10T00:00:00.000Z",
          attempt: 1,
        }),
      );
      expect(yield* cameraTakes.readEdit("take-0005-abcd")).toMatchObject({
        status: "ready",
        hook: "Stop scrolling",
        caption: "A short caption",
      });
      const file = yield* cameraTakes.editedFile("take-0005-abcd");
      expect(file.fileName.endsWith(".mp4")).toBe(true);

      NodeFS.writeFileSync(
        `${source}.t3edit.json`,
        JSON.stringify({
          version: 1,
          takeId: "take-0005-abcd",
          status: "ready",
          hook: null,
          caption: null,
          outputPath: NodePath.join(NodeOS.tmpdir(), "outside.mp4"),
          error: null,
          updatedAt: "2026-12-10T00:00:00.000Z",
          attempt: 1,
        }),
      );
      const refused = yield* Effect.flip(cameraTakes.editedFile("take-0005-abcd"));
      expect(refused).toMatchObject({ _tag: "CameraTakeEditError", reason: "unsafe-path" });
    }).pipe(Effect.provide(layerTest)),
  );

  it("keeps folder names valid on Windows", () => {
    expect(CameraTakes.safePathSegment("a/b:c*?", "fallback")).toBe("a_b_c__");
    expect(CameraTakes.safePathSegment("CON", "fallback")).toBe("fallback");
    expect(CameraTakes.safePathSegment("con.mp4", "fallback")).toBe("fallback");
    expect(CameraTakes.safePathSegment("  ...  ", "fallback")).toBe("fallback");
  });
});
