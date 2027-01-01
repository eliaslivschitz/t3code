import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  PhoneBridgeError,
  type PhoneBridgeDeviceSummary,
  type PhoneBridgeRequestCaller,
} from "@t3tools/contracts/phoneBridge";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { readAndroidApkTarget } from "../../androidApkTarget.ts";
import * as AndroidUpdateMailbox from "../../AndroidUpdateMailbox.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import { AndroidToolkit } from "./tools.ts";

// android_read is open to read-only clients, so it runs only the methods listed here, failing
// closed on anything else. The phone runs every action a method accepts (AndroidBridge.kt
// SCREEN_ACTIONS, FILES_ACTIONS), so methods that also change the phone list their read actions.
const READ_METHODS = new Set([
  "status",
  "location",
  "query",
  "health",
  "apps",
  "activity",
  "listPages",
  "events",
]);
const READ_ACTIONS: Partial<Record<string, ReadonlyArray<string | undefined>>> = {
  screenAction: ["ui_tree"],
  files: ["list", "stat", "read"],
  notifications: [undefined, "list"],
};

// FilesDoor.kt maps app: and cache: to app-private storage, which holds the mailbox enrollment
// token and staged APKs, so android_read reads only the shared storage roots.
const SHARED_STORAGE_ROOTS = ["/sdcard", "/storage/emulated/0", "/storage/self/primary"];

const isSharedStoragePath = (path: unknown) =>
  typeof path === "string" &&
  SHARED_STORAGE_ROOTS.some((root) => path === root || path.startsWith(`${root}/`));

// Messages, call log, and contacts hold sign-in codes and other people's details, so only
// android_read_private queries them. android_read queries only these authorities and refuses
// any other, including ones the phone adds later.
const READ_QUERY_AUTHORITIES = new Set(["com.android.calendar", "media"]);

// The phone takes java.net.URI's authority, which decodes escapes: content://%73ms is SMS.
const queryAuthority = (uri: unknown) => {
  const raw = typeof uri === "string" ? /^content:\/\/([^/?#]*)/.exec(uri)?.[1] : undefined;
  if (raw === undefined) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
};

const denyRead = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

export const requireReadOnlyAndroidCall = Effect.fn("android.requireReadOnlyCall")(function* (
  method: string,
  params: Record<string, unknown> | undefined,
) {
  if (method === "query" && !READ_QUERY_AUTHORITIES.has(queryAuthority(params?.uri) ?? "")) {
    return yield* denyRead(
      "android_read queries only content://com.android.calendar/... and content://media/.... Use android_read_private for messages, call log, and contacts.",
    );
  }
  if (READ_METHODS.has(method)) return;
  const allowed = READ_ACTIONS[method];
  if (allowed === undefined) {
    return yield* denyRead(
      `android_read cannot run ${method}. Use android_act to change the phone.`,
    );
  }
  if (method === "files" && !isSharedStoragePath(params?.path)) {
    return yield* denyRead(
      "android_read reads files only under /sdcard. app: and cache: paths are app-private.",
    );
  }
  const action = params?.action;
  if (
    (action === undefined && allowed.includes(undefined)) ||
    (typeof action === "string" && allowed.includes(action))
  ) {
    return;
  }
  return yield* denyRead(
    `android_read runs only ${method} actions that read (${allowed
      .filter((name) => name !== undefined)
      .join(", ")}). Use android_act to change the phone.`,
  );
});

export const listAndroidDevicesWithMailbox = Effect.fn("android.listDevicesWithMailbox")(
  function* () {
    const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
    const mailboxOpt = yield* Effect.serviceOption(AndroidUpdateMailbox.AndroidUpdateMailbox);
    const liveDevices = yield* broker.listDevices;
    if (Option.isNone(mailboxOpt)) {
      return { devices: [...liveDevices] };
    }
    const enrollments = yield* mailboxOpt.value.listActiveEnrollmentsWithPendingCounts.pipe(
      Effect.orElseSucceed(() => []),
    );
    const enrollmentByClient = new Map(enrollments.map((entry) => [entry.clientId, entry]));
    const seenClients = new Set<string>();
    const devices: Array<PhoneBridgeDeviceSummary> = liveDevices.map((device) => {
      seenClients.add(device.clientId);
      const enrollment = enrollmentByClient.get(device.clientId);
      if (!enrollment) return device;
      return {
        ...device,
        enrollmentId: enrollment.enrollmentId,
        mailboxEnrolled: true,
        pendingUpdateCount: enrollment.pendingJobCount,
      };
    });
    for (const enrollment of enrollments) {
      if (seenClients.has(enrollment.clientId)) continue;
      devices.push({
        clientId: enrollment.clientId,
        deviceName: enrollment.deviceName,
        appVariant: enrollment.appVariant,
        platform: "android",
        appVersion: enrollment.appVersion,
        source: "mailbox",
        connectedAt: enrollment.lastSeenAt ?? enrollment.createdAt,
        capabilities: ["updateMailbox"],
        enrollmentId: enrollment.enrollmentId,
        mailboxEnrolled: true,
        pendingUpdateCount: enrollment.pendingJobCount,
      });
    }
    return { devices };
  },
);

export const pushAndroidFileOrQueueMailbox = Effect.fn("android.pushFileOrQueueMailbox")(function* (
  input: Parameters<typeof PhoneBridgeBroker.pushFile>[0],
) {
  const lower = input.localPath.toLowerCase();
  const isUpdateArchive = lower.endsWith(".t3update");
  const isApk = lower.endsWith(".apk");
  const mailboxEligible =
    (isUpdateArchive || isApk) &&
    input.phonePath === undefined &&
    !(isUpdateArchive && input.install !== undefined) &&
    !(isApk && input.install === false);

  const enqueueInMailbox = Effect.fn("android.enqueueInMailbox")(function* (
    mailbox: AndroidUpdateMailbox.AndroidUpdateMailbox["Service"],
  ) {
    // Jobs supersede per (device, kind, target), so an APK's target must come from its package.
    const target = isApk
      ? yield* readAndroidApkTarget(input.localPath)
      : (input.updateTarget ?? "plus");
    if (isApk && input.updateTarget !== undefined && input.updateTarget !== target) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: `This APK installs ${target === "lite" ? "T3 Lite" : "T3Code+"}, not updateTarget="${input.updateTarget}". Omit updateTarget for an APK.`,
      });
    }
    const queued = yield* mailbox.enqueueUpdate({
      clientId: input.clientId,
      localPath: input.localPath,
      artifactKind: isUpdateArchive ? "t3update" : "apk",
      updateTarget: target,
    });
    return {
      queued: true as const,
      jobId: queued.job.jobId,
      enrollmentId: queued.job.enrollmentId,
      clientId: queued.job.clientId,
      artifactKind: queued.job.artifactKind,
      target: queued.job.updateTarget,
      size: queued.job.sizeBytes,
      sha256: queued.job.sha256,
      expiresAt: queued.job.expiresAt,
      deduplicated: queued.deduplicated,
    };
  });

  if (mailboxEligible) {
    const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
    const mailboxOpt = yield* Effect.serviceOption(AndroidUpdateMailbox.AndroidUpdateMailbox);
    if (Option.isSome(mailboxOpt)) {
      const liveDevices = yield* broker.listDevices;
      const hasLiveTarget = input.clientId
        ? liveDevices.some((device) => device.clientId === input.clientId)
        : liveDevices.length > 0;
      if (!hasLiveTarget) {
        return yield* enqueueInMailbox(mailboxOpt.value);
      }
      // If a live WS looks connected but is stale/half-open (e.g. phone entered Doze),
      // fall back to queueing in the durable update mailbox rather than failing delivery.
      return yield* PhoneBridgeBroker.pushFile(input).pipe(
        Effect.catch((error) => {
          const code = "code" in error ? error.code : undefined;
          if (
            code === "no_device" ||
            code === "device_not_found" ||
            code === "device_disconnected" ||
            code === "timeout"
          ) {
            return enqueueInMailbox(mailboxOpt.value).pipe(Effect.mapError(() => error));
          }
          return Effect.fail(error);
        }),
      );
    }
  }
  return yield* PhoneBridgeBroker.pushFile(input);
});

// Caller text reaches the phone's overlay, so it is flattened to one short line.
const callerText = (value: string | null | undefined, max: number) => {
  const text = value
    ?.replace(/[\s\u0000-\u001F\u007F]+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return text ? text : undefined;
};

/** Who is driving this phone request, and why, for the phone's control overlay. */
const resolvePhoneBridgeCaller = Effect.fn("android.resolveCaller")(function* (
  reason?: string | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const shell =
    scope.thread === undefined
      ? null
      : yield* threads
          .getThreadShell(scope.thread.threadId)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
  const descriptor = Option.isSome(environment)
    ? yield* environment.value.getDescriptor.pipe(Effect.catchCause(() => Effect.succeed(null)))
    : null;
  const caller: PhoneBridgeRequestCaller = {
    threadId: scope.thread?.threadId ?? scope.client?.senderThread?.threadId,
    threadTitle: callerText(shell?.title ?? scope.client?.senderThread?.title, 100),
    environmentId: scope.client?.senderThread?.environmentId ?? scope.environmentId,
    environmentName:
      scope.client?.senderThread !== undefined
        ? (callerText(scope.client.label, 80) ?? callerText(descriptor?.label, 80))
        : callerText(descriptor?.label, 80),
    provider: callerText(shell?.modelSelection.instanceId ?? scope.thread?.providerInstanceId, 80),
    model: callerText(shell?.modelSelection.model, 80),
    clientLabel: callerText(scope.client?.label, 80),
    subagent: scope.thread?.subagent === true ? true : undefined,
    reason: callerText(reason, 160) ?? callerText(shell?.goal?.objective, 160),
  };
  return Object.values(caller).some((value) => value !== undefined) ? caller : undefined;
});

const PhonePicture = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
  mimeType: Schema.Literal("image/jpeg"),
  data: Schema.String,
});
const decodePhonePicture = Schema.decodeUnknownOption(PhonePicture);

/** Providers replay tool results on later requests, so the agent gets a path instead of the pixels. */
const savePhonePicture = Effect.fn("android.savePhonePicture")(function* (result: unknown) {
  const picture = decodePhonePicture(result);
  if (Option.isNone(picture)) return result;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const screenshotPath = path.join(
    config.browserArtifactsDir,
    `phone-headless-${millis.toString(36)}.jpg`,
  );
  yield* fileSystem.makeDirectory(config.browserArtifactsDir, { recursive: true }).pipe(
    Effect.andThen(
      fileSystem.writeFile(
        screenshotPath,
        new Uint8Array(Buffer.from(picture.value.data, "base64")),
      ),
    ),
    Effect.tapError((cause) => Effect.logWarning("Could not save a phone screenshot", cause)),
    Effect.mapError(
      () =>
        new PhoneBridgeError({
          code: "bridge_error",
          message: `Could not save the phone screenshot to ${screenshotPath}.`,
        }),
    ),
  );
  return { screenshotPath, width: picture.value.width, height: picture.value.height };
});

export const layer = McpToolAccess.toLayer(AndroidToolkit, {
  android_devices: McpToolAccess.reads(() => listAndroidDevicesWithMailbox()),
  android_status: McpToolAccess.reads(({ clientId }) =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const caller = yield* resolvePhoneBridgeCaller();
      const status = yield* broker.invoke({ clientId, method: "status", caller });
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
      yield* requireReadOnlyAndroidCall(method, params);
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const caller = yield* resolvePhoneBridgeCaller();
      const result = yield* broker.invoke({ clientId, method, params, timeoutMs, caller });
      return { method, result };
    }),
  ),
  android_read_private: McpToolAccess.readsPrivate(({ clientId, method, params, timeoutMs }) =>
    Effect.gen(function* () {
      const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
      const caller = yield* resolvePhoneBridgeCaller();
      const result = yield* broker.invoke({ clientId, method, params, timeoutMs, caller });
      return { method, result };
    }),
  ),
  android_act: McpToolAccess.writes(
    ({ clientId, method, params, timeoutMs, reason }) =>
      Effect.gen(function* () {
        const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
        const caller = yield* resolvePhoneBridgeCaller(reason);
        const result = yield* broker.invoke({ clientId, method, params, timeoutMs, caller });
        return {
          method,
          result: method === "headlessWindow" ? yield* savePhonePicture(result) : result,
        };
      }),
    { linkedCallers: "allowed" },
  ),
  android_push_file: McpToolAccess.writes((input) => pushAndroidFileOrQueueMailbox(input), {
    linkedCallers: "allowed",
  }),
});
