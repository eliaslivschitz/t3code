import { PhoneBridgeError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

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
  android_push_file: McpToolAccess.writes(
    ({ localPath, phonePath, clientId, install }) =>
      Effect.gen(function* () {
        const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
        const baseUrlOpt = yield* broker.resolveReachableBaseUrl;
        if (Option.isNone(baseUrlOpt)) {
          return yield* new PhoneBridgeError({
            code: "bridge_error",
            message:
              "No reachable T3 Connect tunnel or LAN URL is available on this server for streaming files to the phone.",
          });
        }
        const offer = yield* broker.offerFile(localPath);
        const destPath = phonePath?.trim() || `/sdcard/Download/${offer.fileName}`;
        const url = `${baseUrlOpt.value}${PhoneBridgeBroker.PHONE_BRIDGE_FILE_ROUTE}?t=${encodeURIComponent(offer.token)}`;
        const downloadResult = yield* broker
          .invoke({
            clientId,
            method: "files",
            params: {
              action: "download",
              path: destPath,
              url,
              sha256: offer.sha256,
            },
            timeoutMs: 600_000,
          })
          .pipe(Effect.ensuring(broker.revokeFileOffer(offer.token)));
        const installResult =
          install === true
            ? yield* broker.invoke({
                clientId,
                method: "installApk",
                params: {
                  path: destPath,
                  sha256: offer.sha256,
                },
                timeoutMs: 120_000,
              })
            : undefined;
        return {
          phonePath: destPath,
          size: offer.size,
          sha256: offer.sha256,
          downloadResult,
          ...(installResult === undefined ? {} : { installResult }),
        };
      }),
    { linkedCallers: "allowed" },
  ),
});
