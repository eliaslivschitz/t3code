// oxlint-disable-next-line effecttsgo/node-builtin-import -- Streams file SHA-256 hashes and random tokens without adding extra layer requirements.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Streams local files for SHA-256 and reads the optional T3 Host door file.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Talks directly to the local 127.0.0.1 T3 Host DoorServer.
import * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolves local file paths and basenames for file offers.
import * as NodePath from "node:path";
import {
  type PhoneBridgeConnectInput,
  type PhoneBridgeDeviceSummary,
  PhoneBridgeError,
  type PhoneBridgeRequestCaller,
  type PhoneBridgeResponseInput,
  type PhoneBridgeStreamEvent,
} from "@t3tools/contracts/phoneBridge";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as CloudLink from "../cloud/CloudLink.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as AndroidUpdateMailboxRepository from "../persistence/AndroidUpdateMailboxRepository.ts";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const FILE_OFFER_TTL_MS = 20 * 60_000;
const MAX_FILE_OFFERS = 32;
const LOCAL_DOOR_CLIENT_ID = "local-android-host";
/** Where a T3 Host DoorServer on this machine writes its port and token. Defaults to `~/.bbhost/door.json`. */
export const DOOR_FILE_ENV = "T3_ANDROID_DOOR_FILE";
export const PHONE_BRIDGE_FILE_ROUTE = "/api/android-bridge/file";

export interface PhoneBridgeFileOffer {
  readonly token: string;
  readonly localPath: string;
  readonly fileName: string;
  readonly size: number;
  readonly sha256: string;
  readonly expiresAt: number;
}

export interface PhoneBridgeInvokeInput {
  readonly clientId?: string | undefined;
  /** Refuses a phone that did not connect with one of these device keys. */
  readonly proofKeyThumbprints?: ReadonlyArray<string> | undefined;
  readonly method: string;
  readonly params?: Record<string, unknown> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly caller?: PhoneBridgeRequestCaller | undefined;
}

/** The auth session a phone connects with. Its DPoP key, proven at socket upgrade, is what an enrollment binds. */
export interface PhoneBridgeSession {
  readonly sessionId: string;
  readonly proofKeyThumbprint?: string | undefined;
}

/** A clientId with active update-mailbox enrollments belongs to the device keys that enrolled it. */
export const enrollmentBindingAdmits = (
  enrollments: ReadonlyArray<{ readonly connectProofKeyThumbprint: string }>,
  proofKeyThumbprint: string | undefined,
) =>
  enrollments.length === 0 ||
  (proofKeyThumbprint !== undefined &&
    enrollments.some((row) => row.connectProofKeyThumbprint === proofKeyThumbprint));

export const boundToAnotherDeviceError = (clientId: string) =>
  new PhoneBridgeError({
    code: "bridge_error",
    message: `Android device "${clientId}" is enrolled for background updates by another device key. Revoke that device under Sharing & access, or its update enrollment, to release it.`,
  });

export class PhoneBridgeBroker extends Context.Service<
  PhoneBridgeBroker,
  {
    /** Only `session` may answer the phone's requests, and only the enrolled device key may claim an enrolled clientId. */
    readonly connect: (
      input: PhoneBridgeConnectInput,
      session: PhoneBridgeSession,
    ) => Stream.Stream<PhoneBridgeStreamEvent, PhoneBridgeError>;
    readonly respond: (
      input: PhoneBridgeResponseInput,
      sessionId: string,
    ) => Effect.Effect<void, PhoneBridgeError>;
    readonly listDevices: Effect.Effect<ReadonlyArray<PhoneBridgeDeviceSummary>>;
    readonly invoke: (input: PhoneBridgeInvokeInput) => Effect.Effect<unknown, PhoneBridgeError>;
    readonly offerFile: (
      localPath: string,
      options?: { readonly ttlMs?: number | undefined; readonly fileName?: string | undefined },
    ) => Effect.Effect<PhoneBridgeFileOffer, PhoneBridgeError>;
    readonly consumeFileOffer: (
      token: string,
    ) => Effect.Effect<Option.Option<PhoneBridgeFileOffer>>;
    readonly revokeFileOffer: (token: string) => Effect.Effect<void>;
    readonly resolveReachableBaseUrl: Effect.Effect<Option.Option<string>>;
  }
>()("t3/mcp/PhoneBridgeBroker") {}

interface ConnectedPhone {
  readonly clientId: string;
  readonly connectionId: string;
  readonly sessionId: string;
  readonly proofKeyThumbprint: string | undefined;
  readonly deviceName: string;
  readonly appVariant: PhoneBridgeConnectInput["appVariant"];
  readonly platform: "android";
  readonly appVersion: string;
  readonly capabilities: ReadonlyArray<string>;
  readonly connectedAt: string;
  readonly order: number;
  readonly queue: Queue.Queue<PhoneBridgeStreamEvent, Cause.Done>;
}

interface PendingRequest {
  readonly queue: ConnectedPhone["queue"];
  readonly sessionId: string;
  readonly deferred: Deferred.Deferred<unknown, PhoneBridgeError>;
}

interface BrokerState {
  readonly clients: ReadonlyMap<string, ConnectedPhone>;
  readonly pending: ReadonlyMap<string, PendingRequest>;
  readonly sequence: number;
}

interface LocalDoorConfig {
  readonly port: number;
  readonly token: string;
  readonly version: string;
}

function sha256File(filePath: string): Promise<{ readonly size: number; readonly sha256: string }> {
  return new Promise((resolve, reject) => {
    NodeFS.stat(filePath, (statErr, stats) => {
      if (statErr) {
        reject(statErr);
        return;
      }
      if (!stats.isFile()) {
        reject(new Error(`"${filePath}" is not a regular file.`));
        return;
      }
      const hash = NodeCrypto.createHash("sha256");
      const stream = NodeFS.createReadStream(filePath);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("error", reject);
      stream.on("end", () => {
        resolve({ size: stats.size, sha256: hash.digest("hex") });
      });
    });
  });
}

function readLocalDoor(doorFile: string): LocalDoorConfig | null {
  try {
    const raw = NodeFS.readFileSync(doorFile, "utf8");
    const parsed = JSON.parse(raw) as { port?: unknown; token?: unknown; version?: unknown };
    if (
      typeof parsed.port === "number" &&
      parsed.port > 0 &&
      parsed.port <= 65535 &&
      typeof parsed.token === "string" &&
      parsed.token.length > 0
    ) {
      return {
        port: parsed.port,
        token: parsed.token,
        version: typeof parsed.version === "string" ? parsed.version : "host",
      };
    }
  } catch {
    // No local T3 Host DoorServer present.
  }
  return null;
}

function callLocalDoor(door: LocalDoorConfig, payload: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(payload, "utf8");
    const req = NodeHttp.request(
      {
        hostname: "127.0.0.1",
        port: door.port,
        path: "/door",
        method: "POST",
        headers: {
          Authorization: `Bearer ${door.token}`,
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": body.length,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(text);
          } else {
            reject(new Error(`Android host door returned HTTP ${res.statusCode ?? 0}: ${text}`));
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Timed out waiting for Android host door after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function encodeLocalDoorPayload(
  requestId: string,
  method: string,
  params: Record<string, unknown> | undefined,
  caller: PhoneBridgeRequestCaller | undefined,
): string {
  return JSON.stringify({
    id: requestId,
    method,
    ...(params !== undefined ? { params } : {}),
    ...(caller !== undefined ? { caller } : {}),
  });
}

function parseLocalDoorResponse(raw: string): {
  readonly ok?: boolean;
  readonly result?: unknown;
  readonly error?: string;
} {
  return JSON.parse(raw) as { ok?: boolean; result?: unknown; error?: string };
}

function removeConnectionFromState(
  current: BrokerState,
  clientId: string,
  queue: ConnectedPhone["queue"],
): { readonly state: BrokerState; readonly disconnected: ReadonlyArray<PendingRequest> } {
  const clients = new Map(current.clients);
  const pending = new Map(current.pending);
  const disconnected: PendingRequest[] = [];
  if (current.clients.get(clientId)?.queue === queue) {
    clients.delete(clientId);
  }
  for (const [requestId, entry] of pending) {
    if (entry.queue !== queue) continue;
    pending.delete(requestId);
    disconnected.push(entry);
  }
  return {
    state: { ...current, clients, pending },
    disconnected,
  };
}

const upgradeApkError = () =>
  new PhoneBridgeError({
    code: "bridge_error",
    message: "Upgrade the T3Code+ APK on the paired phone to import signed updates.",
  });

export const pushFile = Effect.fn("PhoneBridgeBroker.pushFile")(function* (input: {
  readonly localPath: string;
  readonly phonePath?: string;
  readonly clientId?: string;
  readonly install?: boolean;
  readonly updateTarget?: "plus" | "lite";
}) {
  const broker = yield* PhoneBridgeBroker;
  const isUpdate = input.localPath.toLowerCase().endsWith(".t3update");
  const target = input.updateTarget ?? "plus";
  if (isUpdate && (input.phonePath !== undefined || input.install !== undefined)) {
    return yield* new PhoneBridgeError({
      code: "bridge_error",
      message: `Call android_push_file with localPath, the paired clientId and updateTarget="${target}". Omit phonePath and install for a .t3update.`,
    });
  }
  if (!isUpdate && input.updateTarget !== undefined) {
    return yield* new PhoneBridgeError({
      code: "bridge_error",
      message: "updateTarget applies only to a .t3update file.",
    });
  }
  if (isUpdate) {
    const devices = yield* broker.listDevices;
    const device = input.clientId
      ? devices.find((entry) => entry.clientId === input.clientId)
      : devices[0];
    if (
      device &&
      (device.appVariant !== "plus" || !device.capabilities.includes("importExpoUpdate"))
    ) {
      return yield* upgradeApkError();
    }
  }
  const baseUrl = yield* broker.resolveReachableBaseUrl;
  if (Option.isNone(baseUrl)) {
    return yield* new PhoneBridgeError({
      code: "bridge_error",
      message:
        "No reachable T3 Connect tunnel or LAN URL is available on this server for streaming files to the phone.",
    });
  }
  return yield* Effect.acquireUseRelease(
    broker.offerFile(input.localPath),
    (offer) =>
      Effect.gen(function* () {
        const { size, sha256 } = offer;
        const url = `${baseUrl.value}${PHONE_BRIDGE_FILE_ROUTE}?t=${encodeURIComponent(offer.token)}`;
        if (isUpdate) {
          const status = yield* broker.invoke({
            clientId: input.clientId,
            method: "importExpoUpdate",
            params: { target, url, sha256, size },
            timeoutMs: MAX_TIMEOUT_MS,
          });
          if (status !== "imported" && status !== "already-imported") {
            return yield* new PhoneBridgeError({
              code: "bridge_error",
              message: "Unexpected Android update import status.",
            });
          }
          return { target, status, size, sha256 } as const;
        }
        const phonePath = input.phonePath?.trim() || `/sdcard/Download/${offer.fileName}`;
        const downloadResult = yield* broker.invoke({
          clientId: input.clientId,
          method: "files",
          params: { action: "download", path: phonePath, url, sha256 },
          timeoutMs: MAX_TIMEOUT_MS,
        });
        const installResult =
          input.install === true
            ? yield* broker.invoke({
                clientId: input.clientId,
                method: "installApk",
                params: { path: phonePath, sha256 },
                timeoutMs: 120_000,
              })
            : undefined;
        return {
          phonePath,
          size,
          sha256,
          downloadResult,
          ...(installResult === undefined ? {} : { installResult }),
        };
      }),
    (offer) => broker.revokeFileOffer(offer.token),
  );
});

const make = Effect.gen(function* PhoneBridgeBrokerMake() {
  const random = yield* SecureRandom.SecureRandom;
  const doorFile =
    (yield* Config.String(DOOR_FILE_ENV).pipe(Config.withDefault(""))).trim() ||
    NodePath.join(yield* HostProcess.HomeDirectory, ".bbhost", "door.json");
  const cloudLinkOpt = yield* Effect.serviceOption(CloudLink.CloudLink);
  const directEndpointsOpt = yield* Effect.serviceOption(DirectEndpoints.DirectEndpoints);
  const enrollments = yield* AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository;
  const state = yield* SynchronizedRef.make<BrokerState>({
    clients: new Map(),
    pending: new Map(),
    sequence: 0,
  });
  const fileOffers = new Map<string, PhoneBridgeFileOffer>();

  const pruneFileOffers = (now: number) => {
    for (const [token, offer] of fileOffers) {
      if (offer.expiresAt <= now) {
        fileOffers.delete(token);
      }
    }
  };

  const offerFile: PhoneBridgeBroker["Service"]["offerFile"] = Effect.fn(
    "PhoneBridgeBroker.offerFile",
  )(function* (localPath, options) {
    const toBridgeError = (cause: unknown) =>
      new PhoneBridgeError({
        code: "bridge_error",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    const resolvedPath = yield* Effect.tryPromise({
      try: () => NodeFS.promises.realpath(NodePath.resolve(localPath)),
      catch: toBridgeError,
    });
    const { size, sha256 } = yield* Effect.tryPromise({
      try: () => sha256File(resolvedPath),
      catch: toBridgeError,
    });
    const now = yield* Clock.currentTimeMillis;
    pruneFileOffers(now);
    if (fileOffers.size >= MAX_FILE_OFFERS) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "Too many pending Android file transfers. Try again shortly.",
      });
    }
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const ttlMs = Math.min(
      Math.max(options?.ttlMs ?? FILE_OFFER_TTL_MS, 10_000),
      FILE_OFFER_TTL_MS,
    );
    const offer: PhoneBridgeFileOffer = {
      token,
      localPath: resolvedPath,
      fileName: options?.fileName?.trim() || NodePath.basename(resolvedPath),
      size,
      sha256,
      expiresAt: now + ttlMs,
    };
    fileOffers.set(token, offer);
    return offer;
  });

  const consumeFileOffer: PhoneBridgeBroker["Service"]["consumeFileOffer"] = Effect.fn(
    "PhoneBridgeBroker.consumeFileOffer",
  )(function* (token) {
    pruneFileOffers(yield* Clock.currentTimeMillis);
    const offer = fileOffers.get(token);
    if (!offer) return Option.none();
    fileOffers.delete(token);
    // The offered path had no symlinks; serve it only while it is still that regular file
    // with the content hashed at offer time.
    const unchanged = yield* Effect.promise(() =>
      NodeFS.promises
        .lstat(offer.localPath)
        .then((stats) =>
          stats.isFile() && stats.size === offer.size
            ? sha256File(offer.localPath).then((current) => current.sha256 === offer.sha256)
            : false,
        )
        .catch(() => false),
    );
    return unchanged ? Option.some(offer) : Option.none();
  });

  const revokeFileOffer: PhoneBridgeBroker["Service"]["revokeFileOffer"] = (token) =>
    Effect.sync(() => {
      fileOffers.delete(token);
    });

  const resolveReachableBaseUrl: PhoneBridgeBroker["Service"]["resolveReachableBaseUrl"] =
    Effect.gen(function* () {
      if (Option.isSome(cloudLinkOpt)) {
        const link = yield* cloudLinkOpt.value.linkState().pipe(Effect.option);
        if (Option.isSome(link) && link.value.tunnelHostname) {
          return Option.some(`https://${link.value.tunnelHostname}`);
        }
      }
      if (Option.isSome(directEndpointsOpt)) {
        const endpoints = yield* directEndpointsOpt.value
          .resolveAvailable()
          .pipe(Effect.orElseSucceed(() => []));
        const preferred =
          endpoints.find((ep) => ep.httpBaseUrl.startsWith("https://")) ?? endpoints[0];
        if (preferred) {
          return Option.some(preferred.httpBaseUrl.replace(/\/+$/, ""));
        }
      }
      return Option.none();
    });

  const closeConnection = Effect.fn("PhoneBridgeBroker.closeConnection")(function* (
    queue: ConnectedPhone["queue"],
    disconnected: ReadonlyArray<PendingRequest>,
  ) {
    yield* Queue.shutdown(queue);
    yield* Effect.forEach(
      disconnected,
      ({ deferred }) =>
        Deferred.fail(
          deferred,
          new PhoneBridgeError({
            code: "device_disconnected",
            message: "The connected Android device disconnected before replying.",
          }),
        ),
      { discard: true },
    );
  });

  const disconnect = Effect.fn("PhoneBridgeBroker.disconnect")(function* (
    clientId: string,
    queue: ConnectedPhone["queue"],
  ) {
    yield* SynchronizedRef.modifyEffect(state, (current) => {
      if (current.clients.get(clientId)?.queue !== queue) {
        return Effect.succeed([undefined, current] as const);
      }
      const removed = removeConnectionFromState(current, clientId, queue);
      return closeConnection(queue, removed.disconnected).pipe(
        Effect.as([undefined, removed.state] as const),
      );
    });
  });

  const acquireConnection = Effect.fn("PhoneBridgeBroker.acquireConnection")(function* (
    input: PhoneBridgeConnectInput,
    session: PhoneBridgeSession,
  ) {
    const connectedAt = DateTime.formatIso(yield* DateTime.now);
    const bound = yield* enrollments
      .listActiveEnrollmentsByClientId(input.clientId, connectedAt)
      .pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("PhoneBridgeBroker: replaced a failure", cause),
        ),
        Effect.mapError(
          () =>
            new PhoneBridgeError({
              code: "bridge_error",
              message: `Could not check which device "${input.clientId}" is enrolled to.`,
            }),
        ),
      );
    if (!enrollmentBindingAdmits(bound, session.proofKeyThumbprint)) {
      return yield* boundToAnotherDeviceError(input.clientId);
    }
    const queue = yield* Queue.unbounded<PhoneBridgeStreamEvent, Cause.Done>();
    const connectionId = yield* random.uuidV4();
    yield* Queue.offer(queue, { _tag: "connected", connectionId });
    const registration = yield* SynchronizedRef.modify(state, (current) => {
      const previous = current.clients.get(input.clientId);
      // A live clientId stays with its session. The socket heartbeat drops a dead connection,
      // and the phone's connect retry from a new session then takes over. The enrolled device
      // key takes its clientId back at once from a session that does not hold that key.
      const reclaims =
        bound.length > 0 && !enrollmentBindingAdmits(bound, previous?.proofKeyThumbprint);
      if (previous && previous.sessionId !== session.sessionId && !reclaims) {
        return [undefined, current] as const;
      }
      const removed = previous
        ? removeConnectionFromState(current, input.clientId, previous.queue)
        : { state: current, disconnected: [] };
      const clients = new Map(removed.state.clients);
      const sequence = removed.state.sequence + 1;
      const connection: ConnectedPhone = {
        clientId: input.clientId,
        connectionId,
        sessionId: session.sessionId,
        proofKeyThumbprint: session.proofKeyThumbprint,
        deviceName: input.deviceName.trim() || "Android phone",
        appVariant: input.appVariant,
        platform: input.platform,
        appVersion: input.appVersion,
        capabilities: input.capabilities ?? [],
        connectedAt,
        order: sequence,
        queue,
      };
      clients.set(input.clientId, connection);
      return [
        { previous, disconnected: removed.disconnected, connection },
        { ...removed.state, clients, sequence },
      ] as const;
    });
    if (!registration) {
      yield* Queue.shutdown(queue);
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: `Android device "${input.clientId}" is already connected from another session.`,
      });
    }
    if (registration.previous) {
      yield* closeConnection(registration.previous.queue, registration.disconnected);
    }
    return registration.connection;
  });

  const connect: PhoneBridgeBroker["Service"]["connect"] = (input, session) =>
    Stream.unwrap(
      Effect.acquireRelease(acquireConnection(input, session), (connection) =>
        disconnect(connection.clientId, connection.queue),
      ).pipe(Effect.map((connection) => Stream.fromQueue(connection.queue))),
    );

  const respond: PhoneBridgeBroker["Service"]["respond"] = Effect.fn("PhoneBridgeBroker.respond")(
    function* (input, sessionId) {
      const pendingEntry = yield* SynchronizedRef.modify(
        state,
        (current): readonly [PendingRequest | "foreign" | undefined, BrokerState] => {
          const entry = current.pending.get(input.requestId);
          if (!entry) return [undefined, current];
          if (entry.sessionId !== sessionId) return ["foreign", current];
          const pending = new Map(current.pending);
          pending.delete(input.requestId);
          return [entry, { ...current, pending }];
        },
      );
      if (pendingEntry === "foreign") {
        return yield* new PhoneBridgeError({
          code: "bridge_error",
          message: "Only the phone that received an Android bridge request can answer it.",
        });
      }
      if (!pendingEntry) return;
      if (input.ok) {
        yield* Deferred.succeed(pendingEntry.deferred, input.result ?? {});
      } else {
        yield* Deferred.fail(
          pendingEntry.deferred,
          new PhoneBridgeError({
            code: "bridge_error",
            message: input.error?.trim() || "Android bridge rejected the request.",
          }),
        );
      }
    },
  );

  const listDevices: PhoneBridgeBroker["Service"]["listDevices"] = Effect.gen(function* () {
    const current = yield* SynchronizedRef.get(state);
    const devices: Array<PhoneBridgeDeviceSummary> = Array.from(current.clients.values())
      .sort((a, b) => b.order - a.order)
      .map((client) => ({
        clientId: client.clientId,
        deviceName: client.deviceName,
        appVariant: client.appVariant,
        platform: client.platform,
        appVersion: client.appVersion,
        source: "ws" as const,
        connectedAt: client.connectedAt,
        capabilities: [...client.capabilities],
      }));
    const localDoor = readLocalDoor(doorFile);
    if (localDoor) {
      devices.push({
        clientId: LOCAL_DOOR_CLIENT_ID,
        deviceName: "This Android Host",
        appVariant: "host",
        platform: "android",
        appVersion: localDoor.version,
        source: "local-door",
        connectedAt: "1970-01-01T00:00:00.000Z",
        capabilities: [],
      });
    }
    return devices;
  });

  const invokeLocalDoor = Effect.fn("PhoneBridgeBroker.invokeLocalDoor")(function* (
    door: LocalDoorConfig,
    input: PhoneBridgeInvokeInput,
    timeoutMs: number,
  ) {
    if (input.method === "importExpoUpdate") return yield* upgradeApkError();
    const requestId = yield* random.uuidV4();
    const wire = yield* Effect.try({
      try: () => encodeLocalDoorPayload(requestId, input.method, input.params, input.caller),
      catch: (cause) =>
        new PhoneBridgeError({
          code: "bridge_error",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    });
    const raw = yield* Effect.tryPromise({
      try: () => callLocalDoor(door, wire, timeoutMs),
      catch: (cause) =>
        new PhoneBridgeError({
          code: String(cause).includes("Timed out") ? "timeout" : "bridge_error",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    });
    const parsed = yield* Effect.try({
      try: () => parseLocalDoorResponse(raw),
      catch: () =>
        new PhoneBridgeError({
          code: "bridge_error",
          message: "Android host door returned invalid JSON.",
        }),
    });
    if (parsed.ok) {
      return parsed.result ?? {};
    }
    return yield* new PhoneBridgeError({
      code: "bridge_error",
      message: parsed.error || "Android host door rejected the request.",
    });
  });

  const invoke: PhoneBridgeBroker["Service"]["invoke"] = Effect.fn("PhoneBridgeBroker.invoke")(
    function* (input) {
      const timeoutMs = Math.min(
        Math.max(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000),
        MAX_TIMEOUT_MS,
      );
      const localDoor = readLocalDoor(doorFile);
      if (input.clientId === LOCAL_DOOR_CLIENT_ID) {
        if (!localDoor) {
          return yield* new PhoneBridgeError({
            code: "device_not_found",
            message: "Local Android host door is not available on this machine.",
          });
        }
        return yield* invokeLocalDoor(localDoor, input, timeoutMs);
      }

      const requestId = yield* random.uuidV4();
      const deferred = yield* Deferred.make<unknown, PhoneBridgeError>();

      type TargetResolution =
        | { readonly kind: "unsupported" }
        | { readonly kind: "untrusted" }
        | { readonly kind: "missing" }
        | { readonly kind: "none" }
        | { readonly kind: "ready"; readonly client: ConnectedPhone };

      const target = yield* SynchronizedRef.modify(
        state,
        (current): readonly [TargetResolution, BrokerState] => {
          let chosen: ConnectedPhone | undefined;
          if (input.clientId) {
            chosen = current.clients.get(input.clientId);
            if (!chosen) {
              return [{ kind: "missing" }, current];
            }
          } else {
            const sorted = Array.from(current.clients.values()).sort((a, b) => b.order - a.order);
            chosen = sorted[0];
            if (!chosen) {
              return [{ kind: "none" }, current];
            }
          }
          if (
            input.method === "importExpoUpdate" &&
            (chosen.appVariant !== "plus" || !chosen.capabilities.includes(input.method))
          ) {
            return [{ kind: "unsupported" }, current];
          }
          if (
            input.proofKeyThumbprints !== undefined &&
            (chosen.proofKeyThumbprint === undefined ||
              !input.proofKeyThumbprints.includes(chosen.proofKeyThumbprint))
          ) {
            return [{ kind: "untrusted" }, current];
          }
          const pending = new Map(current.pending);
          pending.set(requestId, { queue: chosen.queue, sessionId: chosen.sessionId, deferred });
          return [
            { kind: "ready", client: chosen },
            { ...current, pending },
          ];
        },
      );

      if (target.kind === "unsupported") return yield* upgradeApkError();
      if (target.kind === "untrusted") {
        return yield* new PhoneBridgeError({
          code: "bridge_error",
          message: `Android device "${input.clientId}" is not connected with the key that enrolled it.`,
        });
      }
      if (target.kind === "missing") {
        return yield* new PhoneBridgeError({
          code: "device_not_found",
          message: `Android device "${input.clientId}" is not connected. Call android_devices to list connected phones.`,
        });
      }
      if (target.kind === "none") {
        if (localDoor) {
          return yield* invokeLocalDoor(localDoor, input, timeoutMs);
        }
        return yield* new PhoneBridgeError({
          code: "no_device",
          message:
            "No Android phone is connected to this T3 environment. Open T3Code+ on your phone and connect to this environment via T3 Connect.",
        });
      }

      const offered = yield* Queue.offer(target.client.queue, {
        _tag: "request",
        requestId,
        method: input.method,
        ...(input.params !== undefined ? { params: input.params } : {}),
        ...(input.caller !== undefined ? { caller: input.caller } : {}),
      });

      if (!offered) {
        yield* SynchronizedRef.update(state, (current) => {
          const pending = new Map(current.pending);
          pending.delete(requestId);
          return { ...current, pending };
        });
        return yield* new PhoneBridgeError({
          code: "device_disconnected",
          message: `Android device "${target.client.deviceName}" disconnected before receiving the request.`,
        });
      }

      return yield* Deferred.await(deferred).pipe(
        Effect.timeoutOrElse({
          duration: `${timeoutMs} millis`,
          orElse: () =>
            SynchronizedRef.update(state, (current) => {
              const pending = new Map(current.pending);
              pending.delete(requestId);
              return { ...current, pending };
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new PhoneBridgeError({
                    code: "timeout",
                    message: `Android device "${target.client.deviceName}" did not reply to "${input.method}" within ${Math.round(timeoutMs / 1000)}s.`,
                  }),
                ),
              ),
            ),
        }),
        Effect.onInterrupt(() =>
          SynchronizedRef.update(state, (current) => {
            const pending = new Map(current.pending);
            pending.delete(requestId);
            return { ...current, pending };
          }),
        ),
      );
    },
  );

  return PhoneBridgeBroker.of({
    connect,
    respond,
    listDevices,
    invoke,
    offerFile,
    consumeFileOffer,
    revokeFileOffer,
    resolveReachableBaseUrl,
  });
});

export const layer = Layer.effect(PhoneBridgeBroker, make);
