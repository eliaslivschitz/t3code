import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { PhoneBridgeError } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as PhoneBridgeBroker from "./PhoneBridgeBroker.ts";

const testLayer = PhoneBridgeBroker.layer.pipe(Layer.provide(NodeCrypto.layer));

describe("PhoneBridgeBroker", () => {
  it.effect("lists connected Android phones and round-trips requests over the stream", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const connected = yield* Deferred.make<void>();
      const seen: Array<{ readonly method: string; readonly params?: unknown }> = [];

      const streamFiber = yield* broker
        .connect({
          clientId: "mobile-pixel-test",
          deviceName: "Pixel 9",
          appVariant: "plus",
          platform: "android",
          appVersion: "2.4.0",
          capabilities: ["status", "location", "deviceAction"],
        })
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Deferred.succeed(connected, undefined).pipe(Effect.asVoid);
            }
            seen.push({ method: event.method, params: event.params });
            return broker.respond({
              requestId: event.requestId,
              ok: true,
              result: { echoed: event.method, battery: 88 },
            });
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

  it.effect("propagates bridge errors back to the caller", () =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const connected = yield* Deferred.make<void>();

      const streamFiber = yield* broker
        .connect({
          clientId: "mobile-err-test",
          deviceName: "Galaxy S24",
          appVariant: "plus",
          platform: "android",
          appVersion: "2.4.0",
        })
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Deferred.succeed(connected, undefined).pipe(Effect.asVoid);
            }
            return broker.respond({
              requestId: event.requestId,
              ok: false,
              error: "Permission denied by user",
            });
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
        .connect({
          clientId: "old-plus",
          deviceName: "Old Plus",
          appVariant: "plus",
          platform: "android",
          appVersion: "1.0.0",
          capabilities: ["files", "installApk"],
        })
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Deferred.succeed(connected, undefined).pipe(Effect.asVoid);
            }
            seen.push(event.method);
            return broker.respond({ requestId: event.requestId, ok: true, result: {} });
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
});
