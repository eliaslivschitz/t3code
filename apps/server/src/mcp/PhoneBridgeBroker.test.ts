// oxlint-disable effecttsgo/node-builtin-import -- Builds temporary file and door fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { type PhoneBridgeRequestEvent, PhoneBridgeError } from "@t3tools/contracts/phoneBridge";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as AndroidUpdateMailboxRepository from "../persistence/AndroidUpdateMailboxRepository.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PhoneBridgeBroker from "./PhoneBridgeBroker.ts";

const testLayer = PhoneBridgeBroker.layer.pipe(
  Layer.provideMerge(AndroidUpdateMailboxRepository.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);
const PHONE_SESSION = "session:phone";

const tempDir = () =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-phone-bridge-"))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );

describe("PhoneBridgeBroker", () => {
  it.effect("lists connected Android phones and round-trips requests over the stream", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const connected = yield* Deferred.make<void>();
      const seen: Array<{ readonly method: string; readonly params?: unknown }> = [];

      const streamFiber = yield* broker
        .connect(
          {
            clientId: "mobile-pixel-test",
            deviceName: "Pixel 9",
            appVariant: "plus",
            platform: "android",
            appVersion: "2.4.0",
            capabilities: ["status", "location", "deviceAction"],
          },
          { sessionId: PHONE_SESSION },
        )
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Deferred.succeed(connected, undefined).pipe(Effect.asVoid);
            }
            seen.push({ method: event.method, params: event.params });
            return broker.respond(
              {
                requestId: event.requestId,
                ok: true,
                result: { echoed: event.method, battery: 88 },
              },
              PHONE_SESSION,
            );
          }),
          Effect.forkChild,
        );

      yield* Deferred.await(connected);

      const devices = yield* broker.listDevices;
      expect(
        devices.some((d) => d.clientId === "mobile-pixel-test" && d.deviceName === "Pixel 9"),
      ).toBe(true);

      const unsupported = yield* broker
        .invoke({
          clientId: "mobile-pixel-test",
          method: "importExpoUpdate",
        })
        .pipe(Effect.asVoid, Effect.flip);
      expect(unsupported.message).toMatch(/upgrade the T3Code\+ APK/i);

      const response = yield* broker.invoke({
        clientId: "mobile-pixel-test",
        method: "status",
        params: { verbose: true },
      });
      expect(response).toEqual({ echoed: "status", battery: 88 });
      expect(seen).toEqual([{ method: "status", params: { verbose: true } }]);

      yield* Fiber.interrupt(streamFiber);

      const afterDisconnect = yield* broker.listDevices;
      expect(afterDisconnect.some((d) => d.clientId === "mobile-pixel-test")).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("hands the phone the caller who is driving a request and why", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const connected = yield* Deferred.make<void>();
      const received = yield* Deferred.make<PhoneBridgeRequestEvent>();
      const streamFiber = yield* broker
        .connect(
          {
            clientId: "mobile-caller",
            deviceName: "Caller phone",
            appVariant: "plus",
            platform: "android",
            appVersion: "2.4.0",
          },
          { sessionId: PHONE_SESSION },
        )
        .pipe(
          Stream.runForEach((event) =>
            event._tag === "connected"
              ? Deferred.succeed(connected, undefined).pipe(Effect.asVoid)
              : Deferred.succeed(received, event).pipe(Effect.asVoid),
          ),
          Effect.forkChild,
        );
      yield* Deferred.await(connected);

      const caller = {
        threadTitle: "Fix the build",
        provider: "codex",
        model: "gpt-5",
        subagent: true,
        reason: "Open the settings page",
      };
      const call = yield* broker
        .invoke({ clientId: "mobile-caller", method: "screenAction", caller })
        .pipe(Effect.forkChild);
      const event = yield* Deferred.await(received);
      expect(event).toMatchObject({ method: "screenAction", caller });
      yield* broker.respond({ requestId: event.requestId, ok: true, result: {} }, PHONE_SESSION);
      yield* Fiber.join(call);

      yield* Fiber.interrupt(streamFiber);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("propagates bridge errors back to the caller", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const connected = yield* Deferred.make<void>();

      const streamFiber = yield* broker
        .connect(
          {
            clientId: "mobile-err-test",
            deviceName: "Galaxy S24",
            appVariant: "plus",
            platform: "android",
            appVersion: "2.4.0",
          },
          { sessionId: PHONE_SESSION },
        )
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Deferred.succeed(connected, undefined).pipe(Effect.asVoid);
            }
            return broker.respond(
              {
                requestId: event.requestId,
                ok: false,
                error: "Permission denied by user",
              },
              PHONE_SESSION,
            );
          }),
          Effect.forkChild,
        );

      yield* Deferred.await(connected);

      const exit = yield* broker
        .invoke({ clientId: "mobile-err-test", method: "location" })
        .pipe(Effect.asVoid, Effect.flip);
      expect(exit._tag).toBe("PhoneBridgeError");
      expect(exit.code).toBe("bridge_error");
      expect(exit.message).toBe("Permission denied by user");

      yield* Fiber.interrupt(streamFiber);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("imports both signed targets privately and revokes every acquired offer", () =>
    Effect.gen(function* () {
      const live = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const calls: Array<PhoneBridgeBroker.PhoneBridgeInvokeInput> = [];
      const revoked: string[] = [];
      let offers = 0;
      let rejected = false;
      const push = (input: Parameters<typeof PhoneBridgeBroker.pushFile>[0]) =>
        PhoneBridgeBroker.pushFile(input).pipe(
          Effect.provideService(PhoneBridgeBroker.PhoneBridgeBroker, {
            ...live,
            resolveReachableBaseUrl: Effect.succeedSome("https://fixture.invalid"),
            offerFile: (localPath) =>
              Effect.sync(() => ({
                token: String(++offers),
                localPath,
                fileName: localPath,
                size: 10,
                sha256: "a".repeat(64),
                expiresAt: 999,
              })),
            revokeFileOffer: (token) =>
              Effect.sync(() => {
                revoked.push(token);
              }),
            invoke: (call) =>
              Effect.gen(function* () {
                calls.push(call);
                if (rejected)
                  return yield* new PhoneBridgeError({
                    code: "bridge_error",
                    message: "Wrong runtime",
                  });
                return call.method === "importExpoUpdate" ? "imported" : { ok: true };
              }),
          }),
        );
      const args = { localPath: "release.T3UPDATE", clientId: "fixture-plus" };
      for (const invalid of [
        { phonePath: "/sdcard/Download/update" },
        { phonePath: "" },
        { install: false },
        { install: true },
      ]) {
        expect((yield* push({ ...args, ...invalid }).pipe(Effect.flip)).message).toContain(
          "Omit phonePath and install",
        );
      }
      expect(offers).toBe(0);
      for (const target of ["plus", "lite"] as const) {
        const result = yield* push(target === "plus" ? args : { ...args, updateTarget: target });
        expect(result).toEqual({ target, status: "imported", size: 10, sha256: "a".repeat(64) });
        expect(calls.at(-1)).toMatchObject({
          method: "importExpoUpdate",
          clientId: args.clientId,
          params: {
            target,
            url: `https://fixture.invalid/api/android-bridge/file?t=${offers}`,
            size: 10,
            sha256: "a".repeat(64),
          },
        });
      }
      rejected = true;
      expect((yield* push(args).pipe(Effect.flip)).message).toBe("Wrong runtime");
      expect(calls.map((call) => call.method)).toEqual(Array(3).fill("importExpoUpdate"));
      rejected = false;
      expect(
        (yield* push({ localPath: "notes.txt", updateTarget: "lite" }).pipe(Effect.flip)).message,
      ).toBe("updateTarget applies only to a .t3update file.");
      expect(yield* push({ localPath: "notes.txt" })).toMatchObject({
        phonePath: "/sdcard/Download/notes.txt",
        downloadResult: { ok: true },
      });
      expect(
        yield* push({ localPath: "app.apk", phonePath: "cache:/test.apk", install: true }),
      ).toMatchObject({
        phonePath: "cache:/test.apk",
        installResult: { ok: true },
      });
      expect(calls.slice(3).map((call) => [call.method, call.params?.path])).toEqual([
        ["files", "/sdcard/Download/notes.txt"],
        ["files", "cache:/test.apk"],
        ["installApk", "cache:/test.apk"],
      ]);
      expect(revoked).toEqual(["1", "2", "3", "4", "5"]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("tells an old Plus bridge to upgrade instead of sending the archive", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const [fs, os, path] = yield* Effect.promise(() =>
        Promise.all([import("node:fs"), import("node:os"), import("node:path")]),
      );
      const random = yield* SecureRandom.SecureRandom.pipe(Effect.provide(NodeCrypto.layer));
      const file = path.join(os.tmpdir(), `t3-${yield* random.uuidV4()}.t3update`);
      fs.writeFileSync(file, "archive");
      const seen: string[] = [];
      const connected = yield* Deferred.make<void>();
      const fiber = yield* broker
        .connect(
          {
            clientId: "old-plus",
            deviceName: "Old Plus",
            appVariant: "plus",
            platform: "android",
            appVersion: "1.0.0",
            capabilities: ["files", "installApk"],
          },
          { sessionId: PHONE_SESSION },
        )
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Deferred.succeed(connected, undefined).pipe(Effect.asVoid);
            }
            seen.push(event.method);
            return broker.respond(
              { requestId: event.requestId, ok: true, result: {} },
              PHONE_SESSION,
            );
          }),
          Effect.forkChild,
        );
      yield* Deferred.await(connected);
      const error = yield* PhoneBridgeBroker.pushFile({
        localPath: file,
        clientId: "old-plus",
      }).pipe(Effect.flip);
      expect(error.message).toMatch(/Upgrade the T3Code\+ APK/);
      expect(seen).toEqual([]);
      yield* Fiber.interrupt(fiber);
      fs.rmSync(file);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("offers a one-shot file token and revokes or consumes it cleanly", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const offer = yield* broker.offerFile(import.meta.filename);
      expect(offer.size).toBeGreaterThan(0);
      expect(offer.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(offer.fileName).toBe("PhoneBridgeBroker.test.ts");

      const firstConsume = yield* broker.consumeFileOffer(offer.token);
      expect(Option.isSome(firstConsume)).toBe(true);
      const secondConsume = yield* broker.consumeFileOffer(offer.token);
      expect(Option.isNone(secondConsume)).toBe(true);

      const offer2 = yield* broker.offerFile(import.meta.filename);
      yield* broker.revokeFileOffer(offer2.token);
      const afterRevoke = yield* broker.consumeFileOffer(offer2.token);
      expect(Option.isNone(afterRevoke)).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("accepts a reply only from the session the phone connected with", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const connected = yield* Deferred.make<void>();
      const received = yield* Deferred.make<string>();
      const streamFiber = yield* broker
        .connect(
          {
            clientId: "mobile-owner",
            deviceName: "Owner phone",
            appVariant: "plus",
            platform: "android",
            appVersion: "2.4.0",
          },
          { sessionId: PHONE_SESSION },
        )
        .pipe(
          Stream.runForEach((event) =>
            event._tag === "connected"
              ? Deferred.succeed(connected, undefined).pipe(Effect.asVoid)
              : Deferred.succeed(received, event.requestId).pipe(Effect.asVoid),
          ),
          Effect.forkChild,
        );
      yield* Deferred.await(connected);

      const call = yield* broker
        .invoke({ clientId: "mobile-owner", method: "location" })
        .pipe(Effect.forkChild);
      const requestId = yield* Deferred.await(received);

      const forged = yield* broker
        .respond({ requestId, ok: true, result: { lat: 0 } }, "session:other")
        .pipe(Effect.flip);
      expect(forged.code).toBe("bridge_error");

      yield* broker.respond({ requestId, ok: true, result: { lat: 32 } }, PHONE_SESSION);
      expect(yield* Fiber.join(call)).toEqual({ lat: 32 });

      yield* Fiber.interrupt(streamFiber);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses another session's connect for a live clientId", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const phoneInput = {
        clientId: "mobile-owner",
        deviceName: "Owner phone",
        appVariant: "plus",
        platform: "android",
        appVersion: "2.4.0",
      } as const;
      const connectAs = (sessionId: string, label: string) =>
        Effect.gen(function* () {
          const connected = yield* Deferred.make<void>();
          const fiber = yield* broker.connect(phoneInput, { sessionId }).pipe(
            Stream.runForEach((event) =>
              event._tag === "connected"
                ? Deferred.succeed(connected, undefined).pipe(Effect.asVoid)
                : broker.respond(
                    { requestId: event.requestId, ok: true, result: { answeredBy: label } },
                    sessionId,
                  ),
            ),
            Effect.forkChild,
          );
          return { fiber, connected };
        });

      const owner = yield* connectAs(PHONE_SESSION, "owner");
      yield* Deferred.await(owner.connected);

      const intruder = yield* connectAs("session:other", "intruder");
      const refused = yield* Effect.raceFirst(
        Deferred.await(intruder.connected),
        Fiber.join(intruder.fiber),
      ).pipe(Effect.flip);
      expect(refused.code).toBe("bridge_error");
      expect(yield* broker.invoke({ clientId: "mobile-owner", method: "location" })).toEqual({
        answeredBy: "owner",
      });

      const reconnect = yield* connectAs(PHONE_SESSION, "owner-reconnected");
      yield* Deferred.await(reconnect.connected);
      expect(yield* broker.invoke({ clientId: "mobile-owner", method: "location" })).toEqual({
        answeredBy: "owner-reconnected",
      });

      yield* Fiber.interrupt(reconnect.fiber);
      const repaired = yield* connectAs("session:repaired", "repaired");
      yield* Deferred.await(repaired.connected);
      expect(yield* broker.invoke({ clientId: "mobile-owner", method: "location" })).toEqual({
        answeredBy: "repaired",
      });

      yield* Fiber.interrupt(owner.fiber);
      yield* Fiber.interrupt(repaired.fiber);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("lets only the enrolled device key claim an enrolled clientId", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const repo = yield* AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository;
      const phoneKey = "thumbprint:fold";
      const phoneInput = {
        clientId: "t3plus-fold",
        deviceName: "Fold 8",
        appVariant: "plus",
        platform: "android",
        appVersion: "2.4.0",
      } as const;
      const connectAs = (session: PhoneBridgeBroker.PhoneBridgeSession, label: string) =>
        Effect.gen(function* () {
          const connected = yield* Deferred.make<void>();
          const fiber = yield* broker.connect(phoneInput, session).pipe(
            Stream.runForEach((event) =>
              event._tag === "connected"
                ? Deferred.succeed(connected, undefined).pipe(Effect.asVoid)
                : broker.respond(
                    { requestId: event.requestId, ok: true, result: { answeredBy: label } },
                    session.sessionId,
                  ),
            ),
            Effect.forkChild,
          );
          yield* Effect.raceFirst(Deferred.await(connected), Fiber.join(fiber));
          return fiber;
        });
      const location = broker.invoke({ clientId: phoneInput.clientId, method: "location" });

      // A clientId with no enrollment stays first-come, so this squatter gets in before enrollment.
      const squatter = yield* connectAs({ sessionId: "session:squatter" }, "squatter");
      yield* repo.insertEnrollment({
        enrollmentId: "enrollment-fold",
        clientId: phoneInput.clientId,
        deviceName: "Fold 8",
        appVariant: "plus",
        appVersion: "2.4.0",
        mailboxProofKeyThumbprint: "thumbprint:fold-mailbox",
        connectProofKeyThumbprint: phoneKey,
        ownerSessionId: "session:phone-1",
        ownerSubject: "cloud-connect",
        cloudLinkedUserId: "user",
        tokenHash: "token-hash",
        createdAt: "1970-01-01T00:00:00.000Z",
        lastSeenAt: null,
        expiresAt: "2999-01-01T00:00:00.000Z",
        revokedAt: null,
      });

      const phone = yield* connectAs(
        { sessionId: "session:phone-1", proofKeyThumbprint: phoneKey },
        "phone",
      );
      expect(yield* location).toEqual({ answeredBy: "phone" });
      const withKey = (key: string) =>
        broker.invoke({
          clientId: phoneInput.clientId,
          proofKeyThumbprints: [key],
          method: "location",
        });
      expect(yield* withKey(phoneKey)).toEqual({ answeredBy: "phone" });
      const wrongKey = yield* withKey("thumbprint:other").pipe(Effect.asVoid, Effect.flip);
      expect(wrongKey.message).toMatch(/not connected with the key that enrolled it/);
      yield* Fiber.await(squatter);
      yield* Fiber.interrupt(phone);

      for (const spoofed of [
        { sessionId: "session:spoofer" },
        { sessionId: "session:spoofer", proofKeyThumbprint: "thumbprint:other" },
      ]) {
        const refused = yield* connectAs(spoofed, "spoofer").pipe(Effect.flip);
        expect(refused.message).toMatch(/enrolled for background updates by another device key/);
      }

      const reconnected = yield* connectAs(
        { sessionId: "session:phone-2", proofKeyThumbprint: phoneKey },
        "phone-2",
      );
      expect(yield* location).toEqual({ answeredBy: "phone-2" });
      yield* Fiber.interrupt(reconnected);

      yield* repo.revokeEnrollmentById("enrollment-fold", "1970-01-01T00:00:00.000Z");
      const released = yield* connectAs({ sessionId: "session:other" }, "other");
      expect(yield* location).toEqual({ answeredBy: "other" });
      yield* Fiber.interrupt(released);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("serves an offered file only while it is still the same regular file", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const dir = yield* tempDir();
      const file = NodePath.join(dir, "app.apk");
      NodeFS.writeFileSync(file, "apk");

      expect((yield* broker.offerFile(dir).pipe(Effect.flip)).code).toBe("bridge_error");

      const changed = yield* broker.offerFile(file);
      NodeFS.writeFileSync(file, "a different apk");
      expect(Option.isNone(yield* broker.consumeFileOffer(changed.token))).toBe(true);

      const overwritten = yield* broker.offerFile(file);
      NodeFS.writeFileSync(file, "a forged apk!!!");
      expect(Option.isNone(yield* broker.consumeFileOffer(overwritten.token))).toBe(true);

      const unchanged = yield* broker.offerFile(file);
      expect(Option.isSome(yield* broker.consumeFileOffer(unchanged.token))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.skipIf(!symlinksSupported)(
    "offers a symlink's target and refuses it once the target becomes a link",
    () =>
      Effect.gen(function* () {
        const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
        const dir = yield* tempDir();
        const file = NodePath.join(dir, "app.apk");
        const secret = NodePath.join(dir, "secret");
        const link = NodePath.join(dir, "link.apk");
        NodeFS.writeFileSync(file, "apk");
        NodeFS.writeFileSync(secret, "key");
        NodeFS.symlinkSync(file, link);

        const offer = yield* broker.offerFile(link);
        expect(offer.localPath).toBe(NodeFS.realpathSync(file));

        NodeFS.rmSync(file);
        NodeFS.symlinkSync(secret, file);
        expect(Option.isNone(yield* broker.consumeFileOffer(offer.token))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("finds the T3 Host door file from config or the home directory", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir();
      const door = (version: string) => JSON.stringify({ port: 4567, token: "door", version });
      const configured = NodePath.join(dir, "door.json");
      NodeFS.writeFileSync(configured, door("configured"));
      NodeFS.mkdirSync(NodePath.join(dir, ".bbhost"));
      NodeFS.writeFileSync(NodePath.join(dir, ".bbhost", "door.json"), door("home"));

      const localDoorVersion = (env: Record<string, string>) =>
        PhoneBridgeBroker.PhoneBridgeBroker.pipe(
          Effect.flatMap((broker) => broker.listDevices),
          Effect.map((devices) => devices.find((d) => d.source === "local-door")?.appVersion),
          Effect.provide(
            testLayer.pipe(
              Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
              Layer.provide(Layer.succeed(HostProcess.HomeDirectory, dir)),
            ),
          ),
        );

      expect(yield* localDoorVersion({ [PhoneBridgeBroker.DOOR_FILE_ENV]: configured })).toBe(
        "configured",
      );
      expect(yield* localDoorVersion({})).toBe("home");
    }).pipe(Effect.scoped),
  );
});
