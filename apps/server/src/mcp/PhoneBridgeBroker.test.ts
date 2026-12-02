import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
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
