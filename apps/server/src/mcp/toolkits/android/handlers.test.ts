import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import * as AndroidHandlers from "./handlers.ts";
import { AndroidToolkit } from "./tools.ts";

it.effect("android_read sends a read-only client's call to the phone only when it reads", () =>
  Effect.gen(function* () {
    const sent: Array<PhoneBridgeBroker.PhoneBridgeInvokeInput> = [];
    const layerDependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:android"),
        requestNamespace: "client:android",
        thread: undefined,
        client: { sessionId: "session:reader", label: "Reader", access: "read-only" },
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({}),
      Layer.mock(PhoneBridgeBroker.PhoneBridgeBroker)({
        invoke: (input) =>
          Effect.sync(() => {
            sent.push(input);
            return { ok: true };
          }),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* AndroidToolkit;
      const read = (params: Parameters<typeof toolkit.handle<"android_read">>[1]) =>
        toolkit.handle("android_read", params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );

      for (const [method, params] of [
        ["screenAction", { action: "tap", x: 10, y: 10 }],
        ["screenAction", { action: "type_text", text: "hello" }],
        ["screenAction", { action: "home" }],
        ["screenAction", {}],
        ["files", { action: "write", path: "/sdcard/a.txt", base64: "" }],
        ["files", { action: "delete", path: "/sdcard/a.txt" }],
        ["files", { action: "download", path: "/sdcard/a", url: "https://example.invalid" }],
        ["notifications", { action: "dismiss" }],
        ["notifications", { action: null }],
        ["files", { action: "read", path: "app:/mailbox/enrollment.json" }],
        ["files", { action: "list", path: "app:" }],
        ["files", { action: "stat", path: "cache:/updates" }],
        ["files", { action: "read", path: "/sdcardx/a.txt" }],
      ] as const) {
        expect(yield* read({ method, params })).toMatchObject({ code: "capability_denied" });
      }
      expect(sent).toEqual([]);

      const allowed = [
        ["screenAction", { action: "ui_tree" }],
        ["files", { action: "read", path: "/sdcard/a.txt" }],
        ["files", { action: "list", path: "/sdcard" }],
        ["files", { action: "stat", path: "/sdcard/a.txt" }],
        ["files", { action: "list", path: "/storage/emulated/0" }],
        ["notifications", { limit: 5 }],
        ["notifications", { action: "list" }],
        ["location", undefined],
      ] as const;
      for (const [method, params] of allowed) {
        expect(yield* read(params === undefined ? { method } : { method, params })).toEqual({
          method,
          result: { ok: true },
        });
      }
      expect(sent.map((call) => [call.method, call.params])).toEqual(allowed);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(AndroidHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

it.effect("android_read refuses any method its guard does not list", () =>
  Effect.gen(function* () {
    for (const method of ["launch", "installApk", "deviceAction", "intent", "writePage"]) {
      const denied = yield* AndroidHandlers.requireReadOnlyAndroidCall(method, undefined).pipe(
        Effect.flip,
      );
      expect(denied.code).toBe("capability_denied");
    }
    yield* AndroidHandlers.requireReadOnlyAndroidCall("location", undefined);
  }),
);
