/* oxlint-disable t3code/no-mock-soup-in-tests -- the release delivery cases stub only the thread shell reads they exercise; a full thread store is out of scope here */
// oxlint-disable effecttsgo/node-builtin-import -- Test fixture generates P-256 keys and manages temp spool files.
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  computeDpopAccessTokenHash,
  computeDpopJwkThumbprint,
  type DpopPublicJwk,
} from "@t3tools/shared/dpop";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as TestClock from "effect/testing/TestClock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { CLOUD_LINK_REVOKED, CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AndroidUpdateMailboxRepository from "../persistence/AndroidUpdateMailboxRepository.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ReleaseDelivery from "./AndroidReleaseDelivery.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as AndroidUpdateMailbox from "./AndroidUpdateMailbox.ts";
import * as AndroidUpdateMailboxHttp from "./AndroidUpdateMailboxHttp.ts";
import * as PhoneBridgeBroker from "./PhoneBridgeBroker.ts";
import {
  listAndroidDevicesWithMailbox,
  pushAndroidFileOrQueueMailbox,
} from "./toolkits/android/handlers.ts";

interface TestDpopKeyPair {
  readonly privateKey: NodeCrypto.KeyObject;
  readonly publicJwk: DpopPublicJwk & {
    readonly kty: "EC";
    readonly crv: "P-256";
    readonly x: string;
    readonly y: string;
  };
  readonly thumbprint: string;
}

let testDpopProofSeq = 0;

function createDpopKeyPair(): TestDpopKeyPair {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const exported = publicKey.export({ format: "jwk" }) as {
    readonly kty: "EC";
    readonly crv: "P-256";
    readonly x: string;
    readonly y: string;
  };
  const publicJwk = {
    kty: exported.kty,
    crv: exported.crv,
    x: exported.x,
    y: exported.y,
  } as const;
  return {
    privateKey,
    publicJwk,
    thumbprint: computeDpopJwkThumbprint(publicJwk),
  };
}

function createDpopProof(input: {
  readonly keyPair: TestDpopKeyPair;
  readonly method: string;
  readonly url: string;
  readonly accessToken: string;
  readonly iat: number;
}): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: input.keyPair.publicJwk,
  });
  const payload = encode({
    htm: input.method,
    htu: input.url,
    jti: `mailbox-test-proof-${++testDpopProofSeq}`,
    iat: input.iat,
    ath: computeDpopAccessTokenHash(input.accessToken),
  });
  const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: input.keyPair.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function makeTempDir(prefix: string): string {
  return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
}

function makeMailboxTestLayer(
  stateDir: string,
  options?: {
    readonly baseUrl?: string;
    readonly quotas?: Partial<AndroidUpdateMailbox.AndroidUpdateMailboxQuotas>;
    readonly invoke?: PhoneBridgeBroker.PhoneBridgeBroker["Service"]["invoke"];
  },
) {
  const dbPath = NodePath.join(stateDir, "statev2.sqlite");
  const sqliteLayer = NodeSqliteClient.layer({ filename: dbPath });
  const configLayer = ServerConfig.layerTest(stateDir, stateDir);
  const secretsLayer = ServerSecretStore.layer.pipe(
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
  );
  const envLayer = ServerEnvironment.layerIdentity.pipe(
    Layer.provide(secretsLayer),
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
  );
  const policyLayer = ManagedPolicy.layer.pipe(
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
  );
  const migratedSqliteLayer = Layer.effectDiscard(runMigrations()).pipe(
    Layer.provideMerge(sqliteLayer),
  );
  const repoLayer = AndroidUpdateMailboxRepository.layer.pipe(Layer.provide(migratedSqliteLayer));
  const authLayer = EnvironmentAuth.layer.pipe(
    Layer.provideMerge(repoLayer),
    Layer.provideMerge(migratedSqliteLayer),
    Layer.provide(envLayer),
    Layer.provide(secretsLayer),
    Layer.provide(policyLayer),
    Layer.provide(configLayer),
    Layer.provide(EffectNodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
  const baseBrokerLayer = PhoneBridgeBroker.layer.pipe(
    Layer.provide(repoLayer),
    Layer.provide(EffectNodeCrypto.layer),
  );
  const brokerLayer = options?.baseUrl
    ? Layer.effect(
        PhoneBridgeBroker.PhoneBridgeBroker,
        Effect.gen(function* () {
          const live = yield* PhoneBridgeBroker.PhoneBridgeBroker;
          return {
            ...live,
            resolveReachableBaseUrl: Effect.succeedSome(options.baseUrl!),
            ...(options.invoke ? { invoke: options.invoke } : {}),
          };
        }),
      ).pipe(Layer.provide(baseBrokerLayer))
    : baseBrokerLayer;
  const mailboxLayer = (
    options?.quotas
      ? AndroidUpdateMailbox.layerWithQuotas(options.quotas)
      : AndroidUpdateMailbox.layer
  ).pipe(
    Layer.provideMerge(repoLayer),
    Layer.provideMerge(brokerLayer),
    Layer.provideMerge(authLayer),
    Layer.provideMerge(envLayer),
    Layer.provideMerge(secretsLayer),
    Layer.provideMerge(policyLayer),
    Layer.provideMerge(configLayer),
    Layer.provideMerge(EffectNodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
  return mailboxLayer;
}

function startMailboxServer(
  stateDir: string,
  options?: {
    readonly baseUrl?: string;
    readonly quotas?: Partial<AndroidUpdateMailbox.AndroidUpdateMailboxQuotas>;
    readonly invoke?: PhoneBridgeBroker.PhoneBridgeBroker["Service"]["invoke"];
  },
) {
  return Effect.gen(function* () {
    const services = yield* Layer.build(makeMailboxTestLayer(stateDir, options));
    const routes = AndroidUpdateMailboxHttp.layer.pipe(
      Layer.provideMerge(Layer.succeedContext(services)),
      Layer.provideMerge(HttpPlatform.layer),
      Layer.provideMerge(Etag.layerWeak),
      Layer.provideMerge(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes);
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    return { services, handler };
  });
}

const runHttpRoute = (
  handler: (request: Request) => Promise<Response>,
  input: {
    readonly method: string;
    readonly url: string;
    readonly token?: string | undefined;
    readonly keyPair?: ReturnType<typeof createDpopKeyPair>;
    readonly dpopOverride?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  },
) =>
  Effect.gen(function* () {
    const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
    const headers = new Headers(input.headers);
    if (input.token) {
      headers.set("authorization", `DPoP ${input.token}`);
    }
    if (input.dpopOverride !== undefined) {
      headers.set("dpop", input.dpopOverride);
    } else if (input.token && input.keyPair) {
      headers.set(
        "dpop",
        createDpopProof({
          keyPair: input.keyPair,
          method: input.method,
          url: input.url,
          accessToken: input.token,
          iat,
        }),
      );
    }
    const parsed = new URL(input.url);
    headers.set("host", parsed.host);
    if (parsed.protocol === "https:") {
      headers.set("x-forwarded-proto", "https");
    }
    const req = new Request(input.url, {
      method: input.method,
      headers,
      ...(input.body !== undefined ? { body: input.body } : {}),
    });
    return yield* Effect.promise(() => handler(req));
  });

const NO_INDEX = 0xffffffff;

/** A minimal compiled AndroidManifest.xml: `<manifest package=...>` plus any extra pool strings. */
function compiledManifest(packageName: string, extraStrings: ReadonlyArray<string> = []): Buffer {
  const strings = ["manifest", "package", packageName, ...extraStrings];
  const encoded = strings.map((value) => {
    const chars = Buffer.from(value, "utf16le");
    const out = Buffer.alloc(2 + chars.length + 2);
    out.writeUInt16LE(value.length, 0);
    chars.copy(out, 2);
    return out;
  });
  const poolHeader = 28;
  const stringsStart = poolHeader + strings.length * 4;
  let data = Buffer.concat(encoded);
  data = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
  const pool = Buffer.alloc(stringsStart + data.length);
  pool.writeUInt16LE(0x0001, 0);
  pool.writeUInt16LE(poolHeader, 2);
  pool.writeUInt32LE(pool.length, 4);
  pool.writeUInt32LE(strings.length, 8);
  pool.writeUInt32LE(stringsStart, 20);
  let cursor = 0;
  encoded.forEach((entry, index) => {
    pool.writeUInt32LE(cursor, poolHeader + index * 4);
    cursor += entry.length;
  });
  data.copy(pool, stringsStart);

  const element = Buffer.alloc(16 + 20 + 20);
  element.writeUInt16LE(0x0102, 0);
  element.writeUInt16LE(16, 2);
  element.writeUInt32LE(element.length, 4);
  element.writeUInt32LE(1, 8);
  element.writeUInt32LE(NO_INDEX, 12);
  element.writeUInt32LE(NO_INDEX, 16);
  element.writeUInt32LE(0, 20);
  element.writeUInt16LE(20, 24);
  element.writeUInt16LE(20, 26);
  element.writeUInt16LE(1, 28);
  element.writeUInt32LE(NO_INDEX, 36);
  element.writeUInt32LE(1, 40);
  element.writeUInt32LE(2, 44);
  element.writeUInt16LE(8, 48);
  element.writeUInt8(0x03, 51);
  element.writeUInt32LE(2, 52);

  const header = Buffer.alloc(8);
  header.writeUInt16LE(0x0003, 0);
  header.writeUInt16LE(8, 2);
  header.writeUInt32LE(8 + pool.length + element.length, 4);
  return Buffer.concat([header, pool, element]);
}

/** A stored (uncompressed) zip holding the given entries. */
function storedZip(entries: ReadonlyArray<readonly [name: string, data: Buffer]>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const crc = NodeZlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, end]);
}

function fakeApk(packageName: string, extraStrings?: ReadonlyArray<string>): Buffer {
  return storedZip([
    ["AndroidManifest.xml", compiledManifest(packageName, extraStrings)],
    ["classes.dex", NodeCrypto.randomBytes(4 * 1024)],
  ]);
}

describe("AndroidUpdateMailbox", () => {
  it.live(
    "enrolls DPoP Plus devices, enforces recipient isolation, supports Range resume, persists across host restart, and enforces live revocation",
    () =>
      Effect.gen(function* () {
        const stateDir = makeTempDir("t3-mailbox-test-");
        const baseUrl = "https://fold-host.t3.codes";
        const sourceApk = NodePath.join(stateDir, "source-release.apk");
        const apkBytes = NodeCrypto.randomBytes(96 * 1024);
        const apkSha = NodeCrypto.createHash("sha256").update(apkBytes).digest("hex");
        NodeFS.writeFileSync(sourceApk, apkBytes);

        const connectKeyA = createDpopKeyPair();
        const mailboxKeyA = createDpopKeyPair();
        const connectKeyB = createDpopKeyPair();
        const mailboxKeyB = createDpopKeyPair();

        let enrolledA: {
          readonly enrollmentId: string;
          readonly mailboxToken: string;
        };
        let queuedJobId: string;

        // Boot 1: enroll, queue, verify isolation, partial download, replay rejection.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { services, handler } = yield* startMailboxServer(stateDir, { baseUrl });
            yield* Effect.gen(function* () {
              const secrets = yield* ServerSecretStore.ServerSecretStore;
              const pairing = yield* PairingGrantStore.PairingGrantStore;
              const auth = yield* EnvironmentAuth.EnvironmentAuth;
              const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;

              yield* secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode("user_elias"));
              yield* pairing.trustConnectDevice(connectKeyA.thumbprint, {
                deviceType: "mobile",
                os: "Android",
                label: "Fold 8",
              });
              yield* pairing.trustConnectDevice(connectKeyB.thumbprint, {
                deviceType: "mobile",
                os: "Android",
                label: "Other Phone",
              });

              // Enrollment refuses sessions without a DPoP proof key.
              const noProofError = yield* mailbox
                .enrollDevice({
                  session: {
                    sessionId: AuthSessionId.make("sess-bearer"),
                    subject: "one-time-token",
                    method: "bearer-access-token",
                    scopes: AuthStandardClientScopes,
                  },
                  request: {
                    clientId: "t3plus-fold",
                    deviceName: "Fold 8",
                    appVariant: "plus",
                    appVersion: "2.4.0",
                    publicJwk: mailboxKeyA.publicJwk,
                  },
                })
                .pipe(Effect.flip);
              expect(noProofError.message).toMatch(/DPoP/i);

              const enrolledAResult = yield* mailbox.enrollDevice({
                session: {
                  sessionId: AuthSessionId.make("sess-a"),
                  subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                  method: "dpop-access-token",
                  scopes: AuthStandardClientScopes,
                  proofKeyThumbprint: connectKeyA.thumbprint,
                },
                request: {
                  clientId: "t3plus-fold",
                  deviceName: "Fold 8",
                  appVariant: "plus",
                  appVersion: "2.4.0",
                  publicJwk: mailboxKeyA.publicJwk,
                },
              });
              expect(enrolledAResult.mailboxToken).toBeTruthy();
              enrolledA = {
                enrollmentId: enrolledAResult.enrollmentId,
                mailboxToken: enrolledAResult.mailboxToken!,
              };

              // Re-enrolling with currentEnrollmentId extends TTL without rotating the token (prevents B1 worker race).
              const refreshedA = yield* mailbox.enrollDevice({
                session: {
                  sessionId: AuthSessionId.make("sess-a"),
                  subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                  method: "dpop-access-token",
                  scopes: AuthStandardClientScopes,
                  proofKeyThumbprint: connectKeyA.thumbprint,
                },
                request: {
                  clientId: "t3plus-fold",
                  deviceName: "Fold 8",
                  appVariant: "plus",
                  appVersion: "2.4.0",
                  publicJwk: mailboxKeyA.publicJwk,
                  currentEnrollmentId: enrolledA.enrollmentId,
                },
              });
              expect(refreshedA.enrollmentId).toBe(enrolledA.enrollmentId);
              expect(refreshedA.mailboxToken).toBeUndefined();

              // Audience isolation: normal EnvironmentAuth must reject the mailbox token.
              const envAuthCheck = yield* auth
                .authenticateHttpRequest(
                  HttpServerRequest.fromWeb(
                    new Request(`${baseUrl}/api/auth/session`, {
                      headers: { authorization: `Bearer ${enrolledA.mailboxToken}` },
                    }),
                  ),
                )
                .pipe(Effect.flip);
              expect(envAuthCheck._tag).toBe("ServerAuthInvalidCredentialError");

              const sessionB = {
                sessionId: AuthSessionId.make("sess-b"),
                subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                method: "dpop-access-token",
                scopes: AuthStandardClientScopes,
                proofKeyThumbprint: connectKeyB.thumbprint,
              } as const;
              const deviceB = {
                deviceName: "Other Phone",
                appVariant: "plus",
                appVersion: "2.4.0",
                publicJwk: mailboxKeyB.publicJwk,
              } as const;
              // A clientId enrolled from one device key cannot be enrolled from another.
              const spoofed = yield* mailbox
                .enrollDevice({
                  session: sessionB,
                  request: { ...deviceB, clientId: "t3plus-fold" },
                })
                .pipe(Effect.flip);
              expect(spoofed.message).toMatch(/by another device key/);
              const enrolledB = yield* mailbox.enrollDevice({
                session: sessionB,
                request: { ...deviceB, clientId: "t3plus-other" },
              });
              expect(enrolledB.enrollmentId).not.toBe(enrolledA.enrollmentId);

              // Enrollments made before clientIds were bound can still share one, so queuing by
              // clientId must refuse implicit routing (I-j).
              const repo = yield* AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository;
              yield* repo.insertEnrollment({
                enrollmentId: "legacy-shared-client",
                clientId: "t3plus-fold",
                deviceName: "Other Phone",
                appVariant: "plus",
                appVersion: "2.4.0",
                mailboxProofKeyThumbprint: mailboxKeyB.thumbprint,
                connectProofKeyThumbprint: connectKeyB.thumbprint,
                ownerSessionId: "sess-b",
                ownerSubject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                cloudLinkedUserId: "user_elias",
                tokenHash: "legacy-shared-client-token",
                createdAt: "2026-01-01T00:00:00.000Z",
                lastSeenAt: null,
                expiresAt: "2999-01-01T00:00:00.000Z",
                revokedAt: null,
              });
              const ambiguousErr = yield* mailbox
                .enqueueUpdate({
                  clientId: "t3plus-fold",
                  localPath: sourceApk,
                  artifactKind: "apk",
                  updateTarget: "plus",
                })
                .pipe(Effect.flip);
              expect(ambiguousErr.message).toMatch(/Multiple active enrollments/i);

              const queued = yield* mailbox.enqueueUpdate({
                enrollmentId: enrolledA.enrollmentId,
                localPath: sourceApk,
                artifactKind: "apk",
                updateTarget: "plus",
              });
              queuedJobId = queued.job.jobId;
              expect(queued.deduplicated).toBe(false);
              expect(queued.job.sha256).toBe(apkSha);

              // Immutable spool: deleting original file must not break queued delivery.
              NodeFS.unlinkSync(sourceApk);

              // Device B cannot see or download Device A's job.
              const bJobsRes = yield* runHttpRoute(handler, {
                method: "GET",
                url: `${baseUrl}/api/android-updates/mailbox/jobs`,
                token: enrolledB.mailboxToken,
                keyPair: mailboxKeyB,
              });
              expect(bJobsRes.status).toBe(200);
              const bJobsBody = (yield* Effect.promise(() => bJobsRes.json())) as {
                readonly jobs: ReadonlyArray<unknown>;
              };
              expect(bJobsBody.jobs).toEqual([]);

              const bArtifactRes = yield* runHttpRoute(handler, {
                method: "GET",
                url: `${baseUrl}/api/android-updates/mailbox/jobs/${queuedJobId}/artifact`,
                token: enrolledB.mailboxToken,
                keyPair: mailboxKeyB,
              });
              expect(bArtifactRes.status).toBe(404);

              // Replay protection on ping.
              const pingUrl = `${baseUrl}/api/android-updates/mailbox/ping`;
              const singleProof = createDpopProof({
                keyPair: mailboxKeyA,
                method: "POST",
                url: pingUrl,
                accessToken: enrolledA.mailboxToken,
                iat: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
              });
              const ping1 = yield* runHttpRoute(handler, {
                method: "POST",
                url: pingUrl,
                token: enrolledA.mailboxToken,
                dpopOverride: singleProof,
              });
              expect(ping1.status).toBe(200);
              const pingReplay = yield* runHttpRoute(handler, {
                method: "POST",
                url: pingUrl,
                token: enrolledA.mailboxToken,
                dpopOverride: singleProof,
              });
              expect(pingReplay.status).toBe(401);
            }).pipe(Effect.provide(services));
          }),
        );

        // Boot 2 (simulated host restart against same SQLite + spool dir): Range resume + idempotent receipt + live revocation!
        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { services, handler } = yield* startMailboxServer(stateDir, { baseUrl });
              yield* Effect.gen(function* () {
                const auth = yield* EnvironmentAuth.EnvironmentAuth;
                const jobsRes = yield* runHttpRoute(handler, {
                  method: "GET",
                  url: `${baseUrl}/api/android-updates/mailbox/jobs`,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                });
                expect(jobsRes.status).toBe(200);
                const jobsJson = (yield* Effect.promise(() => jobsRes.json())) as {
                  readonly jobs: ReadonlyArray<{ readonly jobId: string; readonly sha256: string }>;
                };
                expect(jobsJson.jobs.map((j) => j.jobId)).toEqual([queuedJobId]);

                // Download in two byte ranges and verify full SHA-256 matches!
                const artUrl = `${baseUrl}/api/android-updates/mailbox/jobs/${queuedJobId}/artifact`;
                const firstHalfRes = yield* runHttpRoute(handler, {
                  method: "GET",
                  url: artUrl,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                  headers: { range: "bytes=0-32767" },
                });
                expect(firstHalfRes.status).toBe(206);
                expect(firstHalfRes.headers.get("content-range")).toBe(
                  `bytes 0-32767/${apkBytes.length}`,
                );
                const part1 = Buffer.from(yield* Effect.promise(() => firstHalfRes.arrayBuffer()));

                const restRes = yield* runHttpRoute(handler, {
                  method: "GET",
                  url: artUrl,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                  headers: { range: "bytes=32768-" },
                });
                expect(restRes.status).toBe(206);
                const part2 = Buffer.from(yield* Effect.promise(() => restRes.arrayBuffer()));
                const combined = Buffer.concat([part1, part2]);
                expect(NodeCrypto.createHash("sha256").update(combined).digest("hex")).toBe(apkSha);

                // Out-of-bounds range returns 416.
                const badRangeRes = yield* runHttpRoute(handler, {
                  method: "GET",
                  url: artUrl,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                  headers: { range: `bytes=${apkBytes.length + 10}-` },
                });
                expect(badRangeRes.status).toBe(416);

                // Record notifications_disabled (non-terminal) then staged_notified (terminal) + idempotent duplicate.
                const receiptUrl = `${baseUrl}/api/android-updates/mailbox/jobs/${queuedJobId}/receipt`;
                const nonTermRes = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: receiptUrl,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    receiptId: "rcpt-notif-off",
                    status: "notifications_disabled",
                    detail: { notificationPosted: false },
                  }),
                });
                expect(nonTermRes.status).toBe(200);
                expect(yield* Effect.promise(() => nonTermRes.json())).toMatchObject({
                  state: "notifications_disabled",
                  idempotent: false,
                });

                const termBody = JSON.stringify({
                  receiptId: "rcpt-staged-1",
                  status: "staged_notified",
                  detail: { notificationPosted: true, versionCode: 40 },
                });
                const termRes1 = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: receiptUrl,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                  headers: { "content-type": "application/json" },
                  body: termBody,
                });
                expect(termRes1.status).toBe(200);
                expect(yield* Effect.promise(() => termRes1.json())).toMatchObject({
                  state: "staged_notified",
                  idempotent: false,
                });
                const termRes2 = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: receiptUrl,
                  token: enrolledA.mailboxToken,
                  keyPair: mailboxKeyA,
                  headers: { "content-type": "application/json" },
                  body: termBody,
                });
                expect(termRes2.status).toBe(200);
                expect(yield* Effect.promise(() => termRes2.json())).toMatchObject({
                  state: "staged_notified",
                  idempotent: true,
                });

                const rotatedKey = createDpopKeyPair();
                const rotated =
                  yield* (yield* AndroidUpdateMailbox.AndroidUpdateMailbox).enrollDevice({
                    session: {
                      sessionId: AuthSessionId.make("sess-a"),
                      subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                      method: "dpop-access-token",
                      scopes: AuthStandardClientScopes,
                      proofKeyThumbprint: connectKeyA.thumbprint,
                    },
                    request: {
                      clientId: "t3plus-fold",
                      deviceName: "Fold 8",
                      appVariant: "plus",
                      appVersion: "2.4.0",
                      publicJwk: rotatedKey.publicJwk,
                    },
                  });
                expect(rotated.enrollmentId).not.toBe(enrolledA.enrollmentId);
                const installation = {
                  method: "POST" as const,
                  url: receiptUrl,
                  token: rotated.mailboxToken!,
                  keyPair: rotatedKey,
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    receiptId: "rcpt-installed",
                    status: "imported",
                    detail: {
                      installedLocally: true,
                      packageName: "com.t3tools.t3code",
                      observedVersionCode: 41,
                      versionCode: 41,
                    },
                  }),
                };
                for (const idempotent of [false, true]) {
                  const result = yield* runHttpRoute(handler, installation);
                  expect(yield* Effect.promise(() => result.json())).toMatchObject({
                    state: "imported",
                    idempotent,
                  });
                }

                // Spool file must be deleted after terminal receipt.
                const cfg = yield* ServerConfig.ServerConfig;
                const spoolFile = NodePath.join(
                  cfg.stateDir,
                  "android-update-mailbox",
                  "spool",
                  `${queuedJobId}.bin`,
                );
                expect(NodeFS.existsSync(spoolFile)).toBe(false);

                // Revoking the T3 Connect device immediately invalidates the mailbox token.
                yield* auth.revokeConnectDevice(connectKeyA.thumbprint);
                const afterRevoke = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token: rotated.mailboxToken!,
                  keyPair: rotatedKey,
                });
                expect(afterRevoke.status).toBe(401);
              }).pipe(Effect.provide(services));
            }),
          );
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "enforces spool quotas, supersedes older jobs, deduplicates identical sha256, and revokes on cloud unlink or direct session revoke",
    () =>
      Effect.gen(function* () {
        const stateDir = makeTempDir("t3-mailbox-quota-");
        const baseUrl = "https://fold-host.t3.codes";
        const phoneCalls: Array<
          Parameters<PhoneBridgeBroker.PhoneBridgeBroker["Service"]["invoke"]>[0]
        > = [];
        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { services, handler } = yield* startMailboxServer(stateDir, {
                baseUrl,
                invoke: (input) => {
                  phoneCalls.push(input);
                  return Effect.succeed({});
                },
                quotas: {
                  maxArtifactBytes: 16 * 1024,
                  maxTotalSpoolBytes: 24 * 1024,
                  maxActiveJobsGlobal: 4,
                  maxActiveJobsPerEnrollment: 2,
                },
              });
              yield* Effect.gen(function* () {
                const secrets = yield* ServerSecretStore.ServerSecretStore;
                const pairing = yield* PairingGrantStore.PairingGrantStore;
                const sessions = yield* SessionStore.SessionStore;
                const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;

                const cloudConnectKey = createDpopKeyPair();
                const cloudMailboxKey = createDpopKeyPair();
                yield* secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode("user_elias"));
                yield* pairing.trustConnectDevice(cloudConnectKey.thumbprint, {
                  deviceType: "mobile",
                  os: "Android",
                  label: "Fold 8",
                });

                const cloudEnrolled = yield* mailbox.enrollDevice({
                  session: {
                    sessionId: AuthSessionId.make("sess-cloud"),
                    subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                    method: "dpop-access-token",
                    scopes: AuthStandardClientScopes,
                    proofKeyThumbprint: cloudConnectKey.thumbprint,
                  },
                  request: {
                    clientId: "t3plus-fold",
                    deviceName: "Fold 8",
                    appVariant: "plus",
                    appVersion: "2.4.0",
                    publicJwk: cloudMailboxKey.publicJwk,
                  },
                });

                const releaseDir = NodePath.join(NodeFS.realpathSync(stateDir), "release-producer");
                const artifacts = NodePath.join(releaseDir, "artifacts"),
                  reports = NodePath.join(releaseDir, "releases");
                NodeFS.mkdirSync(artifacts, { recursive: true });
                NodeFS.mkdirSync(reports);
                const manifest = {
                  id: "ota-id",
                  runtimeVersion: "runtime",
                  extra: { expoClient: { android: { package: "local.t3.lite" } } },
                };
                const bytes = storedZip([["manifest.json", Buffer.from(JSON.stringify(manifest))]]);
                const artifactPath = NodePath.join(artifacts, "lite.t3update");
                NodeFS.writeFileSync(artifactPath, bytes);
                const release = {
                  sourceSha: "c".repeat(40),
                  kind: "ota",
                  variant: "lite",
                  package: "local.t3.lite",
                  artifactSha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
                  artifactPath,
                  runtimeVersion: "runtime",
                  updateId: "ota-id",
                  updateCertificate: "a".repeat(64),
                };
                NodeFS.writeFileSync(
                  NodePath.join(reports, release.sourceSha + "-lite.json"),
                  JSON.stringify({ ...release, action: "ota", sizeBytes: bytes.length }),
                );
                const plusBytes = storedZip([
                  [
                    "manifest.json",
                    Buffer.from(JSON.stringify({ ...manifest, id: "plus-ota-id" })),
                  ],
                ]);
                const plusArtifact = NodePath.join(artifacts, "ffffffffff-plus.t3update");
                NodeFS.writeFileSync(plusArtifact, plusBytes);
                const plusRelease = {
                  ...release,
                  sourceSha: "f".repeat(40),
                  variant: "plus",
                  package: "com.t3tools.t3code",
                  artifactSha256: NodeCrypto.createHash("sha256").update(plusBytes).digest("hex"),
                  artifactPath: plusArtifact,
                  updateId: "plus-ota-id",
                  summary: "fix: one; feat: two",
                };
                NodeFS.writeFileSync(
                  NodePath.join(reports, plusRelease.sourceSha + "-plus.json"),
                  JSON.stringify({ ...plusRelease, action: "ota", sizeBytes: plusBytes.length }),
                );
                const inbox = JSON.stringify({
                  version: 1,
                  items: [{ ...release, state: "pushing", attempts: 99 }],
                });
                const inboxWithPlus = JSON.stringify({
                  version: 1,
                  items: [
                    { ...release, state: "pushing", attempts: 99 },
                    { ...plusRelease, state: "queued", attempts: 0 },
                  ],
                });
                NodeFS.writeFileSync(NodePath.join(releaseDir, "delivery-queue.json"), inbox);
                NodeFS.writeFileSync(
                  NodePath.join(releaseDir, "installed.json"),
                  JSON.stringify({
                    lite: {
                      installed: true,
                      runtime: "runtime",
                      updateCertificate: "a".repeat(64),
                      versionCode: 36,
                    },
                    plus: {
                      installed: true,
                      runtime: "runtime",
                      updateCertificate: "a".repeat(64),
                    },
                  }),
                );
                const stuckSnapshot = NodePath.join(
                  (yield* ServerConfig.ServerConfig).stateDir,
                  "android-release-delivery",
                  "snapshots",
                  "00000000-0000-4000-8000-000000000000.apk",
                );
                NodeFS.mkdirSync(stuckSnapshot, { recursive: true });
                yield* Effect.void.pipe(
                  Effect.provide(
                    ReleaseDelivery.layer.pipe(
                      Layer.provide(Layer.mock(ThreadManagementService)({})),
                      Layer.provide(
                        ConfigProvider.layer(
                          ConfigProvider.fromEnv({
                            env: {
                              T3_ANDROID_RELEASE_DELIVERY_CONFIG: NodePath.join(
                                stateDir,
                                "absent-config.json",
                              ),
                            },
                          }),
                        ),
                      ),
                    ),
                  ),
                );
                const sentIds: string[] = [];
                const sentTargets: string[] = [];
                const sentTexts: string[] = [];
                let repairArchived = true;
                let repairDeleted = false;
                let repairMissing = false;
                let acceptAlert = false;
                const workerLayer = ReleaseDelivery.layerWithConfig({
                  releaseDir,
                  clientId: "t3plus-fold",
                  connectProofKeyThumbprint: cloudConnectKey.thumbprint,
                  ownerThread: "intake",
                  repairThread: "repair",
                  java: NodePath.join(stateDir, "missing-java"),
                  apksignerJar: NodePath.join(stateDir, "missing-jar"),
                  alertHours: 1,
                }).pipe(
                  Layer.provide(
                    Layer.mock(ThreadManagementService)({
                      getThreadShell: (id) => {
                        const shell = liveThreadShell(id);
                        if (id === "repair" && repairMissing) return Effect.succeed(null);
                        return Effect.succeed(
                          id === "repair" && (repairArchived || repairDeleted)
                            ? {
                                ...shell,
                                archivedAt: repairArchived ? shell.createdAt : null,
                                deletedAt: repairDeleted ? shell.createdAt : null,
                              }
                            : shell,
                        );
                      },
                      sendToThread: (input) => {
                        sentIds.push(input.commandId);
                        sentTargets.push(input.threadId);
                        sentTexts.push(input.text);
                        return acceptAlert
                          ? Effect.succeed({
                              message: { id: input.messageId },
                              run: { threadId: input.threadId },
                            } as never)
                          : Effect.die("test transport failure");
                      },
                    }),
                  ),
                );
                yield* Effect.gen(function* () {
                  const serverState = (yield* ServerConfig.ServerConfig).stateDir;
                  const worker = yield* ReleaseDelivery.AndroidReleaseDelivery;
                  NodeFS.rmdirSync(stuckSnapshot);
                  const sql = yield* SqlClient.SqlClient;
                  const queueFile = NodePath.join(releaseDir, "delivery-queue.json");
                  const namedOta = NodePath.join(artifacts, "cccccccccc-lite.t3update");
                  NodeFS.writeFileSync(namedOta, bytes);
                  NodeFS.writeFileSync(queueFile, JSON.stringify({ version: 1, items: [] }));
                  const legacy = yield* mailbox.enqueueUpdate({
                    enrollmentId: cloudEnrolled.enrollmentId,
                    localPath: namedOta,
                    artifactKind: "t3update",
                    updateTarget: "lite",
                  });
                  const manualPath = NodePath.join(artifacts, "manual.t3update");
                  NodeFS.writeFileSync(manualPath, "manual update");
                  const manual = yield* mailbox.enqueueUpdate({
                    enrollmentId: cloudEnrolled.enrollmentId,
                    localPath: manualPath,
                    artifactKind: "t3update",
                    updateTarget: "plus",
                  });
                  yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,enrollment_id,client_id,artifact_kind,update_target,file_name,spool_rel_path,size_bytes,sha256,state,attempt_count,max_attempts,created_at,expires_at,updated_at) SELECT 'mismatch-ota',enrollment_id,client_id,artifact_kind,update_target,'dddddddddd-plus.t3update',spool_rel_path,size_bytes,sha256,state,attempt_count,max_attempts,created_at,expires_at,updated_at FROM android_update_mailbox_jobs WHERE job_id=${manual.job.jobId}`;
                  yield* sql`INSERT INTO android_update_mailbox_jobs(job_id,enrollment_id,client_id,artifact_kind,update_target,file_name,spool_rel_path,size_bytes,sha256,state,attempt_count,max_attempts,created_at,expires_at,updated_at) SELECT 'bad-record-ota',enrollment_id,client_id,artifact_kind,update_target,'eeeeeeeeee-plus.t3update',spool_rel_path,size_bytes,sha256,state,attempt_count,max_attempts,created_at,expires_at,updated_at FROM android_update_mailbox_jobs WHERE job_id=${manual.job.jobId}`;
                  NodeFS.writeFileSync(
                    NodePath.join(reports, "d".repeat(40) + "-plus.json"),
                    JSON.stringify({
                      artifactSha256: "0".repeat(64),
                      variant: "plus",
                      action: "ota",
                    }),
                  );
                  NodeFS.writeFileSync(NodePath.join(reports, "e".repeat(40) + "-plus.json"), "{");
                  NodeFS.writeFileSync(
                    NodePath.join(reports, release.sourceSha + "-lite.json"),
                    "{",
                  );
                  NodeFS.writeFileSync(queueFile, inbox);
                  yield* worker.drain();
                  expect(
                    (yield* sql<{
                      revoked_at: string | null;
                    }>`SELECT revoked_at FROM android_update_mailbox_jobs WHERE job_id='mismatch-ota'`)[0]
                      ?.revoked_at,
                  ).toBeNull();
                  expect(
                    (yield* sql<{
                      revoked_at: string | null;
                    }>`SELECT revoked_at FROM android_update_mailbox_jobs WHERE job_id='bad-record-ota'`)[0]
                      ?.revoked_at,
                  ).toBeNull();
                  expect(
                    yield* sql`SELECT id FROM android_release_alert_payload WHERE id='server:android-release-alert:legacy-ota:bad-record-ota:invalid-record'`,
                  ).toHaveLength(1);
                  expect(
                    (yield* sql<{
                      revoked_at: string | null;
                    }>`SELECT revoked_at FROM android_update_mailbox_jobs WHERE job_id=${manual.job.jobId}`)[0]
                      ?.revoked_at,
                  ).toBeNull();
                  yield* mailbox.revokeJob(manual.job.jobId);
                  yield* mailbox.revokeJob("mismatch-ota");
                  yield* mailbox.revokeJob("bad-record-ota");
                  expect(
                    (yield* sql<{
                      revoked_at: string | null;
                    }>`SELECT revoked_at FROM android_update_mailbox_jobs WHERE job_id=${legacy.job.jobId}`)[0]
                      ?.revoked_at,
                  ).not.toBeNull();
                  const heartbeat = JSON.parse(
                    NodeFS.readFileSync(
                      NodePath.join(serverState, "android-release-delivery", "alert-consumer.json"),
                      "utf8",
                    ),
                  );
                  expect(heartbeat.targets).toEqual(["intake"]);
                  yield* sql`INSERT INTO android_release_alert(id,attempt,acked) VALUES('repair-test',0,0)`;
                  yield* sql`INSERT INTO android_release_alert_payload(id,target,body) VALUES('repair-test','repair','Do not message Elias\nRepair instructions\nSHA: example')`;
                  yield* sql`INSERT INTO android_release_alert_owner(id,body) VALUES('repair-test','Owner wording')`;
                  acceptAlert = true;
                  yield* worker.drain();
                  expect(sentTargets.at(-1)).toBe("intake");
                  expect(sentTexts.at(-1)).toBe("Owner wording");
                  expect(
                    yield* sql`SELECT * FROM android_release_alert_payload WHERE id='repair-test'`,
                  ).toHaveLength(0);
                  const alertsDir = NodePath.join(releaseDir, "alerts");
                  NodeFS.mkdirSync(alertsDir, { recursive: true });
                  const envelopeName = "aaaaaaaaaaaa-1-terminal-deadbeef.json";
                  const envelopeId = "server:android-release-alert:build:" + envelopeName;
                  yield* sql`INSERT INTO android_release_alert(id,attempt,acked) VALUES(${envelopeId},0,0)`;
                  yield* sql`INSERT INTO android_release_alert_payload(id,target,body) VALUES(${envelopeId},'repair','stale repair request')`;
                  NodeFS.writeFileSync(
                    NodePath.join(alertsDir, envelopeName),
                    JSON.stringify({ id: envelopeId, target: "intake", text: "Owner warning" }),
                  );
                  repairArchived = false;
                  acceptAlert = false;
                  const beforeRace = sentTargets.length;
                  yield* worker.drain();
                  expect(sentTargets.slice(beforeRace)).not.toContain("repair");
                  expect(
                    (yield* sql<{
                      acked: number;
                    }>`SELECT acked FROM android_release_alert WHERE id=${envelopeId}`)[0]?.acked,
                  ).toBe(0);
                  expect(
                    (yield* sql<{
                      target: string;
                    }>`SELECT target FROM android_release_alert_payload WHERE id=${envelopeId}`)[0]
                      ?.target,
                  ).toBe("intake");
                  acceptAlert = true;
                  yield* worker.drain();
                  expect(
                    (yield* sql<{
                      acked: number;
                    }>`SELECT acked FROM android_release_alert WHERE id=${envelopeId}`)[0]?.acked,
                  ).toBe(1);
                  expect(sentTargets.at(-1)).toBe("intake");
                  NodeFS.unlinkSync(NodePath.join(alertsDir, envelopeName));
                  const countAfterFallback = sentTargets.length;
                  repairArchived = false;
                  repairDeleted = true;
                  yield* worker.drain();
                  expect(
                    JSON.parse(
                      NodeFS.readFileSync(
                        NodePath.join(
                          serverState,
                          "android-release-delivery",
                          "alert-consumer.json",
                        ),
                        "utf8",
                      ),
                    ).targets,
                  ).toEqual(["intake"]);
                  repairDeleted = false;
                  repairMissing = true;
                  yield* sql`INSERT INTO android_release_alert(id,attempt,acked) VALUES('missing-repair-test',0,0)`;
                  yield* sql`INSERT INTO android_release_alert_payload(id,target,body) VALUES('missing-repair-test','repair','Do not message Elias\nRepair instructions\nSHA: example')`;
                  yield* worker.drain();
                  expect(sentTargets.at(-1)).toBe("intake");
                  expect(
                    yield* sql`SELECT * FROM android_release_alert_payload WHERE id='missing-repair-test'`,
                  ).toHaveLength(0);
                  repairMissing = false;
                  yield* worker.drain();
                  expect(sentTargets).toHaveLength(countAfterFallback + 1);
                  acceptAlert = false;
                  const offerApk = Effect.fn("offerApk")(function* (
                    name: string,
                    state: string,
                    runtimeVersion = "other-runtime",
                  ) {
                    const apkOfferPath = NodePath.join(artifacts, name + ".apk");
                    NodeFS.writeFileSync(apkOfferPath, name);
                    const offer = yield* mailbox.enqueueUpdate({
                      enrollmentId: cloudEnrolled.enrollmentId,
                      localPath: apkOfferPath,
                      artifactKind: "apk",
                      updateTarget: "plus",
                    });
                    const item = {
                      sourceSha: "9".repeat(40),
                      artifactPath: apkOfferPath,
                      artifactSha256: offer.job.sha256,
                      variant: "plus",
                      package: "com.t3tools.t3code",
                      kind: "apk",
                      runtimeVersion,
                      updateCertificate: "a".repeat(64),
                    };
                    yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,winner) VALUES(${offer.job.sha256},'plus',130,${offer.job.jobId},${state},0,${JSON.stringify(item)},1)`;
                    return { ...offer.job, item };
                  });
                  const plusIntents = sql`SELECT target,state FROM android_release_intent WHERE target LIKE 'plus%' ORDER BY target`;
                  // A staged APK cannot be revoked, so a newer OTA waits for it instead of retiring it.
                  const stagedApk = yield* offerApk("staged-offer", "offered");
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='staged_notified' WHERE job_id=${stagedApk.jobId}`;
                  NodeFS.writeFileSync(queueFile, inboxWithPlus);
                  yield* worker.drain();
                  expect(yield* plusIntents).toEqual([{ target: "plus", state: "staged" }]);
                  // Once that APK is installed the OTA's base runtime no longer matches, so the OTA is held back.
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='imported',last_receipt_json='{"installedLocally":true,"observedVersionCode":130}' WHERE job_id=${stagedApk.jobId}`;
                  yield* worker.drain();
                  expect(yield* plusIntents).toEqual([
                    { target: "plus", state: "installed" },
                    { target: "plus-ota", state: "pending" },
                  ]);
                  expect(
                    yield* sql`SELECT job_id FROM android_update_mailbox_jobs WHERE sha256=${plusRelease.artifactSha256}`,
                  ).toHaveLength(0);
                  expect(
                    yield* sql`SELECT target FROM android_release_delay WHERE target='plus-ota'`,
                  ).toHaveLength(1);
                  yield* sql`DELETE FROM android_release_intent WHERE target LIKE 'plus%'`;
                  yield* sql`DELETE FROM android_release_observation`;
                  yield* sql`DELETE FROM android_release_delay WHERE target LIKE 'plus%'`;
                  // A receipt that was never confirmed installed cannot vouch for the OTA's base.
                  const receiptsFile = NodePath.join(releaseDir, "installed.json");
                  const goodReceipts = NodeFS.readFileSync(receiptsFile, "utf8");
                  NodeFS.writeFileSync(
                    receiptsFile,
                    JSON.stringify({
                      ...JSON.parse(goodReceipts),
                      plus: {
                        installed: false,
                        runtime: "runtime",
                        updateCertificate: "a".repeat(64),
                      },
                    }),
                  );
                  yield* worker.drain();
                  expect(yield* plusIntents).toEqual([{ target: "plus-ota", state: "pending" }]);
                  yield* sql`DELETE FROM android_release_intent WHERE target LIKE 'plus%'`;
                  // An update for the native part of an APK leaves that offer alone and follows its install.
                  const firstApk = yield* offerApk("first-offer", "offered", "runtime");
                  NodeFS.writeFileSync(
                    receiptsFile,
                    JSON.stringify({
                      ...JSON.parse(goodReceipts),
                      plus: { ...firstApk.item, installed: true, runtime: "old", versionCode: 129 },
                    }),
                  );
                  NodeFS.writeFileSync(
                    queueFile,
                    JSON.stringify({ version: 1, items: [release, firstApk.item, plusRelease] }),
                  );
                  yield* worker.drain();
                  expect(yield* plusIntents).toEqual([{ target: "plus", state: "offered" }]);
                  expect(
                    JSON.parse(
                      NodeFS.readFileSync(
                        NodePath.join(
                          serverState,
                          "android-release-delivery",
                          "alert-consumer.json",
                        ),
                        "utf8",
                      ),
                    ).apks,
                  ).toEqual([firstApk.sha256]);
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='imported',last_receipt_json='{"installedLocally":true,"observedVersionCode":130}' WHERE job_id=${firstApk.jobId}`;
                  yield* worker.drain();
                  expect(yield* plusIntents).toEqual([
                    { target: "plus", state: "installed" },
                    { target: "plus-ota", state: "offered" },
                  ]);
                  // A staged APK with the native part of the installed one does not hold the update back.
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='staged_notified',last_receipt_json=NULL WHERE job_id=${firstApk.jobId}`;
                  yield* sql`UPDATE android_release_intent SET state='staged' WHERE target='plus'`;
                  yield* sql`DELETE FROM android_release_intent WHERE target='plus-ota'`;
                  yield* worker.drain();
                  expect(yield* plusIntents).toEqual([
                    { target: "plus", state: "staged" },
                    { target: "plus-ota", state: "offered" },
                  ]);
                  // Without a record of the install the update waits for that APK, and its own offer stays.
                  NodeFS.writeFileSync(receiptsFile, "{}");
                  yield* sql`DELETE FROM android_release_observation`;
                  yield* worker.drain();
                  expect((yield* plusIntents)[1]).toEqual({ target: "plus-ota", state: "offered" });
                  // An APK that the phone refused does not come, so the wait counts as a delay.
                  yield* sql`UPDATE android_release_intent SET state='failed' WHERE target='plus'`;
                  yield* worker.drain();
                  expect(
                    yield* sql`SELECT target FROM android_release_delay WHERE target LIKE 'plus%'`,
                  ).toEqual([{ target: "plus-ota" }]);
                  NodeFS.writeFileSync(queueFile, inboxWithPlus);
                  NodeFS.writeFileSync(receiptsFile, goodReceipts);
                  yield* sql`DELETE FROM android_release_intent WHERE target LIKE 'plus%'`;
                  yield* sql`DELETE FROM android_release_observation`;
                  yield* sql`DELETE FROM android_release_floor WHERE target='plus'`;
                  yield* sql`DELETE FROM android_release_delay WHERE target LIKE 'plus%'`;
                  // Newest wins across kinds: an unfinished plus APK offer is retired when a newer OTA arrives.
                  const apkOffer = { job: yield* offerApk("superseded-offer", "offered") };
                  yield* worker.drain();
                  expect(
                    yield* sql`SELECT state FROM android_release_intent WHERE target='plus'`,
                  ).toEqual([{ state: "superseded" }]);
                  expect(
                    (yield* sql<{
                      revoked_at: string | null;
                    }>`SELECT revoked_at FROM android_update_mailbox_jobs WHERE job_id=${apkOffer.job.jobId}`)[0]
                      ?.revoked_at,
                  ).not.toBeNull();
                  expect(
                    yield* sql`SELECT i.target,i.state,j.artifact_kind,j.update_target FROM android_release_intent i LEFT JOIN android_update_mailbox_jobs j ON j.job_id=i.job ORDER BY i.target`,
                  ).toEqual([
                    {
                      target: "lite-ota",
                      state: "pending",
                      artifact_kind: null,
                      update_target: null,
                    },
                    {
                      target: "plus",
                      state: "superseded",
                      artifact_kind: null,
                      update_target: null,
                    },
                    {
                      target: "plus-ota",
                      state: "offered",
                      artifact_kind: "t3update",
                      update_target: "plus",
                    },
                  ]);
                  // A stop after the job was published but before the row said so must not strand the release.
                  const [otaJob] = yield* sql<{
                    job: string;
                  }>`SELECT job FROM android_release_intent WHERE target='plus-ota'`;
                  yield* sql`UPDATE android_release_intent SET state='pending' WHERE target='plus-ota'`;
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='imported',terminal_at='2026-12-20T00:00:00.000Z' WHERE job_id=${otaJob!.job}`;
                  const jobsBefore = yield* sql`SELECT job_id FROM android_update_mailbox_jobs`;
                  yield* worker.drain();
                  expect(yield* sql`SELECT job_id FROM android_update_mailbox_jobs`).toHaveLength(
                    jobsBefore.length,
                  );
                  expect(
                    yield* sql`SELECT state,job FROM android_release_intent WHERE target='plus-ota'`,
                  ).toEqual([{ state: "imported", job: otaJob!.job }]);
                  // The phone tells the owner about an update inside the app, so the server does not.
                  yield* worker.drain();
                  expect(phoneCalls.filter((call) => call.method === "notify")).toEqual([]);
                  NodeFS.writeFileSync(queueFile, inbox);
                  yield* sql`DELETE FROM android_release_intent`;
                  const apkPath = NodePath.join(artifacts, "receipt-fixture.apk");
                  NodeFS.writeFileSync(apkPath, "staged");
                  const apk = yield* mailbox.enqueueUpdate({
                    enrollmentId: cloudEnrolled.enrollmentId,
                    localPath: apkPath,
                    artifactKind: "apk",
                    updateTarget: "plus",
                  });
                  const slow = yield* mailbox
                    .enqueueUpdate({
                      enrollmentId: cloudEnrolled.enrollmentId,
                      localPath: apkPath,
                      artifactKind: "apk",
                      updateTarget: "plus",
                      releaseOffer: {
                        clientId: "t3plus-fold",
                        connectProofKeyThumbprint: cloudConnectKey.thumbprint,
                        expectedSha256: apk.job.sha256,
                        beforePublish: () => Effect.never,
                      },
                    })
                    .pipe(Effect.flip);
                  expect(slow.message).toContain("timed out");
                  const staged = {
                    sourceSha: "a".repeat(40),
                    artifactPath: apkPath,
                    artifactSha256: apk.job.sha256,
                    variant: "plus",
                    package: "com.t3tools.t3code",
                    kind: "apk",
                    runtimeVersion: "runtime",
                    updateCertificate: release.updateCertificate,
                  };
                  NodeFS.writeFileSync(
                    queueFile,
                    JSON.stringify({ version: 1, items: [staged, release] }),
                  );
                  // Rows saved by the previous server carry reason/summary; they must still match the producer item.
                  yield* sql`INSERT INTO android_release_intent(digest,target,version,job,state,since,item,winner) VALUES(${staged.artifactSha256},'plus',64,${apk.job.jobId},'offered',${0},${JSON.stringify({ ...staged, reason: "native", summary: "saved by an older server" })},1)`;
                  for (const detail of ['{"error":', '{"error":12}']) {
                    yield* sql`UPDATE android_update_mailbox_jobs SET last_receipt_json=${detail} WHERE job_id=${apk.job.jobId}`;
                    yield* worker.drain();
                    expect(
                      (yield* sql<{
                        state: string;
                      }>`SELECT state FROM android_release_intent WHERE winner=1`)[0]?.state,
                    ).toBe("offered");
                  }
                  const [delay] = yield* sql<{
                    since: number;
                  }>`SELECT MAX(since) AS since FROM android_release_delay`;
                  expect(delay).toBeDefined();
                  const alertClock = yield* TestClock.make();
                  yield* alertClock.setTime(delay!.since + 3_600_001);
                  yield* worker.drain().pipe(Effect.provideService(Clock.Clock, alertClock));
                  expect(sentIds.length).toBeGreaterThan(0);
                  // The plus APK and the lite OTA whose release record never verifies are both overdue.
                  expect(
                    (yield* sql<{
                      id: string;
                    }>`SELECT id FROM android_release_alert_payload WHERE target='intake' ORDER BY id`).map(
                      (row) => row.id.replace(/:\d+$/, ""),
                    ),
                  ).toEqual([
                    "server:android-release-alert:delay:lite-ota",
                    "server:android-release-alert:delay:plus",
                  ]);
                  const missing = {
                    ...staged,
                    sourceSha: "c".repeat(40),
                    artifactSha256: "9".repeat(64),
                  };
                  // An earlier unverified item must not prevent polling the verified APK.
                  NodeFS.writeFileSync(
                    queueFile,
                    JSON.stringify({ version: 1, items: [missing, staged] }),
                  );
                  yield* worker.drain();
                  expect(
                    yield* sql`SELECT since FROM android_release_delay WHERE target='plus'`,
                  ).toHaveLength(1);
                  expect(
                    (yield* sql<{
                      digest: string;
                    }>`SELECT digest FROM android_release_intent WHERE target='plus' AND winner=1`)[0]
                      ?.digest,
                  ).toBe(staged.artifactSha256);
                  for (const terminal of ["failed", "expired"]) {
                    yield* sql`UPDATE android_update_mailbox_jobs SET state=${terminal} WHERE job_id=${apk.job.jobId}`;
                    yield* sql`UPDATE android_release_intent SET state='pending',job='unused-reservation' WHERE winner=1`;
                    yield* worker.drain();
                    expect(
                      (yield* sql<{
                        job: string;
                      }>`SELECT job FROM android_release_intent WHERE winner=1`)[0]?.job,
                    ).toBe("unused-reservation");
                  }
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='queued' WHERE job_id=${apk.job.jobId}`;
                  yield* sql`UPDATE android_release_intent SET state='offered',job=${apk.job.jobId} WHERE winner=1`;
                  const principal = {
                    enrollmentId: cloudEnrolled.enrollmentId,
                    clientId: "t3plus-fold",
                    appVariant: "plus" as const,
                    mailboxProofKeyThumbprint: cloudMailboxKey.thumbprint,
                  };
                  yield* mailbox.recordReceiptForPrincipal(principal, apk.job.jobId, {
                    receiptId: "staged-test",
                    status: "notifications_disabled",
                    detail: { error: "x".repeat(9000), observedVersionCode: 64 },
                  });
                  const [receipt] = yield* sql<{
                    last_receipt_json: string;
                  }>`SELECT last_receipt_json FROM android_update_mailbox_jobs WHERE job_id=${apk.job.jobId}`;
                  expect(JSON.parse(receipt!.last_receipt_json)).toMatchObject({
                    observedVersionCode: 64,
                    error: "x".repeat(1000),
                  });
                  yield* worker.drain();
                  expect(
                    (yield* sql<{
                      state: string;
                    }>`SELECT state FROM android_release_intent WHERE target='plus' AND winner=1`)[0]
                      ?.state,
                  ).toBe("staged");
                  const stagedSince = (yield* sql<{
                    since: number;
                  }>`SELECT since FROM android_release_intent WHERE target='plus' AND winner=1`)[0]!
                    .since;
                  expect(stagedSince).toBeGreaterThan(0);
                  const clock = yield* TestClock.make();
                  yield* clock.setTime(stagedSince + 3_600_001);
                  yield* worker.drain().pipe(Effect.provideService(Clock.Clock, clock));
                  expect(
                    yield* sql`SELECT prior_job FROM android_release_reoffered WHERE prior_job=${apk.job.jobId}`,
                  ).toHaveLength(1);
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='expired' WHERE job_id=${apk.job.jobId}`;
                  yield* sql`UPDATE android_release_intent SET state='offered',job=${apk.job.jobId} WHERE target='plus' AND winner=1`;
                  yield* worker.drain().pipe(Effect.provideService(Clock.Clock, clock));
                  expect(
                    yield* sql`SELECT digest FROM android_release_reoffered WHERE digest=${apk.job.sha256}`,
                  ).toHaveLength(1);
                  const [expiredIntent] = yield* sql<{
                    reason: string;
                  }>`SELECT reason FROM android_release_intent WHERE target='plus' AND winner=1`;
                  expect(expiredIntent?.reason).toBe("notifications_disabled");
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='notifications_disabled' WHERE job_id=${apk.job.jobId}`;
                  // Resume a confirmation offer already staged by the mailbox before the service restarted.
                  yield* sql`UPDATE android_release_reoffered SET revoked=1 WHERE prior_job=${apk.job.jobId}`;
                  yield* sql`UPDATE android_release_intent SET state='staged',job=${apk.job.jobId} WHERE target='plus' AND winner=1`;
                  yield* mailbox.recordReceiptForPrincipal(principal, apk.job.jobId, {
                    receiptId: "apk-installed",
                    status: "already_imported",
                  });
                  yield* worker.drain();
                  expect(
                    JSON.parse(
                      NodeFS.readFileSync(
                        NodePath.join(serverState, "android-release-delivery", "observations.json"),
                        "utf8",
                      ),
                    ).plus,
                  ).toMatchObject({
                    artifactSha256: apk.job.sha256,
                    versionCode: 64,
                    installed: true,
                  });
                  expect(
                    yield* sql`SELECT since FROM android_release_delay WHERE target='plus'`,
                  ).toHaveLength(0);
                  NodeFS.writeFileSync(queueFile, JSON.stringify({ version: 1, items: [missing] }));
                  yield* clock.setTime(stagedSince + 7_200_001);
                  yield* worker.drain().pipe(Effect.provideService(Clock.Clock, clock));
                  const [newDelay] = yield* sql<{
                    since: number;
                  }>`SELECT since FROM android_release_delay WHERE target='plus'`;
                  expect(newDelay?.since).toBeGreaterThan(delay!.since);
                  // Crash image: the switch committed, the old mailbox job is live, and the replacement vanished.
                  yield* sql`UPDATE android_update_mailbox_jobs SET state='queued',revoked_at=NULL WHERE job_id=${apk.job.jobId}`;
                  yield* sql`UPDATE android_release_intent SET winner=0,state='superseded' WHERE target='plus'`;
                  yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item,winner) VALUES('lost','plus','pending',0,${JSON.stringify(staged)},1)`;
                  NodeFS.writeFileSync(queueFile, JSON.stringify({ version: 1, items: [] }));
                  yield* worker.drain();
                  expect(
                    (yield* sql<{
                      state: string;
                    }>`SELECT state FROM android_update_mailbox_jobs WHERE job_id=${apk.job.jobId}`)[0]
                      ?.state,
                  ).toBe("revoked");
                  expect(
                    yield* sql`SELECT * FROM android_release_delay WHERE target='plus'`,
                  ).toHaveLength(0);

                  // Invalid-signer items alert once (retried while unacked) and are not re-checked or re-alerted on subsequent drains.
                  const fakeJava = NodePath.join(stateDir, "missing-java");
                  const fakeJar = NodePath.join(stateDir, "missing-jar");
                  NodeFS.writeFileSync(fakeJava, "");
                  NodeFS.writeFileSync(fakeJar, "");
                  const invalidItem = {
                    ...staged,
                    sourceSha: "f".repeat(40),
                    artifactSha256: "e".repeat(64),
                  };
                  const invalidReportPath = NodePath.join(
                    reports,
                    `${invalidItem.sourceSha}-plus.json`,
                  );
                  NodeFS.writeFileSync(
                    invalidReportPath,
                    JSON.stringify({
                      sourceSha: invalidItem.sourceSha,
                      variant: "plus",
                      package: invalidItem.package,
                      action: "apk",
                      artifactSha256: "0".repeat(64),
                      artifactPath: invalidItem.artifactPath,
                      runtimeVersion: invalidItem.runtimeVersion,
                      updateCertificate: invalidItem.updateCertificate,
                      versionCode: 77,
                    }),
                  );
                  yield* sql`DELETE FROM android_release_alert_payload`;
                  NodeFS.writeFileSync(
                    queueFile,
                    JSON.stringify({ version: 1, items: [invalidItem] }),
                  );
                  const invalidAlertId = `server:android-release-alert:invalid:${invalidItem.package}:${invalidItem.artifactSha256}`;
                  acceptAlert = false;
                  yield* worker.drain();
                  expect(
                    (yield* sql<{
                      state: string;
                    }>`SELECT state FROM android_release_intent WHERE digest=${invalidItem.artifactSha256}`)[0]
                      ?.state,
                  ).toBe("invalid-signer");
                  expect(
                    yield* sql`SELECT id FROM android_release_alert_payload WHERE id=${invalidAlertId}`,
                  ).toHaveLength(1);
                  const sentBeforeInvalidAck = sentIds.length;
                  acceptAlert = true;
                  yield* worker.drain();
                  expect(sentIds).toHaveLength(sentBeforeInvalidAck + 1);
                  expect(
                    (yield* sql<{
                      acked: number;
                    }>`SELECT acked FROM android_release_alert WHERE id=${invalidAlertId}`)[0]
                      ?.acked,
                  ).toBe(1);
                  expect(
                    yield* sql`SELECT id FROM android_release_alert_payload WHERE id=${invalidAlertId}`,
                  ).toHaveLength(0);
                  // Remove the alert row and report file to prove subsequent drains skip already-recorded invalid-signer digests without touching SQLite or disk.
                  yield* sql`DELETE FROM android_release_alert WHERE id=${invalidAlertId}`;
                  NodeFS.unlinkSync(invalidReportPath);
                  yield* worker.drain();
                  expect(sentIds).toHaveLength(sentBeforeInvalidAck + 1);
                  expect(
                    yield* sql`SELECT id FROM android_release_alert WHERE id=${invalidAlertId}`,
                  ).toHaveLength(0);

                  // Atomic writes use unique temp paths rather than colliding on static .tmp filenames.
                  const deliveryStateDir = NodePath.join(serverState, "android-release-delivery");
                  const staticSentinels = [
                    [NodePath.join(deliveryStateDir, "alert-consumer.json.tmp"), "sentinel-hb"],
                    [
                      NodePath.join(deliveryStateDir, "acknowledged-alerts.json.tmp"),
                      "sentinel-ack",
                    ],
                    [NodePath.join(deliveryStateDir, "observations.json.tmp"), "sentinel-obs"],
                  ] as const;
                  for (const [sentinelPath, sentinelValue] of staticSentinels) {
                    NodeFS.writeFileSync(sentinelPath, sentinelValue);
                  }
                  const uniqueTmpEnvelope = "bbbbbbbbbbbb-1-terminal-deadbeef.json";
                  NodeFS.writeFileSync(
                    NodePath.join(alertsDir, uniqueTmpEnvelope),
                    JSON.stringify({
                      id: `server:android-release-alert:build:${uniqueTmpEnvelope}`,
                      target: "intake",
                      text: "Unique temp check",
                    }),
                  );
                  NodeFS.unlinkSync(NodePath.join(deliveryStateDir, "observations.json"));
                  yield* worker.drain();
                  expect(
                    JSON.parse(
                      NodeFS.readFileSync(
                        NodePath.join(deliveryStateDir, "acknowledged-alerts.json"),
                        "utf8",
                      ),
                    ),
                  ).toContain(uniqueTmpEnvelope);
                  expect(
                    JSON.parse(
                      NodeFS.readFileSync(
                        NodePath.join(deliveryStateDir, "observations.json"),
                        "utf8",
                      ),
                    ).plus,
                  ).toMatchObject({ artifactSha256: apk.job.sha256, versionCode: 64 });
                  for (const [sentinelPath, sentinelValue] of staticSentinels) {
                    expect(NodeFS.readFileSync(sentinelPath, "utf8")).toBe(sentinelValue);
                    NodeFS.unlinkSync(sentinelPath);
                  }
                  expect(
                    NodeFS.readdirSync(deliveryStateDir).filter((name) => name.endsWith(".tmp")),
                  ).toEqual([]);
                  NodeFS.unlinkSync(NodePath.join(alertsDir, uniqueTmpEnvelope));
                  NodeFS.unlinkSync(fakeJava);
                  NodeFS.unlinkSync(fakeJar);
                }).pipe(Effect.provide(workerLayer));
                const f1 = NodePath.join(stateDir, "v1.apk");
                const f2 = NodePath.join(stateDir, "v2.apk");
                const fBig = NodePath.join(stateDir, "big.apk");
                const fLiteOta = NodePath.join(stateDir, "lite.t3update");
                NodeFS.writeFileSync(f1, Buffer.alloc(10 * 1024, 1));
                NodeFS.writeFileSync(f2, Buffer.alloc(10 * 1024, 2));
                NodeFS.writeFileSync(fBig, Buffer.alloc(20 * 1024, 3));
                NodeFS.writeFileSync(fLiteOta, Buffer.alloc(8 * 1024, 4));

                // Oversize artifact rejected.
                const bigErr = yield* mailbox
                  .enqueueUpdate({
                    enrollmentId: cloudEnrolled.enrollmentId,
                    localPath: fBig,
                    artifactKind: "apk",
                    updateTarget: "plus",
                  })
                  .pipe(Effect.flip);
                expect(bigErr.message).toMatch(/maximum mailbox size/i);

                // Queue v1, then dedupe v1, then supersede with v2.
                const q1 = yield* mailbox.enqueueUpdate({
                  enrollmentId: cloudEnrolled.enrollmentId,
                  localPath: f1,
                  artifactKind: "apk",
                  updateTarget: "plus",
                });
                const mismatch = yield* mailbox
                  .enqueueUpdate({
                    enrollmentId: cloudEnrolled.enrollmentId,
                    localPath: f2,
                    artifactKind: "apk",
                    updateTarget: "plus",
                    releaseOffer: {
                      expectedSha256: "0".repeat(64),
                      clientId: q1.job.clientId,
                      connectProofKeyThumbprint: cloudConnectKey.thumbprint,
                    },
                  })
                  .pipe(Effect.flip);
                expect(mismatch.message).toContain("digest or enrolled device identity changed");
                const q1Dup = yield* mailbox.enqueueUpdate({
                  enrollmentId: cloudEnrolled.enrollmentId,
                  localPath: f1,
                  artifactKind: "apk",
                  updateTarget: "plus",
                });
                expect(q1Dup.deduplicated).toBe(true);
                expect(q1Dup.job.jobId).toBe(q1.job.jobId);

                const q2 = yield* mailbox.enqueueUpdate({
                  enrollmentId: cloudEnrolled.enrollmentId,
                  localPath: f2,
                  artifactKind: "apk",
                  updateTarget: "plus",
                });
                expect(q2.job.jobId).not.toBe(q1.job.jobId);
                const cfg = yield* ServerConfig.ServerConfig;
                expect(
                  NodeFS.existsSync(
                    NodePath.join(
                      cfg.stateDir,
                      "android-update-mailbox",
                      "spool",
                      `${q1.job.jobId}.bin`,
                    ),
                  ),
                ).toBe(false);
                expect(
                  NodeFS.existsSync(
                    NodePath.join(
                      cfg.stateDir,
                      "android-update-mailbox",
                      "spool",
                      `${q2.job.jobId}.bin`,
                    ),
                  ),
                ).toBe(true);

                // Queue Lite .t3update and mint single-use transfer URL.
                const qLite = yield* mailbox.enqueueUpdate({
                  enrollmentId: cloudEnrolled.enrollmentId,
                  localPath: fLiteOta,
                  artifactKind: "t3update",
                  updateTarget: "lite",
                });
                const liteUrlRes = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/jobs/${qLite.job.jobId}/lite-transfer-url`,
                  token: cloudEnrolled.mailboxToken,
                  keyPair: cloudMailboxKey,
                });
                expect(liteUrlRes.status).toBe(200);
                const liteUrlJson = (yield* Effect.promise(() => liteUrlRes.json())) as {
                  readonly url: string;
                };
                expect(liteUrlJson.url).toContain("/api/android-bridge/file?t=");

                // Cloud unlink immediately revokes cloud-enrolled mailbox on live check!
                yield* secrets.set(CLOUD_LINK_REVOKED, new TextEncoder().encode("true"));
                const afterUnlink = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token: cloudEnrolled.mailboxToken,
                  keyPair: cloudMailboxKey,
                });
                expect(afterUnlink.status).toBe(401);

                // Direct DPoP session revocation immediately cuts off direct-enrolled mailbox!
                const directConnectKey = createDpopKeyPair();
                const directMailboxKey = createDpopKeyPair();
                const directSession = yield* sessions.issue({
                  subject: "one-time-token",
                  method: "dpop-access-token",
                  scopes: AuthStandardClientScopes,
                  proofKeyThumbprint: directConnectKey.thumbprint,
                });
                const directEnrolled = yield* mailbox.enrollDevice({
                  session: {
                    sessionId: directSession.sessionId,
                    subject: "one-time-token",
                    method: "dpop-access-token",
                    scopes: AuthStandardClientScopes,
                    proofKeyThumbprint: directConnectKey.thumbprint,
                  },
                  request: {
                    clientId: "t3plus-lan",
                    deviceName: "Fold LAN",
                    appVariant: "plus",
                    appVersion: "2.4.0",
                    publicJwk: directMailboxKey.publicJwk,
                  },
                });
                const directPingOk = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token: directEnrolled.mailboxToken,
                  keyPair: directMailboxKey,
                });
                expect(directPingOk.status).toBe(200);

                // Explicit revokeJob on an active job revokes it and deletes its spool.
                const directJob = yield* mailbox.enqueueUpdate({
                  enrollmentId: directEnrolled.enrollmentId,
                  localPath: f2,
                  artifactKind: "apk",
                  updateTarget: "plus",
                });
                const directSpool = NodePath.join(
                  cfg.stateDir,
                  "android-update-mailbox",
                  "spool",
                  `${directJob.job.jobId}.bin`,
                );
                expect(NodeFS.existsSync(directSpool)).toBe(true);
                const revoked = yield* mailbox.revokeJob(directJob.job.jobId);
                expect(revoked).toBe(true);
                expect(NodeFS.existsSync(directSpool)).toBe(false);

                yield* sessions.revoke(directSession.sessionId);
                const directPingRevoked = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token: directEnrolled.mailboxToken,
                  keyPair: directMailboxKey,
                });
                expect(directPingRevoked.status).toBe(401);

                // Cloud unlink already revoked q2 and deleted its spool file (I-i).
                expect(
                  NodeFS.existsSync(
                    NodePath.join(
                      cfg.stateDir,
                      "android-update-mailbox",
                      "spool",
                      `${q2.job.jobId}.bin`,
                    ),
                  ),
                ).toBe(false);
                const resolvedAfterRevoke = yield* mailbox.resolveArtifactForPrincipal(
                  {
                    enrollmentId: cloudEnrolled.enrollmentId,
                    clientId: cloudEnrolled.clientId,
                    appVariant: "plus",
                    mailboxProofKeyThumbprint: cloudMailboxKey.thumbprint,
                  },
                  q2.job.jobId,
                );
                expect(Option.isNone(resolvedAfterRevoke)).toBe(true);
              }).pipe(Effect.provide(services));
            }),
          );
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "routes offline android_push_file updates to the mailbox and reports offline enrolled devices in android_devices",
    () =>
      Effect.gen(function* () {
        const stateDir = makeTempDir("t3-mailbox-mcp-");
        const layer = makeMailboxTestLayer(stateDir, { baseUrl: "https://fold-host.t3.codes" });
        try {
          yield* Effect.gen(function* () {
            yield* runMigrations();
            const secrets = yield* ServerSecretStore.ServerSecretStore;
            const pairing = yield* PairingGrantStore.PairingGrantStore;
            const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;

            const connectKey = createDpopKeyPair();
            const mailboxKey = createDpopKeyPair();
            yield* secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode("user_elias"));
            yield* pairing.trustConnectDevice(connectKey.thumbprint, {
              deviceType: "mobile",
              os: "Android",
              label: "Fold 8",
            });

            const enrolled = yield* mailbox.enrollDevice({
              session: {
                sessionId: AuthSessionId.make("sess-mcp"),
                subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                method: "dpop-access-token",
                scopes: AuthStandardClientScopes,
                proofKeyThumbprint: connectKey.thumbprint,
              },
              request: {
                clientId: "t3plus-fold-offline",
                deviceName: "Fold 8",
                appVariant: "plus",
                appVersion: "2.4.0",
                publicJwk: mailboxKey.publicJwk,
              },
            });

            const apkPath = NodePath.join(stateDir, "T3Code-plus.apk");
            const liteApkPath = NodePath.join(stateDir, "T3-Lite.apk");
            const otaPath = NodePath.join(stateDir, "T3Code-lite.t3update");
            NodeFS.writeFileSync(apkPath, fakeApk("com.t3tools.t3code", ["local.t3.lite"]));
            NodeFS.writeFileSync(liteApkPath, fakeApk("local.t3.lite", ["com.t3tools.t3code"]));
            NodeFS.writeFileSync(otaPath, NodeCrypto.randomBytes(6 * 1024));

            // Offline device appears in android_devices with source: "mailbox".
            const beforeDevices = yield* listAndroidDevicesWithMailbox();
            expect(beforeDevices.devices).toEqual([
              expect.objectContaining({
                clientId: "t3plus-fold-offline",
                source: "mailbox",
                enrollmentId: enrolled.enrollmentId,
                mailboxEnrolled: true,
                pendingUpdateCount: 0,
              }),
            ]);

            // android_push_file auto-queues .apk and Lite .t3update when phone is offline.
            // The APK target comes from its package, so a Lite APK is not superseded by a Plus APK.
            const liteApkPush = yield* pushAndroidFileOrQueueMailbox({
              clientId: "t3plus-fold-offline",
              localPath: liteApkPath,
            });
            expect(liteApkPush).toMatchObject({
              queued: true,
              artifactKind: "apk",
              target: "lite",
            });

            const apkPush = yield* pushAndroidFileOrQueueMailbox({
              clientId: "t3plus-fold-offline",
              localPath: apkPath,
            });
            expect(apkPush).toMatchObject({
              queued: true,
              enrollmentId: enrolled.enrollmentId,
              clientId: "t3plus-fold-offline",
              artifactKind: "apk",
              target: "plus",
            });

            const liteOtaPush = yield* pushAndroidFileOrQueueMailbox({
              clientId: "t3plus-fold-offline",
              localPath: otaPath,
              updateTarget: "lite",
            });
            expect(liteOtaPush).toMatchObject({
              queued: true,
              enrollmentId: enrolled.enrollmentId,
              clientId: "t3plus-fold-offline",
              artifactKind: "t3update",
              target: "lite",
            });

            const afterDevices = yield* listAndroidDevicesWithMailbox();
            expect(afterDevices.devices[0]?.pendingUpdateCount).toBe(3);

            const mismatchedTarget = yield* pushAndroidFileOrQueueMailbox({
              clientId: "t3plus-fold-offline",
              localPath: liteApkPath,
              updateTarget: "plus",
            }).pipe(Effect.flip);
            expect(mismatchedTarget.message).toMatch(/installs T3 Lite/);

            const notAnApk = NodePath.join(stateDir, "random.apk");
            NodeFS.writeFileSync(notAnApk, NodeCrypto.randomBytes(2 * 1024));
            const unreadable = yield* pushAndroidFileOrQueueMailbox({
              clientId: "t3plus-fold-offline",
              localPath: notAnApk,
            }).pipe(Effect.flip);
            expect(unreadable.message).toMatch(/Could not read the APK/);

            // Explicit install: false on an APK does NOT route to the update mailbox.
            const nonInstallPush = yield* pushAndroidFileOrQueueMailbox({
              clientId: "t3plus-fold-offline",
              localPath: apkPath,
              install: false,
            }).pipe(Effect.flip);
            expect(String(nonInstallPush)).toMatch(/not connected|no phone/i);

            // Revoking an enrollment immediately revokes its pending jobs and deletes their spool files (I-i).
            if (!("jobId" in apkPush)) {
              throw new Error("Expected queued mailbox job result");
            }
            const cfg = yield* ServerConfig.ServerConfig;
            const jobSpoolPath = NodePath.join(
              cfg.stateDir,
              "android-update-mailbox",
              "spool",
              `${apkPush.jobId}.bin`,
            );
            expect(NodeFS.existsSync(jobSpoolPath)).toBe(true);
            const revokedCount = yield* mailbox.revokeEnrollments(
              { enrollmentId: enrolled.enrollmentId },
              { scopes: AuthStandardClientScopes },
            );
            expect(revokedCount).toBe(1);
            expect(NodeFS.existsSync(jobSpoolPath)).toBe(false);
          }).pipe(Effect.provide(layer));
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );

  it.live("releases an enrolled clientId only to its own device or an access manager", () =>
    Effect.gen(function* () {
      const stateDir = makeTempDir("t3-mailbox-binding-");
      const layer = makeMailboxTestLayer(stateDir, { baseUrl: "https://fold-host.t3.codes" });
      try {
        yield* Effect.gen(function* () {
          const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
          const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
          const phoneKey = createDpopKeyPair();
          const enroll = mailbox.enrollDevice({
            session: {
              sessionId: AuthSessionId.make("sess-phone"),
              subject: "one-time-token",
              method: "dpop-access-token",
              scopes: AuthStandardClientScopes,
              proofKeyThumbprint: phoneKey.thumbprint,
            },
            request: {
              clientId: "t3plus-bound",
              deviceName: "Fold 8",
              appVariant: "plus",
              appVersion: "2.4.0",
              publicJwk: createDpopKeyPair().publicJwk,
            },
          });
          const claim = (session: PhoneBridgeBroker.PhoneBridgeSession) =>
            broker
              .connect(
                {
                  clientId: "t3plus-bound",
                  deviceName: "Fold 8",
                  appVariant: "plus",
                  platform: "android",
                  appVersion: "2.4.0",
                },
                session,
              )
              .pipe(Stream.runHead);
          const operateOnly = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
          const operator = {
            scopes: operateOnly,
            proofKeyThumbprint: createDpopKeyPair().thumbprint,
          };

          const enrolled = yield* enroll;
          expect(yield* mailbox.revokeEnrollments({ clientId: "t3plus-bound" }, operator)).toBe(0);
          expect(
            yield* mailbox.revokeEnrollments({ enrollmentId: enrolled.enrollmentId }, operator),
          ).toBe(0);
          const refused = yield* claim({ sessionId: "sess-operator", ...operator }).pipe(
            Effect.flip,
          );
          expect(refused.message).toMatch(/by another device key/);

          // The phone lets go of its own clientId when it turns background updates off.
          const phone = { scopes: operateOnly, proofKeyThumbprint: phoneKey.thumbprint };
          expect(yield* mailbox.revokeEnrollments({ clientId: "t3plus-bound" }, phone)).toBe(1);
          expect(Option.isSome(yield* claim({ sessionId: "sess-operator" }))).toBe(true);

          yield* enroll;
          expect(
            yield* mailbox.revokeEnrollments(
              { clientId: "t3plus-bound" },
              { scopes: AuthStandardClientScopes },
            ),
          ).toBe(1);
          expect(Option.isSome(yield* claim({ sessionId: "sess-operator" }))).toBe(true);
        }).pipe(Effect.provide(layer));
      } finally {
        NodeFS.rmSync(stateDir, { recursive: true, force: true });
      }
    }),
  );

  it.live(
    "returns 503 without revoking on transient trust-check or replay-store errors and preserves spool on sweep DB errors",
    () =>
      Effect.gen(function* () {
        const stateDir = makeTempDir("t3-mailbox-resilience-");
        const baseUrl = "https://fold-host.t3.codes";
        let failSecretReads = false;
        let failReplayWrites = false;
        let failNonTerminalList = false;

        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const dbPath = NodePath.join(stateDir, "statev2.sqlite");
              const sqliteLayer = NodeSqliteClient.layer({ filename: dbPath });
              const migratedSqliteLayer = Layer.effectDiscard(runMigrations()).pipe(
                Layer.provideMerge(sqliteLayer),
              );
              const configLayer = ServerConfig.layerTest(stateDir, stateDir);
              const baseSecretsLayer = ServerSecretStore.layer.pipe(
                Layer.provide(configLayer),
                Layer.provide(NodeServices.layer),
              );
              const secretsLayer = Layer.effect(
                ServerSecretStore.ServerSecretStore,
                Effect.gen(function* () {
                  const live = yield* ServerSecretStore.ServerSecretStore;
                  return {
                    ...live,
                    get: (name) =>
                      failSecretReads && name === CLOUD_LINKED_USER_ID
                        ? Effect.fail(
                            new ServerSecretStore.SecretStoreReadError({
                              resource: name,
                              cause: new Error("transient secret io error"),
                            }),
                          )
                        : live.get(name),
                    create: (name, value) =>
                      failReplayWrites
                        ? Effect.fail(
                            new ServerSecretStore.SecretStorePersistError({
                              resource: name,
                              cause: new Error("transient replay store error"),
                            }),
                          )
                        : live.create(name, value),
                  };
                }),
              ).pipe(Layer.provide(baseSecretsLayer));

              const baseRepoLayer = AndroidUpdateMailboxRepository.layer.pipe(
                Layer.provide(migratedSqliteLayer),
              );
              const repoLayer = Layer.effect(
                AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository,
                Effect.gen(function* () {
                  const live = yield* AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository;
                  return {
                    ...live,
                    listAllNonTerminalJobs: () =>
                      failNonTerminalList
                        ? Effect.fail({
                            _tag: "PersistenceSqlError" as const,
                            operation: "listAllNonTerminalJobs",
                            detail: "simulated SQLITE_BUSY",
                          } as never)
                        : live.listAllNonTerminalJobs(),
                  };
                }),
              ).pipe(Layer.provide(baseRepoLayer));

              const envLayer = ServerEnvironment.layerIdentity.pipe(
                Layer.provide(secretsLayer),
                Layer.provide(configLayer),
                Layer.provide(NodeServices.layer),
              );
              const policyLayer = ManagedPolicy.layer.pipe(
                Layer.provide(configLayer),
                Layer.provide(NodeServices.layer),
              );
              const authLayer = EnvironmentAuth.layer.pipe(
                Layer.provideMerge(repoLayer),
                Layer.provideMerge(migratedSqliteLayer),
                Layer.provide(envLayer),
                Layer.provide(secretsLayer),
                Layer.provide(policyLayer),
                Layer.provide(configLayer),
                Layer.provide(EffectNodeCrypto.layer),
                Layer.provide(NodeServices.layer),
              );
              const brokerLayer = Layer.effect(
                PhoneBridgeBroker.PhoneBridgeBroker,
                Effect.gen(function* () {
                  const live = yield* PhoneBridgeBroker.PhoneBridgeBroker;
                  return {
                    ...live,
                    resolveReachableBaseUrl: Effect.succeedSome(baseUrl),
                  };
                }),
              ).pipe(
                Layer.provide(
                  PhoneBridgeBroker.layer.pipe(
                    Layer.provide(repoLayer),
                    Layer.provide(EffectNodeCrypto.layer),
                  ),
                ),
              );

              const fullLayer = AndroidUpdateMailbox.layer.pipe(
                Layer.provideMerge(repoLayer),
                Layer.provideMerge(brokerLayer),
                Layer.provideMerge(authLayer),
                Layer.provideMerge(envLayer),
                Layer.provideMerge(secretsLayer),
                Layer.provideMerge(policyLayer),
                Layer.provideMerge(configLayer),
                Layer.provideMerge(EffectNodeCrypto.layer),
                Layer.provideMerge(NodeServices.layer),
              );
              const services = yield* Layer.build(fullLayer);
              const routes = AndroidUpdateMailboxHttp.layer.pipe(
                Layer.provideMerge(Layer.succeedContext(services)),
                Layer.provideMerge(HttpPlatform.layer),
                Layer.provideMerge(Etag.layerWeak),
                Layer.provideMerge(NodeServices.layer),
              );
              const { handler, dispose } = HttpRouter.toWebHandler(routes);
              yield* Effect.addFinalizer(() => Effect.promise(dispose));

              yield* Effect.gen(function* () {
                const secrets = yield* ServerSecretStore.ServerSecretStore;
                const pairing = yield* PairingGrantStore.PairingGrantStore;
                const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;

                const connectKey = createDpopKeyPair();
                const mailboxKey = createDpopKeyPair();
                yield* secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode("user_elias"));
                yield* pairing.trustConnectDevice(connectKey.thumbprint, {
                  deviceType: "mobile",
                  os: "Android",
                  label: "Fold 8",
                });

                const enrolled = yield* mailbox.enrollDevice({
                  session: {
                    sessionId: AuthSessionId.make("sess-res"),
                    subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                    method: "dpop-access-token",
                    scopes: AuthStandardClientScopes,
                    proofKeyThumbprint: connectKey.thumbprint,
                  },
                  request: {
                    clientId: "t3plus-resilience",
                    deviceName: "Fold 8",
                    appVariant: "plus",
                    appVersion: "2.4.0",
                    publicJwk: mailboxKey.publicJwk,
                  },
                });
                const token = enrolled.mailboxToken!;

                const apkPath = NodePath.join(stateDir, "T3Code-res.apk");
                NodeFS.writeFileSync(apkPath, NodeCrypto.randomBytes(4 * 1024));
                const queued = yield* mailbox.enqueueUpdate({
                  enrollmentId: enrolled.enrollmentId,
                  localPath: apkPath,
                  artifactKind: "apk",
                  updateTarget: "plus",
                });
                const cfg = yield* ServerConfig.ServerConfig;
                const spoolFile = NodePath.join(
                  cfg.stateDir,
                  "android-update-mailbox",
                  "spool",
                  `${queued.job.jobId}.bin`,
                );
                expect(NodeFS.existsSync(spoolFile)).toBe(true);

                // I-a: transient secret-store read error returns 503 and does NOT revoke enrollment.
                failSecretReads = true;
                const res503Secret = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token,
                  keyPair: mailboxKey,
                });
                expect(res503Secret.status).toBe(503);
                failSecretReads = false;

                // I-b: transient DPoP replay-store write error returns 503 (not 401).
                failReplayWrites = true;
                const res503Replay = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token,
                  keyPair: mailboxKey,
                });
                expect(res503Replay.status).toBe(503);
                failReplayWrites = false;

                // Once transient errors clear, enrollment is still active and ping returns 200!
                const resRecovered = yield* runHttpRoute(handler, {
                  method: "POST",
                  url: `${baseUrl}/api/android-updates/mailbox/ping`,
                  token,
                  keyPair: mailboxKey,
                });
                expect(resRecovered.status).toBe(200);

                // I-c: transient DB error during orphan sweep must NOT unlink valid spool files.
                failNonTerminalList = true;
                yield* mailbox.sweepExpiredAndOrphans;
                failNonTerminalList = false;
                expect(NodeFS.existsSync(spoolFile)).toBe(true);
              }).pipe(Effect.provide(services));
            }),
          );
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "GET /api/android-updates/mailbox/build-status gates by auth and configured clientId",
    () =>
      Effect.gen(function* () {
        const stateDir = makeTempDir("t3-build-status-");
        const baseUrl = "https://relay.example.test";
        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const releaseDir = NodePath.join(stateDir, "release-dir");
              NodeFS.mkdirSync(releaseDir, { recursive: true });
              const baseServices = yield* Layer.build(makeMailboxTestLayer(stateDir, { baseUrl }));
              const connectKey = createDpopKeyPair();
              const mailboxKey = createDpopKeyPair();
              const otherKey = createDpopKeyPair();
              const otherMailboxKey = createDpopKeyPair();

              const enrolled = yield* Effect.gen(function* () {
                const secrets = yield* ServerSecretStore.ServerSecretStore;
                const pairing = yield* PairingGrantStore.PairingGrantStore;
                const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
                yield* secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode("user_elias"));
                yield* pairing.trustConnectDevice(connectKey.thumbprint, {
                  deviceType: "mobile",
                  os: "Android",
                  label: "Fold 8",
                });
                yield* pairing.trustConnectDevice(otherKey.thumbprint, {
                  deviceType: "mobile",
                  os: "Android",
                  label: "Other Phone",
                });
                const fold = yield* mailbox.enrollDevice({
                  session: {
                    sessionId: AuthSessionId.make("sess-fold"),
                    subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                    method: "dpop-access-token",
                    scopes: AuthStandardClientScopes,
                    proofKeyThumbprint: connectKey.thumbprint,
                  },
                  request: {
                    clientId: "t3plus-fold",
                    deviceName: "Fold 8",
                    appVariant: "plus",
                    appVersion: "2.6.0",
                    publicJwk: mailboxKey.publicJwk,
                  },
                });
                const other = yield* mailbox.enrollDevice({
                  session: {
                    sessionId: AuthSessionId.make("sess-other"),
                    subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
                    method: "dpop-access-token",
                    scopes: AuthStandardClientScopes,
                    proofKeyThumbprint: otherKey.thumbprint,
                  },
                  request: {
                    clientId: "t3plus-other",
                    deviceName: "Other Phone",
                    appVariant: "plus",
                    appVersion: "2.6.0",
                    publicJwk: otherMailboxKey.publicJwk,
                  },
                });
                return { fold, other };
              }).pipe(Effect.provide(baseServices));

              const deliveryLayer = ReleaseDelivery.layerWithConfig({
                releaseDir,
                clientId: "t3plus-fold",
                connectProofKeyThumbprint: connectKey.thumbprint,
                ownerThread: "intake",
                java: NodePath.join(stateDir, "java"),
                apksignerJar: NodePath.join(stateDir, "apksigner.jar"),
                alertHours: 4,
              }).pipe(
                Layer.provide(Layer.mock(ThreadManagementService)({})),
                Layer.provide(Layer.succeedContext(baseServices)),
              );
              const routes = AndroidUpdateMailboxHttp.layer.pipe(
                Layer.provideMerge(deliveryLayer),
                Layer.provideMerge(Layer.succeedContext(baseServices)),
                Layer.provideMerge(HttpPlatform.layer),
                Layer.provideMerge(Etag.layerWeak),
                Layer.provideMerge(NodeServices.layer),
              );
              const { handler, dispose } = HttpRouter.toWebHandler(routes);
              yield* Effect.addFinalizer(() => Effect.promise(dispose));

              const sha = "c".repeat(40);
              const nowMs = yield* Clock.currentTimeMillis;
              NodeFS.writeFileSync(
                NodePath.join(releaseDir, "build-progress.json"),
                JSON.stringify({
                  version: 1,
                  state: "running",
                  sourceSha: sha,
                  commitSubject: "feat: monitor",
                  pid: process.pid,
                  stage: "planner",
                  startedAt: nowMs - 10_000,
                  updatedAt: nowMs,
                  jobs: [],
                }),
              );

              // Unauthenticated call is rejected with 401.
              const unauth = yield* runHttpRoute(handler, {
                method: "GET",
                url: `${baseUrl}/api/android-updates/mailbox/build-status`,
              });
              expect(unauth.status).toBe(401);

              // Configured device receives live build status.
              const okRes = yield* runHttpRoute(handler, {
                method: "GET",
                url: `${baseUrl}/api/android-updates/mailbox/build-status`,
                token: enrolled.fold.mailboxToken!,
                keyPair: mailboxKey,
              });
              expect(okRes.status).toBe(200);
              const okJson = (yield* Effect.promise(() => okRes.json())) as {
                configured: boolean;
                pendingCount: number;
                build: { state: string; stage: string; shortSha: string } | null;
              };
              expect(okJson.configured).toBe(true);
              expect(okJson.pendingCount).toBe(0);
              expect(okJson.build).toMatchObject({
                state: "building",
                stage: "planner",
                shortSha: sha.slice(0, 10),
              });

              // A different enrolled clientId does NOT receive personal release build status.
              const otherRes = yield* runHttpRoute(handler, {
                method: "GET",
                url: `${baseUrl}/api/android-updates/mailbox/build-status`,
                token: enrolled.other.mailboxToken!,
                keyPair: otherMailboxKey,
              });
              expect(otherRes.status).toBe(200);
              const otherJson = (yield* Effect.promise(() => otherRes.json())) as {
                configured: boolean;
                build: unknown;
              };
              expect(otherJson.configured).toBe(false);
              expect(otherJson.build).toBeNull();
            }),
          );
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );
});
