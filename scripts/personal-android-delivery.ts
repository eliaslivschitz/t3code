#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import {
  confirmDeliveryState,
  DeliveryQueueError,
  drainDeliveryQueue,
  getDeliveryQueueStatus,
  makeMcpAndroidBridgeClient,
} from "./lib/android-delivery-queue.ts";
import { defaultAndroidReleaseStateDir } from "./lib/android-version-allocator.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const command = Command.make(
  "personal-android-delivery",
  {
    stateDir: Flag.String("state-dir").pipe(Flag.withDefault(defaultAndroidReleaseStateDir())),
    drain: Flag.Boolean("drain").pipe(Flag.withDefault(false)),
    watch: Flag.Boolean("watch").pipe(Flag.withDefault(false)),
    pollMs: Flag.Int("poll-ms").pipe(Flag.withDefault(15_000)),
    timeoutMs: Flag.Int("timeout-ms").pipe(Flag.withDefault(600_000)),
    clientId: Flag.String("client-id").pipe(Flag.optional),
    confirm: Flag.String("confirm").pipe(Flag.optional),
    state: Flag.Literals("state", ["installed", "ota_activated"]).pipe(Flag.optional),
  },
  ({ stateDir, drain, watch, pollMs, timeoutMs, clientId, confirm, state }) =>
    Effect.gen(function* () {
      if (Option.isSome(confirm)) {
        if (Option.isNone(state)) {
          return yield* new DeliveryQueueError({
            message: "Pass --state installed|ota_activated with --confirm.",
          });
        }
        const result = yield* confirmDeliveryState({
          stateDir,
          jobId: confirm.value,
          state: state.value,
        });
        yield* Console.log(yield* encodeJson(result));
        return;
      }

      if (drain || watch) {
        const bridge = yield* makeMcpAndroidBridgeClient();
        const preferredClientId = Option.getOrUndefined(clientId);
        const startMs = yield* Clock.currentTimeMillis;
        const deadline = startMs + timeoutMs;
        while (true) {
          const result = yield* drainDeliveryQueue({
            stateDir,
            bridge,
            ...(preferredClientId ? { preferredClientId } : {}),
          });
          const nowMs = yield* Clock.currentTimeMillis;
          if (!watch || result.remaining === 0 || nowMs >= deadline) {
            yield* Console.log(yield* encodeJson(result));
            return;
          }
          yield* Effect.sleep(Duration.millis(pollMs));
        }
      }

      const status = yield* getDeliveryQueueStatus(stateDir);
      yield* Console.log(yield* encodeJson(status));
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
