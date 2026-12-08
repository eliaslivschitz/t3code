import {
  OrchestratorMcpFailure,
  PhoneBridgeDeviceSummary,
  PhoneBridgeError,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const AndroidToolFailure = Schema.Union([PhoneBridgeError, OrchestratorMcpFailure]);

const shared = {
  failure: AndroidToolFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PhoneBridgeBroker.PhoneBridgeBroker,
  ],
};

const OptionalClientId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Target Android clientId from `android_devices`. Omit to use the most recently connected Android device.",
  }),
);

const OptionalTimeoutMs = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1_000))
    .check(Schema.isLessThanOrEqualTo(120_000))
    .annotate({ description: "Timeout in milliseconds (default 60000, max 120000)." }),
);

const AndroidReadMethod = Schema.Literals([
  "status",
  "location",
  "query",
  "health",
  "notifications",
  "apps",
  "files",
  "activity",
  "userActions",
  "screenAction",
  "listPages",
  "events",
]);

const AndroidActMethod = Schema.Literals([
  "launch",
  "open",
  "deviceAction",
  "screenAction",
  "notifications",
  "notify",
  "files",
  "installApk",
  "startIntent",
  "requestPermissions",
  "requestRole",
  "requestSpecial",
  "openHost",
  "saveWebApp",
  "openWebApp",
  "pinWebApp",
  "writePage",
  "deletePage",
  "setPage",
  "show",
  "preview",
]);

const AndroidDevicesTool = Tool.make("android_devices", {
  ...shared,
  description:
    "List Android phones currently connected to this T3 environment (T3Code+ over T3 Connect and any local T3 Host). Call before other `android_*` tools when multiple devices may be attached.",
  success: Schema.Struct({
    devices: Schema.Array(PhoneBridgeDeviceSummary),
  }),
})
  .annotate(Tool.Title, "List connected Android phones")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const AndroidStatusTool = Tool.make("android_status", {
  ...shared,
  description:
    "Read a connected Android phone's permissions, roles (home/assistant), special accesses (accessibility, notification listener, all files, write settings), web apps count, and device activity (foreground/battery/charging).",
  parameters: Schema.Struct({
    clientId: OptionalClientId,
  }),
  success: Schema.Struct({
    status: Schema.Unknown,
    activity: Schema.optionalKey(Schema.Unknown),
  }),
})
  .annotate(Tool.Title, "Get Android phone status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const AndroidReadTool = Tool.make("android_read", {
  ...shared,
  description:
    "Read data from a connected Android phone via T3 Connect. Methods: `location`, `query` (params: uri like content://com.android.contacts/data/phones, content://com.android.calendar/events, content://sms/inbox, content://call_log/calls, content://media/external/images/media; optional columns, where, args, sort, limit), `health` (params: types[], days), `notifications` (params: limit?), `apps` (params: icons?, iconSize?), `files` (params: action='list'|'read'|'stat', path, offset?, length?), `activity`, `userActions` (params: limit?), `screenAction` (params: action='ui_tree'), `listPages`, `events` (params: since?). Actions that change the phone are refused here; use `android_act` for them.",
  parameters: Schema.Struct({
    clientId: OptionalClientId,
    method: AndroidReadMethod,
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    timeoutMs: OptionalTimeoutMs,
  }),
  success: Schema.Struct({
    method: Schema.String,
    result: Schema.Unknown,
  }),
})
  .annotate(Tool.Title, "Read data from Android phone")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true);

const AndroidActTool = Tool.make("android_act", {
  ...shared,
  description:
    "Perform an action on a connected Android phone via T3 Connect. Methods: `launch` (package, activity?), `open` (uri: geo/https/http/tel/mailto/sms), `deviceAction` (action: set_volume/get_volume/set_brightness/flashlight/clipboard_get/clipboard_set/set_alarm/set_timer/create_event...), `screenAction` (accessibility: tree/tap/click/swipe/type/global/back/home/recents/screenshot...), `notifications` (action: reply/dismiss/list...), `notify` (post/cancel local notification), `files` (write/delete/mkdir/move...), `startIntent`, `requestPermissions` (permissions[]), `requestRole` (role: 'home'), `requestSpecial` (name), `openHost` (screen: roles/permissions/apps/webapps), `saveWebApp`/`openWebApp`/`pinWebApp`, `writePage`/`deletePage`/`setPage`/`show`/`preview`.",
  parameters: Schema.Struct({
    clientId: OptionalClientId,
    method: AndroidActMethod,
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    timeoutMs: OptionalTimeoutMs,
  }),
  success: Schema.Struct({
    method: Schema.String,
    result: Schema.Unknown,
  }),
})
  .annotate(Tool.Title, "Perform action on Android phone")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const AndroidPushFileTool = Tool.make("android_push_file", {
  ...shared,
  description:
    "Push a local file to the paired Android clientId from android_devices over a one-shot T3 Connect/LAN URL. A signed .t3update is imported privately and activates on next cold launch. Set updateTarget to lite for T3 Lite (default plus) and omit phonePath and install. Ordinary files default to Downloads. Use install=true to install an APK.",
  parameters: Schema.Struct({
    localPath: Schema.String.annotate({
      description: "Absolute path to the file on this computer.",
    }),
    phonePath: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Destination path on the phone (e.g. `/sdcard/Download/T3CodePlus.apk`). Defaults to `/sdcard/Download/<filename>`.",
      }),
    ),
    clientId: OptionalClientId,
    updateTarget: Schema.optionalKey(
      Schema.Literals(["plus", "lite"]).annotate({
        description: "Target app for a .t3update on the paired phone (default plus).",
      }),
    ),
    install: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Install an APK after transfer. Omit for .t3update archives.",
      }),
    ),
  }),
  success: Schema.Union([
    Schema.Struct({
      target: Schema.Literals(["plus", "lite"]),
      status: Schema.Literals(["imported", "already-imported"]),
      size: Schema.Number,
      sha256: Schema.String,
    }),
    Schema.Struct({
      queued: Schema.Literal(true),
      jobId: Schema.String,
      enrollmentId: Schema.String,
      clientId: Schema.String,
      artifactKind: Schema.Literals(["apk", "t3update"]),
      target: Schema.Literals(["plus", "lite"]),
      size: Schema.Number,
      sha256: Schema.String,
      expiresAt: Schema.String,
      deduplicated: Schema.Boolean,
    }),
    Schema.Struct({
      phonePath: Schema.String,
      size: Schema.Number,
      sha256: Schema.String,
      downloadResult: Schema.Unknown,
      installResult: Schema.optionalKey(Schema.Unknown),
    }),
  ]),
})
  .annotate(Tool.Title, "Push file to Android phone")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const AndroidToolkit = Toolkit.make(
  AndroidDevicesTool,
  AndroidStatusTool,
  AndroidReadTool,
  AndroidActTool,
  AndroidPushFileTool,
);
