import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import { AndroidToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(AndroidToolkit, {
  android_devices: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const devices = yield* broker.listDevices;
      return { devices: [...devices] };
    }),
  ),
  android_status: McpToolAccess.reads(({ clientId }) =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const status = yield* broker.invoke({ clientId, method: "status" });
      const activity = yield* broker
        .invoke({ clientId, method: "activity", timeoutMs: 5_000 })
        .pipe(Effect.orElseSucceed(() => undefined));
      return {
        status,
        ...(activity === undefined ? {} : { activity }),
      };
    }),
  ),
  android_read: McpToolAccess.reads(({ clientId, method, params, timeoutMs }) =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const result = yield* broker.invoke({ clientId, method, params, timeoutMs });
      return { method, result };
    }),
  ),
  android_act: McpToolAccess.writes(
    ({ clientId, method, params, timeoutMs }) =>
      Effect.gen(function* () {
        const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
        const result = yield* broker.invoke({ clientId, method, params, timeoutMs });
        return { method, result };
      }),
    { linkedCallers: "allowed" },
  ),
  android_push_file: McpToolAccess.writes(PhoneBridgeBroker.pushFile, { linkedCallers: "allowed" }),
});
