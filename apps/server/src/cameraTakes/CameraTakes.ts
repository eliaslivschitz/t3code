// oxlint-disable effecttsgo/node-builtin-import -- the streaming SHA-256 of a finished take is a crypto boundary missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import { FileStore } from "@tus/file-store";
import { Server as TusServer } from "@tus/server";
import { type ThreadId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  CAMERA_TAKE_TUS_ROUTE_PREFIX,
  CAMERA_TAKE_UPLOAD_MAX_CHUNK_BYTES,
  CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX,
  CAMERA_THREAD_PREFIX,
  isCameraThread,
  CAMERA_TAKE_UPLOAD_ROUTE_PREFIX,
  CAMERA_TAKE_UPLOAD_URL_TTL_MS,
  CameraTakeCapture,
  CameraTakeEdit,
  CameraTakeEditError,
  CameraTakeGroupFields,
  CameraTakeId,
  CameraTakeRecord,
  CameraTakeStorageError,
  CameraTakeUploadMode,
  cameraThreadId,
  DEFAULT_CAMERA_TAKES_SETTINGS,
  type CameraTakeCreateUploadUrlInput,
  type CameraTakeCreateUploadUrlResult,
  type CameraTakeListInput,
  type CameraTakeRun,
  type CameraTakeUploadState,
  type CameraTakeVaultItem,
  type CameraTakeVaultListInput,
} from "@t3tools/contracts/cameraTakes";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isMediaTimeout } from "./edit/mediaTool.ts";
import { isSettled } from "./edit/pipeline.ts";
import { readSidecar, writeSidecar } from "./edit/sidecar.ts";
import { runVideo, type VideoRequest } from "./edit/video.ts";
import { parseSrt } from "./edit/srt.ts";
import { editedDownloadName, isInsideDirectory, parseEditSidecar } from "./editSidecar.ts";
import { listTakeOutputs } from "./videoThreadPage.ts";

type TakeId = typeof CameraTakeId.Type;

const isCameraTakeEditError = Schema.is(CameraTakeEditError);

const isBusy = (cause: unknown) =>
  cause instanceof PlatformError.PlatformError && cause.reason._tag === "Busy";

// Windows antivirus and indexing hold a just-closed file, so a reopen can fail with EBUSY for a
// moment. The open fails before any byte is written.
const retryWhileBusy = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({ times: 6, while: isBusy, schedule: Schedule.exponential("50 millis") }),
  );

const TUS_RESUMABLE = "1.0.0";

class CameraTakeUploadTransferError extends Schema.TaggedError<CameraTakeUploadTransferError>()(
  "CameraTakeUploadTransferError",
  { cause: Schema.Defect() },
) {}

type WriteAt = (id: string, offset: number, body: AsyncIterable<Uint8Array>) => Promise<number>;

/** tus opens the take again for every PATCH; this store routes that open through the retry. */
class IncomingFileStore extends FileStore {
  readonly writeAt: WriteAt;

  constructor(directory: string, writeAt: WriteAt) {
    super({ directory });
    this.writeAt = writeAt;
  }

  override write(body: AsyncIterable<Uint8Array>, id: string, offset: number) {
    return this.writeAt(id, offset, body);
  }
}

const MEDIA_ROOT_ENV = "T3_CAMERA_MEDIA_DIR";
const VAULT_ROOT_ENV = "T3_CAMERA_VAULT_DIR";
const JOURNAL_FILE = "journal.jsonl";
const INCOMING_DIR = ".incoming";
const VAULT_EXTENSIONS = new Set([".mp4", ".mov", ".mkv", ".m4v", ".webm", ".3gp"]);

const CameraTakeUploadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("camera-take-upload"),
  takeId: CameraTakeId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  fileName: Schema.String,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
  capturedAt: Schema.Number,
  capture: CameraTakeCapture,
  mode: Schema.optional(CameraTakeUploadMode),
  ...CameraTakeGroupFields,
  expiresAt: Schema.Number,
});
export type CameraTakeUploadClaims = typeof CameraTakeUploadClaims.Type;

const VAULT_STREAM_TTL_MS = 6 * 60 * 60_000;
const VaultStreamClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("camera-take-vault-stream"),
  takeId: CameraTakeId,
  expiresAt: Schema.Number,
});
const vaultStreamClaimsJson = Schema.fromJsonString(VaultStreamClaims);
const decodeVaultStreamClaimsJson = Schema.decodeUnknownOption(vaultStreamClaimsJson);
const encodeVaultStreamClaimsJson = Schema.encodeSync(vaultStreamClaimsJson);

function decodeVaultStreamClaims(encodedPayload: string) {
  try {
    return Option.getOrNull(decodeVaultStreamClaimsJson(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
}

function vaultMimeTypeOf(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mkv")) return "video/x-matroska";
  if (lower.endsWith(".3gp")) return "video/3gpp";
  return "video/mp4";
}

const claimsJson = Schema.fromJsonString(CameraTakeUploadClaims);
const decodeClaimsJson = Schema.decodeUnknownOption(claimsJson);
const encodeClaimsJson = Schema.encodeSync(claimsJson);
const recordJson = Schema.fromJsonString(CameraTakeRecord);
const decodeRecordJson = Schema.decodeUnknownOption(recordJson);
const encodeRecordJson = Schema.encodeSync(recordJson);

export type CameraTakeAppendResult =
  | { readonly ok: true; readonly state: CameraTakeUploadState }
  | {
      readonly ok: false;
      readonly status: number;
      readonly detail: string;
      readonly state?: CameraTakeUploadState;
    };

/** Windows rejects these in a path segment; the rest of the title is kept so the folder stays recognizable. */
export function safePathSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/u, "");
  const reserved = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/iu.test(cleaned);
  return cleaned.length === 0 || cleaned.startsWith(".") || reserved ? fallback : cleaned;
}

const localDateFormat = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The server machine's local calendar day, as YYYY-MM-DD. */
export function localDateFolder(epochMs: number): string {
  return localDateFormat.format(epochMs);
}

function decodeClaims(encodedPayload: string): CameraTakeUploadClaims | null {
  try {
    return Option.getOrNull(decodeClaimsJson(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
}

export class VideoError extends Schema.TaggedError<VideoError>()("VideoError", {
  operation: Schema.String,
  /** A media tool ran past its time limit, so the file may be damaged. */
  timedOut: Schema.optionalKey(Schema.Boolean),
  cause: Schema.Defect(),
}) {
  override get message() {
    if (this.timedOut === true)
      return `Video ${this.operation} was stopped because it ran past its time limit. The source file may be damaged.`;
    return `Video ${this.operation} failed. Check the source file, time ranges and local media tools.`;
  }
}

export class CameraTakes extends Context.Service<
  CameraTakes,
  {
    readonly mediaRoot: string;
    readonly video: (
      threadId: ThreadId,
      request: VideoRequest,
    ) => Effect.Effect<Awaited<ReturnType<typeof runVideo>>, VideoError | CameraTakeStorageError>;
    readonly nextUpload: Effect.Effect<CameraTakeRecord>;
    /** The next take that got a new edit. */
    readonly nextEdit: Effect.Effect<CameraTakeRecord>;
    readonly findTake: (
      takeId: TakeId,
    ) => Effect.Effect<CameraTakeRecord | undefined, CameraTakeStorageError>;
    /** The takes this server received, newest first. */
    readonly received: Effect.Effect<ReadonlyArray<CameraTakeRecord>, CameraTakeStorageError>;
    readonly list: (
      input: CameraTakeListInput,
    ) => Effect.Effect<ReadonlyArray<Omit<CameraTakeRun, "instagram">>, CameraTakeStorageError>;
    readonly listVault: (
      input: CameraTakeVaultListInput,
    ) => Effect.Effect<ReadonlyArray<CameraTakeVaultItem>, CameraTakeStorageError>;
    readonly resolveVaultStreamToken: (token: string) => Effect.Effect<{
      readonly filePath: string;
      readonly sizeBytes: number;
      readonly contentType: string;
    } | null>;
    /** Where the worker stands with the steps of a take. What an agent exports does not count. */
    readonly progress: (take: CameraTakeRecord) => Effect.Effect<"working" | "done" | "failed">;
    /** Hands a take back to the worker when only its transcript is made. */
    readonly requeue: (take: CameraTakeRecord) => Effect.Effect<void, CameraTakeStorageError>;
    readonly createUploadUrl: (
      input: CameraTakeCreateUploadUrlInput,
    ) => Effect.Effect<CameraTakeCreateUploadUrlResult, CameraTakeStorageError>;
    readonly validateToken: (token: string) => Effect.Effect<CameraTakeUploadClaims | null>;
    readonly status: (
      claims: CameraTakeUploadClaims,
    ) => Effect.Effect<CameraTakeUploadState, CameraTakeStorageError>;
    readonly appendChunk: <E>(
      claims: CameraTakeUploadClaims,
      offset: number,
      body: Stream.Stream<Uint8Array, E>,
    ) => Effect.Effect<CameraTakeAppendResult>;
    /** A tus 1.0 request to `CAMERA_TAKE_TUS_ROUTE_PREFIX/<token>`; the token names the take. */
    readonly handleTusRequest: (request: Request) => Effect.Effect<Response>;
    readonly readEdit: (
      takeId: TakeId,
      known?: CameraTakeRecord,
    ) => Effect.Effect<CameraTakeEdit, CameraTakeStorageError>;
    readonly editedFile: (
      takeId: TakeId,
    ) => Effect.Effect<
      { readonly outputPath: string; readonly fileName: string },
      CameraTakeEditError | CameraTakeStorageError
    >;
  }
>()("t3/cameraTakes/CameraTakes") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const signer = yield* AssetSigner.AssetSigner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const mediaRoot = env[MEDIA_ROOT_ENV]?.trim() || path.join(home, "Videos", "T3 Camera");
  const vaultRoot = env[VAULT_ROOT_ENV]?.trim() || path.join(home, "private-content", "captions");
  const journalPath = path.join(mediaRoot, JOURNAL_FILE);
  const incomingDir = path.join(mediaRoot, INCOMING_DIR);
  // One phone uploads one chunk at a time; a single lock keeps append, verify and publish atomic.
  const lock = yield* Semaphore.make(1);
  const uploads = yield* Queue.unbounded<CameraTakeRecord>();
  const edits = yield* Queue.unbounded<CameraTakeRecord>();

  const partPath = (takeId: string) => path.join(incomingDir, `${takeId}.part`);
  // @tus/file-store keeps the bytes at `<id>` and the upload info at `<id>.json`.
  const tusPath = (takeId: string) => path.join(incomingDir, takeId);

  let journal: { readonly size: number; readonly records: CameraTakeRecord[] } | undefined;
  const readJournal = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(journalPath))) return [];
    // The journal only grows, so the same length is the same journal.
    const size = Number((yield* fileSystem.stat(journalPath)).size);
    if (journal?.size === size) return journal.records;
    const records: CameraTakeRecord[] = [];
    const text = yield* fileSystem.readFileString(journalPath);
    for (const line of text.split("\n")) {
      if (line.trim().length === 0) continue;
      const record = decodeRecordJson(line);
      if (Option.isSome(record)) records.push(record.value);
    }
    journal = { size, records };
    return records;
  });

  const isStored = Effect.fnUntraced(function* (take: CameraTakeRecord) {
    if (!(yield* fileSystem.exists(take.path))) return false;
    return Number((yield* fileSystem.stat(take.path)).size) === take.sizeBytes;
  });

  const currentState = Effect.fnUntraced(function* (claims: CameraTakeUploadClaims) {
    // The phone may delete its own copy on this answer, so these exact bytes have to be here still:
    // an older app sends a replaced file under the same take id.
    const done = (yield* readJournal).findLast(
      (record) =>
        record.takeId === claims.takeId &&
        record.sha256 === claims.sha256 &&
        record.sizeBytes === claims.sizeBytes,
    );
    if (done && (yield* isStored(done))) {
      return {
        receivedBytes: done.sizeBytes,
        complete: true,
        path: done.path,
        sha256: done.sha256,
      };
    }
    const part = partPath(claims.takeId);
    const receivedBytes = (yield* fileSystem.exists(part))
      ? Number((yield* fileSystem.stat(part)).size)
      : 0;
    return { receivedBytes, complete: false } satisfies CameraTakeUploadState;
  });

  const sha256Of = (file: string) =>
    fileSystem.stream(file).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );

  const uniqueFinalPath = Effect.fnUntraced(function* (
    directory: string,
    fileName: string,
    preserveExtension = false,
  ) {
    const rawExt = path.extname(fileName).toLowerCase();
    const extension = preserveExtension && VAULT_EXTENSIONS.has(rawExt) ? rawExt : ".mp4";
    const stem = path.basename(fileName, path.extname(fileName)) || "take";
    for (let attempt = 0; attempt < 1000; attempt++) {
      const candidate = path.join(
        directory,
        attempt === 0 ? `${stem}${extension}` : `${stem} (${attempt + 1})${extension}`,
      );
      if (!(yield* fileSystem.exists(candidate))) return candidate;
    }
    return path.join(directory, `${stem}-${yield* Clock.currentTimeMillis}${extension}`);
  });

  const appendJournal = Effect.fnUntraced(function* (line: string) {
    const written = (yield* fileSystem.exists(journalPath))
      ? yield* fileSystem.readFileString(journalPath)
      : "";
    // A server that died in the middle of a line must not take the next video with it.
    const start = written === "" || written.endsWith("\n") ? "" : "\n";
    yield* fileSystem.writeFileString(journalPath, `${start}${line}\n`, { flag: "a" });
  });

  const publish = Effect.fnUntraced(function* (claims: CameraTakeUploadClaims, part: string) {
    const digest = yield* sha256Of(part);
    if (digest !== claims.sha256) {
      yield* fileSystem.remove(part, { force: true });
      return {
        ok: false,
        status: 422,
        detail: "SHA-256 mismatch; the take restarts from zero.",
        state: { receivedBytes: 0, complete: false },
      } satisfies CameraTakeAppendResult;
    }
    const isVault = claims.mode === "vault";
    const rootDir = isVault ? vaultRoot : mediaRoot;
    const directory = isVault
      ? path.join(vaultRoot, safePathSegment(claims.projectTitle, "from-fold8"))
      : path.join(
          mediaRoot,
          safePathSegment(claims.projectTitle, "Camera"),
          localDateFolder(claims.capturedAt),
        );
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    if (isVault) {
      yield* fileSystem.chmod(vaultRoot, 0o700).pipe(Effect.ignore);
      yield* fileSystem.chmod(directory, 0o700).pipe(Effect.ignore);
    }
    const finalPath = yield* uniqueFinalPath(
      directory,
      safePathSegment(claims.fileName, `${claims.takeId}.mp4`),
      isVault,
    );
    const relative = path.relative(rootDir, finalPath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return yield* Effect.die(new Error("Camera take path escaped the media folder."));
    }
    yield* fileSystem.rename(part, finalPath);
    if (isVault) {
      yield* fileSystem.chmod(finalPath, 0o600).pipe(Effect.ignore);
    }
    const steps = isVault
      ? undefined
      : yield* settings.getSettings.pipe(
          Effect.map((current) => current.cameraTakes),
          Effect.catch((cause) =>
            Effect.logWarning("Could not read the camera steps. This take gets the usual ones.", {
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        );
    const record: CameraTakeRecord = {
      takeId: claims.takeId,
      projectId: claims.projectId,
      projectTitle: claims.projectTitle,
      fileName: path.basename(finalPath),
      path: finalPath,
      sizeBytes: claims.sizeBytes,
      sha256: claims.sha256,
      capturedAt: claims.capturedAt,
      receivedAt: yield* Clock.currentTimeMillis,
      capture: claims.capture,
      ...(isVault ? { mode: "vault" as const } : {}),
      groupId: claims.groupId,
      clipIndex: claims.clipIndex,
      clipCount: claims.clipCount,
      steps,
      environmentId,
    };
    const line = encodeRecordJson(record);
    if (!isVault) {
      yield* fileSystem.writeFileString(`${finalPath}.t3take.json`, `${line}\n`);
    }
    yield* appendJournal(line);
    if (!isVault) {
      yield* Queue.offer(uploads, record);
    }
    return {
      ok: true,
      state: {
        receivedBytes: claims.sizeBytes,
        complete: true,
        path: finalPath,
        sha256: claims.sha256,
      },
    } satisfies CameraTakeAppendResult;
  });

  const createUploadUrl = Effect.fn("CameraTakes.createUploadUrl")(function* (
    input: CameraTakeCreateUploadUrlInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAt = nowMs + CAMERA_TAKE_UPLOAD_URL_TTL_MS;
    const claims: CameraTakeUploadClaims = {
      version: 1,
      kind: "camera-take-upload",
      takeId: input.takeId,
      projectId: input.projectId,
      projectTitle: input.projectTitle,
      fileName: input.fileName,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      capturedAt: input.capturedAt,
      capture: input.capture,
      ...(input.mode === "vault" ? { mode: "vault" as const } : {}),
      groupId: input.groupId,
      clipIndex: input.clipIndex,
      clipCount: input.clipCount,
      expiresAt,
    };
    const encodedPayload = base64UrlEncode(encodeClaimsJson(claims));
    const signature = yield* signer
      .sign(encodedPayload)
      .pipe(Effect.mapError((cause) => new CameraTakeStorageError({ operation: "sign", cause })));
    const state = yield* currentState(claims).pipe(
      Effect.mapError((cause) => new CameraTakeStorageError({ operation: "status", cause })),
    );
    return {
      ...state,
      relativeUrl: `${CAMERA_TAKE_UPLOAD_ROUTE_PREFIX}/${encodedPayload}.${signature}`,
      expiresAt,
    };
  });

  const validateToken = Effect.fn("CameraTakes.validateToken")(function* (token: string) {
    const [encodedPayload, signature, unexpected] = token.split(".");
    if (!encodedPayload || !signature || unexpected) return null;
    const verified = yield* signer.verify(encodedPayload, signature).pipe(
      Effect.tapError((cause) =>
        Effect.logError("Failed to load the camera take upload signing key.", { cause }),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (!verified) return null;
    const claims = decodeClaims(encodedPayload);
    if (!claims || claims.expiresAt <= (yield* Clock.currentTimeMillis)) return null;
    return claims;
  });

  const status = Effect.fn("CameraTakes.status")(function* (claims: CameraTakeUploadClaims) {
    return yield* currentState(claims).pipe(
      Effect.mapError((cause) => new CameraTakeStorageError({ operation: "status", cause })),
    );
  });

  const appendChunk = Effect.fn("CameraTakes.appendChunk")(function* <E>(
    claims: CameraTakeUploadClaims,
    offset: number,
    body: Stream.Stream<Uint8Array, E>,
  ) {
    // The body is read whole before taking the lock: a slow phone never blocks another upload, and
    // a dropped connection never leaves half a chunk on disk.
    const limit = Math.min(CAMERA_TAKE_UPLOAD_MAX_CHUNK_BYTES, claims.sizeBytes - offset);
    let received = 0;
    const chunks: Uint8Array[] = [];
    const outcome = yield* Stream.runForEach(body, (chunk) => {
      received += chunk.byteLength;
      if (received > limit) return Effect.fail("overflow" as const);
      chunks.push(chunk);
      return Effect.void;
    }).pipe(
      Effect.as("whole" as const),
      Effect.catch((error) => Effect.succeed(error === "overflow" ? error : ("dropped" as const))),
    );
    if (outcome !== "whole" || received === 0) {
      return {
        ok: false,
        status: 400,
        detail:
          outcome === "overflow"
            ? "Chunk exceeds the remaining take size."
            : outcome === "dropped"
              ? "The chunk did not arrive whole."
              : "Empty chunk.",
      } satisfies CameraTakeAppendResult;
    }
    return yield* lock
      .withPermits(1)(
        Effect.gen(function* () {
          const state = yield* currentState(claims);
          if (state.complete) return { ok: true, state } satisfies CameraTakeAppendResult;
          if (offset !== state.receivedBytes) {
            return {
              ok: false,
              status: 409,
              detail: "Upload offset does not match the bytes already received.",
              state,
            } satisfies CameraTakeAppendResult;
          }
          yield* fileSystem.makeDirectory(incomingDir, { recursive: true });
          const whole = new Uint8Array(received);
          let at = 0;
          for (const chunk of chunks) {
            whole.set(chunk, at);
            at += chunk.byteLength;
          }
          // One open per chunk, so a busy file is retried once instead of between small writes.
          yield* retryWhileBusy(
            fileSystem.writeFile(partPath(claims.takeId), whole, { flag: "a" }),
          );
          const receivedBytes = offset + received;
          if (receivedBytes < claims.sizeBytes) {
            return {
              ok: true,
              state: { receivedBytes, complete: false },
            } satisfies CameraTakeAppendResult;
          }
          return yield* publish(claims, partPath(claims.takeId));
        }),
      )
      .pipe(
        Effect.catch((cause) =>
          Effect.logError("Failed to store a camera take chunk.", {
            takeId: claims.takeId,
            cause,
          }).pipe(
            Effect.as({
              ok: false,
              status: 500,
              detail: isBusy(cause)
                ? "Another program on the computer is holding the file. Send again in a moment."
                : "The computer could not save the video.",
            } satisfies CameraTakeAppendResult),
          ),
        ),
      );
  });

  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const writeIncoming = Effect.fnUntraced(
    function* (takeId: string, offset: number, body: AsyncIterable<Uint8Array>) {
      const file = yield* retryWhileBusy(fileSystem.open(tusPath(takeId), { flag: "r+" }));
      yield* file.seek(BigInt(offset), "start");
      let written = 0;
      yield* Stream.runForEach(
        Stream.fromAsyncIterable(body, (cause) => new CameraTakeUploadTransferError({ cause })),
        (chunk) => {
          written += chunk.byteLength;
          return file.writeAll(chunk);
        },
      );
      return offset + written;
    },
    Effect.scoped,
    Effect.tapError((cause) =>
      cause instanceof PlatformError.PlatformError
        ? Effect.logError("Failed to store a camera take upload.", { cause })
        : Effect.void,
    ),
  );

  // tus reads the upload id from here, so only a verified token can name a take.
  const verifiedTakeIds = new WeakMap<Request, string>();
  let tusServer: TusServer | undefined;
  const tusServerReady = Effect.gen(function* () {
    // FileStore creates its directory in a callback that throws, which would crash the server.
    yield* fileSystem.makeDirectory(incomingDir, { recursive: true });
    tusServer ??= new TusServer({
      path: CAMERA_TAKE_TUS_ROUTE_PREFIX,
      datastore: new IncomingFileStore(incomingDir, (takeId, offset, body) =>
        run(writeIncoming(takeId, offset, body)),
      ),
      namingFunction: (request) =>
        verifiedTakeIds.get(request) ?? Promise.reject(new Error("Unverified camera take upload.")),
      getFileIdFromRequest: (request) => verifiedTakeIds.get(request),
      // The token is the upload URL, so the upload lives at the URL that created it.
      generateUrl: (request) => new URL(request.url).pathname,
    });
    return tusServer;
  });

  /** Publishes a take whose bytes all arrived, including after a crash or a lost final reply. */
  const settleTusUpload = Effect.fnUntraced(function* (claims: CameraTakeUploadClaims) {
    const state = yield* currentState(claims);
    if (state.complete) return { ok: true, state } satisfies CameraTakeAppendResult;
    const file = tusPath(claims.takeId);
    if (!(yield* fileSystem.exists(file))) return undefined;
    if (Number((yield* fileSystem.stat(file)).size) !== claims.sizeBytes) return undefined;
    const result = yield* publish(claims, file);
    yield* fileSystem.remove(`${file}.json`, { force: true });
    return result;
  }, lock.withPermits(1));

  const settledTusResponse = (request: Request, result: CameraTakeAppendResult) => {
    const headers: Record<string, string> = {
      "tus-resumable": TUS_RESUMABLE,
      "cache-control": "no-store",
    };
    if (!result.ok) {
      return request.method === "HEAD"
        ? new Response(null, { status: result.status, headers })
        : Response.json(
            { error: result.detail, ...result.state },
            { status: result.status, headers },
          );
    }
    headers["upload-offset"] = String(result.state.receivedBytes);
    headers["upload-length"] = String(result.state.receivedBytes);
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    if (request.method === "POST") headers.location = new URL(request.url).pathname;
    return Response.json(result.state, { status: request.method === "POST" ? 201 : 200, headers });
  };

  const handleTusRequest = Effect.fn("CameraTakes.handleTusRequest")(
    function* (request: Request) {
      const { pathname } = new URL(request.url);
      const claims = yield* validateToken(
        pathname.startsWith(`${CAMERA_TAKE_TUS_ROUTE_PREFIX}/`)
          ? pathname.slice(CAMERA_TAKE_TUS_ROUTE_PREFIX.length + 1)
          : "",
      );
      if (!claims) {
        return new Response("Not Found\n", {
          status: 404,
          headers: { "cache-control": "no-store" },
        });
      }
      const { method } = request;
      const writes = method === "POST" || method === "PATCH";
      // A finished take answers complete to every client retry, without touching tus.
      if (writes || method === "HEAD") {
        const settled = yield* settleTusUpload(claims);
        if (settled) return settledTusResponse(request, settled);
      }
      if (method === "POST" && request.headers.get("upload-length") !== String(claims.sizeBytes)) {
        return new Response("Upload-Length must equal the take size.\n", {
          status: 400,
          headers: { "tus-resumable": TUS_RESUMABLE, "cache-control": "no-store" },
        });
      }
      const server = yield* tusServerReady;
      verifiedTakeIds.set(request, claims.takeId);
      const response = yield* Effect.tryPromise({
        try: () => server.handleWeb(request),
        catch: (cause) => new CameraTakeUploadTransferError({ cause }),
      });
      if (
        writes &&
        response.ok &&
        response.headers.get("upload-offset") === String(claims.sizeBytes)
      ) {
        const settled = yield* settleTusUpload(claims);
        if (settled) return settledTusResponse(request, settled);
      }
      return response;
    },
    Effect.catch((cause) =>
      Effect.logError("Failed to handle a camera take upload.", { cause }).pipe(
        Effect.as(
          new Response(
            isBusy(cause)
              ? "Another program on the computer is holding the file. Send again in a moment.\n"
              : "The computer could not save the video.\n",
            {
              status: 500,
              headers: { "tus-resumable": TUS_RESUMABLE, "cache-control": "no-store" },
            },
          ),
        ),
      ),
    ),
  );

  const loggedStorageError = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logError("Could not read a camera take edit.", { cause })),
      Effect.mapError(
        () => new CameraTakeStorageError({ operation: "status", cause: "camera-take-storage" }),
      ),
    );

  const keepEditError = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logError("Could not read a camera take edit.", { cause })),
      Effect.mapError((cause) =>
        isCameraTakeEditError(cause)
          ? cause
          : new CameraTakeStorageError({ operation: "status", cause: "camera-take-storage" }),
      ),
    );

  /** A private archive answers only to its own stream link, never to an edit or a conversation. */
  const recordFor = Effect.fnUntraced(function* (takeId: TakeId, vault = false) {
    return (yield* readJournal).findLast(
      (record) => record.takeId === takeId && (record.mode === "vault") === vault,
    );
  });

  const editFile = Effect.fn("CameraTakes.editFile")(function* (source: string) {
    const published = `${source}.t3export.json`;
    return (yield* fileSystem.exists(published)) ? published : `${source}.t3edit.json`;
  });

  const editNote = Effect.fnUntraced(function* (record: CameraTakeRecord) {
    const file = yield* editFile(record.path);
    if (!(yield* fileSystem.exists(file))) return null;
    const parsed = parseEditSidecar(yield* fileSystem.readFileString(file));
    if (!parsed || parsed.takeId !== record.takeId) return null;
    return {
      status: parsed.status,
      outputPath: parsed.outputPath,
      hook: parsed.hook,
      caption: parsed.caption,
      error: parsed.error ? parsed.error.slice(0, 500) : null,
    };
  });

  /** When an edited video was finished. An agent writes such notes too, and they can name any file. */
  const writtenAt = (file: string) =>
    isInsideDirectory(mediaRoot, file)
      ? fileSystem.stat(file).pipe(
          Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
          Effect.orElseSucceed(() => undefined),
        )
      : Effect.undefined;

  const readEdit = Effect.fn("CameraTakes.readEdit")(function* (
    takeId: TakeId,
    known?: CameraTakeRecord,
  ) {
    const empty = {
      takeId,
      status: "waiting" as const,
      hook: null,
      caption: null,
      error: null,
    } satisfies CameraTakeEdit;
    const record = known ?? (yield* recordFor(takeId));
    const found = record && (yield* editNote(record));
    if (!found) return empty;
    const { outputPath, ...note } = found;
    const srt = `${record.path}.srt`;
    const transcript = (yield* fileSystem.exists(srt))
      ? parseSrt(yield* fileSystem.readFileString(srt))
          .map((cue) => cue.text)
          .join(" ")
          .slice(0, 8000)
      : undefined;
    return {
      takeId,
      ...note,
      ...(outputPath ? { revision: path.basename(outputPath) } : {}),
      ...(transcript ? { transcript } : {}),
    } satisfies CameraTakeEdit;
  }, loggedStorageError);

  const newestFirst = readJournal.pipe(
    // A take that was handed to the worker again has a second line.
    Effect.map((records) =>
      [...new Map(records.map((record) => [record.takeId, record])).values()].reverse(),
    ),
    loggedStorageError,
  );
  const received = newestFirst.pipe(
    Effect.map((records) =>
      records.filter((record) => record.environmentId === environmentId && record.mode !== "vault"),
    ),
    Effect.withSpan("CameraTakes.received"),
  );

  const workerNote = (record: CameraTakeRecord) => Effect.promise(() => readSidecar(record.path));

  const progress = Effect.fn("CameraTakes.progress")(function* (record: CameraTakeRecord) {
    const note = yield* workerNote(record);
    if (!isSettled(note, record.steps ?? DEFAULT_CAMERA_TAKES_SETTINGS)) return "working";
    // An edited video can still have lost its transcript on the way.
    return note?.status === "failed" || note?.error ? "failed" : "done";
  });

  // One at a time, and never while the server itself transcribes.
  const mediaLock = yield* Semaphore.make(1);
  const requeue = Effect.fn("CameraTakes.requeue")(
    function* (record: CameraTakeRecord) {
      const note = yield* workerNote(record);
      // Every other unfinished take is still in the worker's line. "Transcribe again" runs in the
      // server and outside that line, so a restart leaves it open.
      const leftByServer = note?.status === "transcribing" && note.worker === undefined;
      if (note?.status !== "transcribed" && !leftByServer) return;
      if (isSettled(note, record.steps ?? DEFAULT_CAMERA_TAKES_SETTINGS)) return;
      // Without a name in it, the worker takes the note for a running one and waits half an hour.
      if (leftByServer)
        yield* Effect.tryPromise({
          try: () => writeSidecar(record.path, { ...note, worker: "server" }),
          catch: (cause) => new CameraTakeStorageError({ operation: "status", cause }),
        });
      yield* appendJournal(encodeRecordJson(record)).pipe(lock.withPermits(1));
    },
    (effect) => effect.pipe(mediaLock.withPermits(1)),
    loggedStorageError,
  );

  const outputsOf = Effect.fn("CameraTakes.outputsOf")(
    function* (record: CameraTakeRecord, current: string | null | undefined) {
      const found = yield* Effect.tryPromise({
        try: () => listTakeOutputs(record.path, Infinity),
        catch: (cause) => new CameraTakeStorageError({ operation: "status", cause }),
      });
      const isCurrent = (file: string) =>
        !!current && path.resolve(file).toLowerCase() === path.resolve(current).toLowerCase();
      // Two folders can hold the same file name, so the edit that `revision` names goes first.
      return found
        .toSorted((left, right) => Number(isCurrent(right.path)) - Number(isCurrent(left.path)))
        .map(({ path: file, fileName, sizeBytes }) => ({
          key: path.relative(path.dirname(record.path), file).replaceAll("\\", "/"),
          fileName,
          sizeBytes,
        }));
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not look for the edits of a take", cause).pipe(Effect.as(undefined)),
    ),
  );

  const list = Effect.fn("CameraTakes.list")(function* ({ limit, takeId }: CameraTakeListInput) {
    // Another server of this computer follows its own takes, in conversations that are only there.
    // Vault archives stay out of the live camera-takes edit pipeline.
    const own = (yield* newestFirst).filter(
      (record) =>
        record.mode !== "vault" &&
        (record.environmentId ?? environmentId) === environmentId &&
        (takeId === undefined || record.takeId === takeId),
    );
    return yield* Effect.forEach(
      own.slice(0, limit),
      Effect.fnUntraced(function* (record) {
        const note = yield* editNote(record);
        const editedAt = note?.outputPath && (yield* writtenAt(note.outputPath));
        const worker = yield* workerNote(record);
        const outputs = takeId && (yield* outputsOf(record, note?.outputPath));
        return {
          takeId: record.takeId,
          threadId: cameraThreadId(record.takeId),
          fileName: record.fileName,
          receivedAt: record.receivedAt,
          durationMs: record.capture.durationMs,
          sizeBytes: record.sizeBytes,
          steps: record.steps ?? null,
          status: note?.status ?? "waiting",
          error: note?.error ?? null,
          ...(note?.outputPath ? { revision: path.basename(note.outputPath) } : {}),
          ...(editedAt ? { editedAt } : {}),
          ...(outputs ? { outputs } : {}),
          timeline: worker?.timeline ?? [],
          workerPending: !isSettled(worker, record.steps ?? DEFAULT_CAMERA_TAKES_SETTINGS),
        } satisfies Omit<CameraTakeRun, "instagram">;
      }, loggedStorageError),
      { concurrency: 8 },
    );
  });

  const listVault = Effect.fn("CameraTakes.listVault")(function* ({
    limit,
  }: CameraTakeVaultListInput) {
    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAt = nowMs + VAULT_STREAM_TTL_MS;
    const own = (yield* newestFirst).filter(
      (record) =>
        record.mode === "vault" && (record.environmentId ?? environmentId) === environmentId,
    );
    const items: CameraTakeVaultItem[] = [];
    for (const record of own) {
      if (items.length >= limit) break;
      if (!(yield* isStored(record))) continue;
      const encodedPayload = base64UrlEncode(
        encodeVaultStreamClaimsJson({
          version: 1,
          kind: "camera-take-vault-stream",
          takeId: record.takeId,
          expiresAt,
        }),
      );
      const signature = yield* signer
        .sign(encodedPayload)
        .pipe(Effect.mapError((cause) => new CameraTakeStorageError({ operation: "sign", cause })));
      items.push({
        takeId: record.takeId,
        fileName: record.fileName,
        folder: record.projectTitle,
        sizeBytes: record.sizeBytes,
        sha256: record.sha256,
        capturedAt: record.capturedAt,
        receivedAt: record.receivedAt,
        durationMs: record.capture.durationMs,
        streamRelativeUrl: `${CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX}/${encodedPayload}.${signature}`,
      });
    }
    return items;
  }, loggedStorageError);

  const resolveVaultStreamToken = Effect.fn("CameraTakes.resolveVaultStreamToken")(function* (
    token: string,
  ) {
    const [encodedPayload, signature, unexpected] = token.split(".");
    if (!encodedPayload || !signature || unexpected) return null;
    const verified = yield* signer
      .verify(encodedPayload, signature)
      .pipe(Effect.orElseSucceed(() => false));
    if (!verified) return null;
    const claims = decodeVaultStreamClaims(encodedPayload);
    if (!claims || claims.expiresAt <= (yield* Clock.currentTimeMillis)) return null;
    const record = yield* recordFor(claims.takeId, true).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!record) return null;
    if (!(yield* fileSystem.exists(record.path).pipe(Effect.orElseSucceed(() => false)))) {
      return null;
    }
    const root = yield* fileSystem.realPath(vaultRoot).pipe(Effect.orElseSucceed(() => null));
    const resolved = yield* fileSystem.realPath(record.path).pipe(Effect.orElseSucceed(() => null));
    if (!root || !resolved || !isInsideDirectory(root, resolved)) return null;
    const stat = yield* fileSystem.stat(resolved).pipe(Effect.orElseSucceed(() => null));
    if (!stat) return null;
    return {
      filePath: resolved,
      sizeBytes: Number(stat.size),
      contentType: vaultMimeTypeOf(resolved),
    };
  });

  const editedFile = Effect.fn("CameraTakes.editedFile")(function* (takeId: TakeId) {
    const record = yield* recordFor(takeId);
    if (!record) {
      return yield* new CameraTakeEditError({
        reason: "missing",
        detail: "This take is not on the computer.",
      });
    }
    const file = yield* editFile(record.path);
    if (!(yield* fileSystem.exists(file))) {
      return yield* new CameraTakeEditError({
        reason: "not-ready",
        detail: "The edited video is not ready.",
      });
    }
    const parsed = parseEditSidecar(yield* fileSystem.readFileString(file));
    if (!parsed || parsed.takeId !== takeId || parsed.status !== "ready" || !parsed.outputPath) {
      return yield* new CameraTakeEditError({
        reason: "not-ready",
        detail: "The edited video is not ready.",
      });
    }
    if (!isInsideDirectory(mediaRoot, parsed.outputPath)) {
      return yield* new CameraTakeEditError({
        reason: "unsafe-path",
        detail: "The edited video is outside the camera folder.",
      });
    }
    if (!(yield* fileSystem.exists(parsed.outputPath))) {
      return yield* new CameraTakeEditError({
        reason: "missing",
        detail: "The edited file is missing.",
      });
    }
    const root = yield* fileSystem.realPath(mediaRoot);
    const resolved = yield* fileSystem.realPath(parsed.outputPath);
    if (!isInsideDirectory(root, resolved)) {
      return yield* new CameraTakeEditError({
        reason: "unsafe-path",
        detail: "The edited video is outside the camera folder.",
      });
    }
    return {
      outputPath: resolved,
      fileName: editedDownloadName(path.basename(resolved)),
    };
  }, keepEditError);

  const findTake = Effect.fn("CameraTakes.findTake")(
    (takeId: TakeId) => recordFor(takeId),
    loggedStorageError,
  );
  const video = Effect.fn("CameraTakes.video")(function* (
    threadId: ThreadId,
    request: VideoRequest,
  ) {
    const take = isCameraThread(threadId)
      ? yield* findTake(threadId.slice(CAMERA_THREAD_PREFIX.length))
      : undefined;
    if (isCameraThread(threadId) && !take)
      return yield* new VideoError({ operation: "lookup", cause: "missing take" });
    const finished = take && request.op === "transcribe" && (yield* progress(take)) !== "working";
    const result = yield* Effect.tryPromise({
      try: () => runVideo(request, take),
      catch: (cause) =>
        new VideoError({
          operation: request.op,
          ...(isMediaTimeout(cause) ? { timedOut: true } : {}),
          cause,
        }),
    }).pipe(mediaLock.withPermits(1));
    if (take && "availableInGallery" in result) yield* Queue.offer(edits, take);
    // Now it has its words, so its other steps can still happen.
    if (take && finished && "subtitles" in result) {
      yield* requeue(take);
      yield* Queue.offer(uploads, take);
    }
    return result;
  });

  return CameraTakes.of({
    video,
    mediaRoot,
    nextUpload: Queue.take(uploads),
    nextEdit: Queue.take(edits),
    findTake,
    received,
    list,
    listVault,
    resolveVaultStreamToken,
    progress,
    requeue,
    createUploadUrl,
    validateToken,
    status,
    appendChunk,
    handleTusRequest,
    readEdit,
    editedFile,
  });
});

export const layer = Layer.effect(CameraTakes, make);
