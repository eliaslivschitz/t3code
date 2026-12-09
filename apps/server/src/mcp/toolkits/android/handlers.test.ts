import { expect, it } from "@effect/vitest";
import {
  type AuthMcpClientAccess,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import * as AndroidHandlers from "./handlers.ts";
import { AndroidToolkit } from "./tools.ts";

const layerAndroid = (
  caller: AuthMcpClientAccess | "thread",
  sent: Array<PhoneBridgeBroker.PhoneBridgeInvokeInput>,
) =>
  McpToolAccess.HandlersLayer.layer(AndroidHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:android"),
          requestNamespace: "client:android",
          thread:
            caller === "thread"
              ? {
                  threadId: ThreadId.make("thread:android"),
                  providerSessionId: "provider:android",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                }
              : undefined,
          client:
            caller === "thread"
              ? undefined
              : { sessionId: "session:reader", label: "Reader", access: caller },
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
      ),
    ),
  );

const decodeAndroidRead = Schema.decodeUnknownExit(
  AndroidToolkit.tools.android_read.parametersSchema,
);

const lastResult = <A extends { readonly result: unknown }, E, R, E2, R2>(
  handled: Effect.Effect<Stream.Stream<A, E2, R2>, E, R>,
) =>
  handled.pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((parts) => parts.at(-1)?.result),
  );

it.effect("android_read sends a read-only client's call to the phone only when it reads", () =>
  Effect.gen(function* () {
    const sent: Array<PhoneBridgeBroker.PhoneBridgeInvokeInput> = [];
    yield* Effect.gen(function* () {
      const toolkit = yield* AndroidToolkit;
      const read = (params: Parameters<typeof toolkit.handle<"android_read">>[1]) =>
        lastResult(toolkit.handle("android_read", params));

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
        ["query", { uri: "content://com.android.calendar/events", limit: 5 }],
        ["query", { uri: "content://media/external/images/media" }],
        ["location", undefined],
      ] as const;
      for (const [method, params] of allowed) {
        expect(yield* read(params === undefined ? { method } : { method, params })).toEqual({
          method,
          result: { ok: true },
        });
      }
      expect(sent.map((call) => [call.method, call.params])).toEqual(allowed);
    }).pipe(Effect.provide(layerAndroid("read-only", sent)));
  }),
);

it.effect("a read-only client cannot read messages, call log, contacts, or typed text", () =>
  Effect.gen(function* () {
    const sent: Array<PhoneBridgeBroker.PhoneBridgeInvokeInput> = [];
    yield* Effect.gen(function* () {
      const toolkit = yield* AndroidToolkit;
      for (const uri of [
        "content://sms/inbox",
        "content://mms/inbox",
        "content://mms-sms/conversations",
        "content://call_log/calls",
        "content://com.android.contacts/data/phones",
        "content://%73ms/inbox",
        "content://media@sms/inbox",
        "content://settings/system",
        "content://media%",
        42,
      ]) {
        expect(
          yield* lastResult(toolkit.handle("android_read", { method: "query", params: { uri } })),
        ).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* lastResult(toolkit.handle("android_read", { method: "query" }))).toMatchObject({
        code: "capability_denied",
      });
      expect(Exit.isFailure(decodeAndroidRead({ method: "userActions" }))).toBe(true);

      for (const params of [
        { method: "query", params: { uri: "content://sms/inbox" } },
        { method: "query", params: { uri: "content://call_log/calls" } },
        { method: "query", params: { uri: "content://com.android.contacts/data/phones" } },
        { method: "userActions" },
      ] as const) {
        expect(yield* lastResult(toolkit.handle("android_read_private", params))).toMatchObject({
          code: "capability_denied",
        });
      }
      expect(sent).toEqual([]);
    }).pipe(Effect.provide(layerAndroid("read-only", sent)));
  }),
);

it.effect.each(["approval-required", "full-access", "thread"] as const)(
  "android_read_private reads messages, call log, contacts, and typed text for %s callers",
  (caller) =>
    Effect.gen(function* () {
      const sent: Array<PhoneBridgeBroker.PhoneBridgeInvokeInput> = [];
      const reads = [
        ["query", { uri: "content://sms/inbox", limit: 5 }],
        ["query", { uri: "content://call_log/calls" }],
        ["query", { uri: "content://com.android.contacts/data/phones" }],
        ["userActions", { limit: 5 }],
      ] as const;
      yield* Effect.gen(function* () {
        const toolkit = yield* AndroidToolkit;
        for (const [method, params] of reads) {
          expect(
            yield* lastResult(toolkit.handle("android_read_private", { method, params })),
          ).toEqual({ method, result: { ok: true } });
        }
      }).pipe(Effect.provide(layerAndroid(caller, sent)));
      expect(sent.map((call) => [call.method, call.params])).toEqual(reads);
    }),
);

it.effect("android_read refuses any method its guard does not list", () =>
  Effect.gen(function* () {
    for (const method of [
      "launch",
      "installApk",
      "deviceAction",
      "intent",
      "writePage",
      "userActions",
    ]) {
      const denied = yield* AndroidHandlers.requireReadOnlyAndroidCall(method, undefined).pipe(
        Effect.flip,
      );
      expect(denied.code).toBe("capability_denied");
    }
    yield* AndroidHandlers.requireReadOnlyAndroidCall("location", undefined);
  }),
);
