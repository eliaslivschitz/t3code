// oxlint-disable effecttsgo/node-builtin-import -- fork code outside an Effect service boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  CAMERA_TAKE_TUS_ROUTE_PREFIX,
  CameraTakeUploadState,
  cameraThreadId,
  type CameraTakeCreateUploadUrlInput,
} from "@t3tools/contracts/cameraTakes";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CameraTakes from "./CameraTakes.ts";
import { parseJournalTake } from "./edit/sidecar.ts";

const cameraSettings = { title: false, sound: { denoise: true, loudness: true } };
const layerServer = Layer.merge(
  ServerSettings.layerTest({ cameraTakes: cameraSettings }),
  ServerEnvironment.layerIdentity,
);

const decodeUploadState = Schema.decodeUnknownEffect(CameraTakeUploadState);
const mediaRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-camera-takes-"));
const vaultRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-camera-vault-"));

const layerTest = CameraTakes.layer.pipe(
  Layer.provide(layerServer),
  Layer.provideMerge(AssetSigner.layer),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-takes-cfg-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  Layer.provide(
    Layer.succeed(HostProcess.Environment, {
      T3_CAMERA_MEDIA_DIR: mediaRoot,
      T3_CAMERA_VAULT_DIR: vaultRoot,
    } as NodeJS.ProcessEnv),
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
            return Effect.fail(busy(path, "writeFile"));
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

const busy = (path: string, method: string) =>
  PlatformError.systemError({
    _tag: "Busy",
    module: "FileSystem",
    method,
    syscall: "open",
    pathOrDescriptor: path,
  });

// tus opens the take with r+ for every PATCH; the open after a write is the one Windows refuses.
const lockingOpenFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    let locked = false;
    return FileSystem.FileSystem.of({
      ...fileSystem,
      open: (path, options) =>
        Effect.suspend(() => {
          if (options?.flag !== "r+") return fileSystem.open(path, options);
          if (locked) {
            locked = false;
            return Effect.fail(busy(path, "open"));
          }
          locked = true;
          return fileSystem.open(path, options);
        }),
    });
  }),
);

const lockingLayer = (
  fileSystem: Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem>,
) =>
  CameraTakes.layer.pipe(
    Layer.provide(layerServer),
    Layer.provide(fileSystem),
    Layer.provideMerge(AssetSigner.layer),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-takes-cfg-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
    Layer.provide(
      Layer.succeed(HostProcess.Environment, {
        T3_CAMERA_MEDIA_DIR: mediaRoot,
      } as NodeJS.ProcessEnv),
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

const tus = (
  token: string,
  method: string,
  headers: Record<string, string> = {},
  body?: Uint8Array | ReadableStream<Uint8Array>,
) =>
  new Request(`http://127.0.0.1${CAMERA_TAKE_TUS_ROUTE_PREFIX}/${token}`, {
    method,
    headers: { "tus-resumable": "1.0.0", ...headers },
    ...(body === undefined ? {} : { body, duplex: "half" }),
  } as RequestInit);

const tusCreate = (token: string, sizeBytes = bytes.byteLength) =>
  tus(token, "POST", { "upload-length": String(sizeBytes) });

const tusPatch = (token: string, offset: number, body: Uint8Array | ReadableStream<Uint8Array>) =>
  tus(
    token,
    "PATCH",
    { "upload-offset": String(offset), "content-type": "application/offset+octet-stream" },
    body,
  );

const uploadState = (response: Response) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(CameraTakeUploadState)),
  );

/** The phone's connection drops after the first piece of the body. */
const dropsAfter = (piece: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(piece),
    pull: (controller) => controller.error(new Error("connection reset")),
  });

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
      expect(sidecar).toMatchObject({ takeId: "take-0001-abcd", steps: cameraSettings });
      expect("groupId" in sidecar).toBe(false);
      expect(sidecar.capture.audioDevice).toBe("DJI Mic Mini");

      const again = yield* cameraTakes.createUploadUrl(input());
      expect(again).toMatchObject({ complete: true, receivedBytes: bytes.byteLength, path });

      // The phone deletes its own copy on "complete".
      NodeFS.rmSync(path);
      expect(yield* cameraTakes.createUploadUrl(input())).toMatchObject({ complete: false });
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

  it.effect("does not call a replaced file complete because the old one is stored", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const first = input({ takeId: "take-0020-abcd", mode: "vault" });
      const token = tokenOf((yield* cameraTakes.createUploadUrl(first)).relativeUrl);
      yield* cameraTakes.handleTusRequest(tusCreate(token));
      yield* cameraTakes.handleTusRequest(tusPatch(token, 0, bytes));
      expect(yield* cameraTakes.createUploadUrl(first)).toMatchObject({ complete: true, sha256 });

      const replaced = Uint8Array.from(bytes).reverse();
      const second = {
        ...first,
        sha256: NodeCrypto.createHash("sha256").update(replaced).digest("hex"),
      };
      const minted = yield* cameraTakes.createUploadUrl(second);
      expect(minted).toMatchObject({ complete: false, receivedBytes: 0 });
      const nextToken = tokenOf(minted.relativeUrl);
      yield* cameraTakes.handleTusRequest(tusCreate(nextToken));
      yield* cameraTakes.handleTusRequest(tusPatch(nextToken, 0, replaced));
      const [old, current] = [
        yield* cameraTakes.createUploadUrl(first),
        yield* cameraTakes.createUploadUrl(second),
      ];
      expect(current).toMatchObject({ complete: true, sha256: second.sha256 });
      expect(old).toMatchObject({ complete: true, sha256 });
      expect(current.path).not.toBe(old.path);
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
    }).pipe(Effect.provide(lockingLayer(lockingFileSystem))),
  );

  it.effect("resumes a tus upload after the connection drops and proves the verified take", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(
        input({
          takeId: "take-0007-abcd",
          fileName: "resumed.mp4",
          groupId: "group-0007-abcd",
          clipIndex: 1,
          clipCount: 2,
        }),
      );
      const token = tokenOf(minted.relativeUrl);

      const created = yield* cameraTakes.handleTusRequest(tusCreate(token));
      expect(created.status).toBe(201);
      expect(created.headers.get("location")).toBe(`${CAMERA_TAKE_TUS_ROUTE_PREFIX}/${token}`);

      yield* cameraTakes.handleTusRequest(tusPatch(token, 0, dropsAfter(bytes.slice(0, 400))));
      const head = yield* cameraTakes.handleTusRequest(tus(token, "HEAD"));
      expect(head.status).toBe(200);
      expect(head.headers.get("upload-length")).toBe(String(bytes.byteLength));
      const offset = Number(head.headers.get("upload-offset"));
      expect(offset).toBeLessThanOrEqual(400);

      const last = yield* cameraTakes.handleTusRequest(
        tusPatch(token, offset, bytes.slice(offset)),
      );
      expect(last.status).toBe(200);
      expect(last.headers.get("upload-offset")).toBe(String(bytes.byteLength));
      const proof = yield* uploadState(last);
      expect(proof).toEqual({
        receivedBytes: bytes.byteLength,
        complete: true,
        sha256,
        path: NodePath.join(
          mediaRoot,
          "Vlog_ _Day 1_",
          CameraTakes.localDateFolder(CAPTURED_AT),
          "resumed.mp4",
        ),
      });
      expect(new Uint8Array(NodeFS.readFileSync(proof.path!))).toEqual(bytes);
      expect(JSON.parse(NodeFS.readFileSync(`${proof.path}.t3take.json`, "utf8"))).toMatchObject({
        groupId: "group-0007-abcd",
        clipIndex: 1,
        clipCount: 2,
      });
      expect(NodeFS.existsSync(NodePath.join(mediaRoot, ".incoming", "take-0007-abcd"))).toBe(
        false,
      );
      expect(NodeFS.existsSync(NodePath.join(mediaRoot, ".incoming", "take-0007-abcd.json"))).toBe(
        false,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("restarts a tus take whose bytes do not match the announced SHA-256", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(
        input({ takeId: "take-0008-abcd", sha256: "0".repeat(64) }),
      );
      const token = tokenOf(minted.relativeUrl);
      yield* cameraTakes.handleTusRequest(tusCreate(token));
      const result = yield* cameraTakes.handleTusRequest(tusPatch(token, 0, bytes));
      expect(result.status).toBe(422);
      expect(yield* uploadState(result)).toMatchObject({ receivedBytes: 0, complete: false });
      expect((yield* cameraTakes.handleTusRequest(tus(token, "HEAD"))).status).toBe(404);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses tus requests without a valid token or with another size", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0009-abcd" }));
      const token = tokenOf(minted.relativeUrl);
      for (const request of [
        tusCreate(`${token}x`),
        tusCreate("not-a-token"),
        tus(`${token}x`, "HEAD"),
        tusPatch(`${token}x`, 0, bytes),
      ]) {
        expect((yield* cameraTakes.handleTusRequest(request)).status).toBe(404);
      }
      expect(
        (yield* cameraTakes.handleTusRequest(tusCreate(token, bytes.byteLength + 1))).status,
      ).toBe(400);
      expect(NodeFS.existsSync(NodePath.join(mediaRoot, ".incoming", "take-0009-abcd"))).toBe(
        false,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("answers complete when the final tus reply was lost, even before it was filed", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0010-abcd" }));
      const token = tokenOf(minted.relativeUrl);
      yield* cameraTakes.handleTusRequest(tusCreate(token));
      // Every byte reached the disk, then the server stopped before filing the take.
      NodeFS.writeFileSync(NodePath.join(mediaRoot, ".incoming", "take-0010-abcd"), bytes);

      const head = yield* cameraTakes.handleTusRequest(tus(token, "HEAD"));
      expect(head.status).toBe(200);
      expect(head.headers.get("upload-offset")).toBe(String(bytes.byteLength));
      expect(head.headers.get("upload-length")).toBe(String(bytes.byteLength));

      const retried = yield* cameraTakes.handleTusRequest(tusPatch(token, 400, bytes.slice(400)));
      expect(retried.status).toBe(200);
      const recreated = yield* cameraTakes.handleTusRequest(tusCreate(token));
      expect(recreated.status).toBe(201);
      expect(recreated.headers.get("upload-offset")).toBe(String(bytes.byteLength));
      const proof = yield* uploadState(recreated);
      expect(proof).toMatchObject({ complete: true, receivedBytes: bytes.byteLength, sha256 });
      expect(new Uint8Array(NodeFS.readFileSync(proof.path!))).toEqual(bytes);

      const again = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0010-abcd" }));
      expect(again).toMatchObject({ complete: true, path: proof.path, sha256 });
      const journal = NodeFS.readFileSync(NodePath.join(mediaRoot, "journal.jsonl"), "utf8");
      expect(journal.split("take-0010-abcd").length - 1).toBe(1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("stores a tus PATCH while Windows briefly locks the take after each write", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(input({ takeId: "take-0011-abcd" }));
      const token = tokenOf(minted.relativeUrl);
      yield* cameraTakes.handleTusRequest(tusCreate(token));
      const first = yield* cameraTakes.handleTusRequest(tusPatch(token, 0, bytes.slice(0, 400)));
      expect(first.status).toBe(204);
      expect(first.headers.get("upload-offset")).toBe("400");
      const last = yield* cameraTakes.handleTusRequest(tusPatch(token, 400, bytes.slice(400)));
      expect(last.status).toBe(200);
      const proof = yield* uploadState(last);
      expect(new Uint8Array(NodeFS.readFileSync(proof.path!))).toEqual(bytes);
    }).pipe(Effect.provide(lockingLayer(lockingOpenFileSystem))),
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

      NodeFS.writeFileSync(`${source}.srt`, "1\n00:00:00,000 --> 00:00:01,000\nHello there\n");
      expect(
        yield* cameraTakes.video(cameraThreadId("take-0005-abcd"), { op: "transcribe" }),
      ).toMatchObject({
        source,
        cues: [{ start: 0, end: 1, text: "Hello there" }],
      });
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
        transcript: "Hello there",
        hook: "Stop scrolling",
        caption: "A short caption",
      });
      expect(yield* cameraTakes.list({ limit: 1 })).toEqual([
        {
          takeId: "take-0005-abcd",
          threadId: cameraThreadId("take-0005-abcd"),
          fileName: NodePath.basename(source),
          receivedAt: expect.any(Number),
          durationMs: 1000,
          sizeBytes: bytes.byteLength,
          steps: expect.objectContaining(cameraSettings),
          status: "ready",
          error: null,
          revision: NodePath.basename(captioned),
          editedAt: expect.any(Number),
          timeline: [],
          workerPending: expect.any(Boolean),
        },
      ]);

      // A second take makes this one no longer the newest, and its name begins the same.
      const stem = NodePath.basename(source, ".mp4");
      const later = yield* cameraTakes.createUploadUrl(
        input({ takeId: "take-0105-abcd", fileName: `${stem}_2.mp4` }),
      );
      const laterClaims = yield* cameraTakes.validateToken(tokenOf(later.relativeUrl));
      const second = yield* cameraTakes.appendChunk(laterClaims!, 0, Stream.make(bytes));
      const secondSource = second.ok ? second.state.path! : "";
      const folder = NodePath.dirname(source);
      expect(secondSource).toBe(NodePath.join(folder, `${stem}_2.mp4`));
      const edits = NodePath.join(folder, "edits");
      NodeFS.mkdirSync(edits, { recursive: true });
      const write = (file: string, day: number) => {
        NodeFS.writeFileSync(file, bytes);
        NodeFS.utimesSync(file, day, day);
      };
      write(captioned, 100);
      write(NodePath.join(edits, NodePath.basename(captioned)), 400);
      write(NodePath.join(edits, `${stem}_short.mp4`), 300);
      write(NodePath.join(edits, `${stem.toUpperCase()}_LONG.mp4`), 200);
      write(NodePath.join(edits, `${stem}_preview-1.mp4`), 500);
      write(NodePath.join(edits, `._caption_${stem}.mp4`), 500);
      write(secondSource.replace(/\.mp4$/u, "_edit-1.mp4"), 500);
      write(NodePath.join(edits, `${stem.toUpperCase()}_2_EDIT-2.mp4`), 500);
      const [only, ...rest] = yield* cameraTakes.list({ limit: 1, takeId: "take-0005-abcd" });
      expect(rest).toEqual([]);
      expect(only?.takeId).toBe("take-0005-abcd");
      expect(only?.outputs?.map((output) => output.key)).toEqual([
        NodePath.basename(captioned),
        `edits/${NodePath.basename(captioned)}`,
        `edits/${stem}_short.mp4`,
        `edits/${stem.toUpperCase()}_LONG.mp4`,
      ]);
      expect(yield* cameraTakes.list({ limit: 5, takeId: "take-9999-none" })).toEqual([]);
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

  it.effect("stores vault uploads privately without entering the live camera pipeline", () =>
    Effect.gen(function* () {
      const cameraTakes = yield* CameraTakes.CameraTakes;
      const minted = yield* cameraTakes.createUploadUrl(
        input({
          takeId: "vault-0001-abcd",
          projectId: ProjectId.make("vault"),
          projectTitle: "from-fold8",
          fileName: "Captions_test.mp4",
          mode: "vault",
        }),
      );
      const token = tokenOf(minted.relativeUrl);
      const created = yield* cameraTakes.handleTusRequest(tusCreate(token));
      expect(created.status).toBe(201);
      const patched = yield* cameraTakes.handleTusRequest(tusPatch(token, 0, bytes));
      expect(patched.status).toBe(200);
      const body = yield* decodeUploadState(yield* Effect.promise(() => patched.json()));
      expect(body.complete).toBe(true);
      expect(body.sha256).toBe(sha256);
      expect(body.path).toBeDefined();
      expect(NodePath.dirname(body.path!)).toBe(NodePath.join(vaultRoot, "from-fold8"));
      expect(NodeFS.existsSync(`${body.path!}.t3take.json`)).toBe(false);

      // Must stay out of the normal camera roll and auto-edit resume list.
      expect(
        (yield* cameraTakes.list({ limit: 50 })).some((t) => t.takeId === "vault-0001-abcd"),
      ).toBe(false);
      expect((yield* cameraTakes.received).some((t) => t.takeId === "vault-0001-abcd")).toBe(false);
      expect(yield* cameraTakes.findTake("vault-0001-abcd")).toBeUndefined();

      // Must appear in listVault with a signed token that resolves strictly inside vaultRoot.
      const vaultItems = yield* cameraTakes.listVault({ limit: 50 });
      const item = vaultItems.find((entry) => entry.takeId === "vault-0001-abcd");
      expect(item).toMatchObject({
        fileName: "Captions_test.mp4",
        folder: "from-fold8",
        sizeBytes: bytes.byteLength,
        sha256,
      });
      const streamToken = tokenOf(item!.streamRelativeUrl);
      const resolved = yield* cameraTakes.resolveVaultStreamToken(streamToken);
      expect(resolved).toMatchObject({
        filePath: NodeFS.realpathSync(body.path!),
        sizeBytes: bytes.byteLength,
        contentType: "video/mp4",
      });
      expect(yield* cameraTakes.resolveVaultStreamToken(`${streamToken}x`)).toBeNull();

      const journal = NodeFS.readFileSync(NodePath.join(mediaRoot, "journal.jsonl"), "utf8");
      const line = journal.split("\n").find((entry) => entry.includes("vault-0001-abcd"));
      expect(parseJournalTake(line!)).toBeNull();
    }).pipe(Effect.provide(layerTest)),
  );
});
