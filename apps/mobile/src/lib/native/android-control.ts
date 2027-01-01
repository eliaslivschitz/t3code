import type {
  PhoneBridgeMailboxEnrollResult,
  PhoneBridgePublicJwk,
  PhoneBridgeRequestCaller,
} from "@t3tools/contracts/phoneBridge";
import { DeviceEventEmitter, NativeModules, Platform } from "react-native";

import { nativeImageGen } from "../../features/image-gen/nativeImageGen";

export type AndroidControlScreen =
  | "updates"
  | "roles"
  | "permissions"
  | "apps"
  | "webapps"
  | "sound-studio";

export interface AndroidControlStatusSummary {
  readonly app: string;
  readonly version: string;
  readonly roles?: Record<string, { readonly available: boolean; readonly held: boolean }>;
  readonly groups?: ReadonlyArray<{
    readonly title: string;
    readonly why: string;
    readonly permissions: readonly string[];
    readonly after: string | null;
  }>;
  readonly permissions?: Record<string, boolean>;
  readonly special?: Record<string, boolean>;
  readonly phone?: {
    readonly webAppsCount?: number;
    readonly deviceModel?: string;
  };
  readonly bridge?: {
    readonly version?: number;
    readonly methods?: readonly string[];
  };
}

type AndroidPermissionGroup = NonNullable<AndroidControlStatusSummary["groups"]>[number];

export type AndroidPermissionGroupState =
  | "checking"
  | "needs-prerequisite"
  | "allowed"
  | "limited"
  | "off";

/** The permissions most phone features need; callers only count those this phone has. */
export const ANDROID_COMMON_PERMISSIONS = [
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.CAMERA",
  "android.permission.RECORD_AUDIO",
] as const;

/** Looks a group up by permission name, because its title is localized by Android. */
export function findAndroidPermissionGroup(
  status: AndroidControlStatusSummary | null,
  anyOf: readonly string[],
): AndroidPermissionGroup | undefined {
  return status?.groups?.find((group) =>
    group.permissions.some((permission) => anyOf.includes(permission)),
  );
}

export function getAndroidPermissionGroupState(
  status: AndroidControlStatusSummary | null,
  group: Pick<AndroidPermissionGroup, "permissions" | "after">,
): AndroidPermissionGroupState {
  if (status === null) return "checking";
  const granted = status.permissions ?? {};
  if (group.after !== null && !granted[group.after]) return "needs-prerequisite";
  const count = group.permissions.filter((permission) => Boolean(granted[permission])).length;
  if (count === 0) return "off";
  return count === group.permissions.length ? "allowed" : "limited";
}

/** Common permissions this phone offers that are not granted yet. */
export function missingCommonAndroidPermissions(
  status: AndroidControlStatusSummary | null,
): string[] {
  return ANDROID_COMMON_PERMISSIONS.filter(
    (permission) =>
      findAndroidPermissionGroup(status, [permission]) !== undefined &&
      !status?.permissions?.[permission],
  );
}

export interface AndroidControlConsentStatus {
  readonly active: boolean;
  readonly paused: boolean;
  readonly callerTitle: string | null;
  readonly callerMeta: string | null;
  readonly threadId: string | null;
  readonly environmentId: string | null;
  readonly reason: string | null;
  readonly currentAction: string | null;
  readonly waitingAction: string | null;
  readonly actionCount: number;
  readonly expiresInMs: number;
}

export interface AndroidUpdateNotice {
  readonly available: boolean;
  readonly detail: string;
}

/** What agents may read, beside Android's own permission for it. */
export interface AndroidAgentReads {
  readonly messages: boolean;
  readonly calls: boolean;
}

interface NativeT3PlusAndroidControl {
  getAgentReads?(): Promise<AndroidAgentReads>;
  setAgentReads?(kind: keyof AndroidAgentReads, on: boolean): Promise<AndroidAgentReads>;
  getUpdateNotice?(): Promise<AndroidUpdateNotice>;
  getControlConsentStatus?(): Promise<string>;
  stopControlConsent?(): Promise<string>;
  setControlConsentPaused?(paused: boolean): Promise<string>;
  getAccessHistory?(): Promise<string>;
  clearAccessHistory?(): Promise<string>;
  getStatus(): Promise<string>;
  importExpoUpdate?(
    target: "plus" | "lite",
    url: string,
    sha256: string,
    size: number,
  ): Promise<string>;
  getMailboxPublicJwk?(environmentId: string): Promise<string>;
  saveMailboxEnrollment?(configJson: string): Promise<boolean>;
  removeMailboxEnrollment?(environmentId: string): Promise<boolean>;
  clearAllMailboxEnrollments?(): Promise<boolean>;
  setBackgroundUpdatesEnabled?(enabled: boolean): Promise<string>;
  drainUpdateMailboxNow?(): Promise<boolean>;
  getMailboxStatus?(): Promise<string>;
  runMailboxSelfTest?(environmentId: string | null): Promise<string>;
  requestRole(role: string): Promise<{ role: string; held: boolean }>;
  openNativeScreen(screen: AndroidControlScreen): void;
  attachStudioPage?(viewTag: number): Promise<string | null>;
  releaseStudioPage?(): void;
  attachDictationModels?(viewTag: number): Promise<void>;
  releaseDictationModels?(): void;
  consumePendingNavigation(): Promise<string | null>;
  dispatchBridge(messageJson: string): Promise<string>;
  setThreadSyncEnabled?(enabled: boolean): Promise<boolean>;
  isBatterySaverOn?(): boolean;
  isThreadSyncEnabled?(): boolean;
  isThreadSyncHolding?(): boolean;
  setFloatingDictationBubbleEnabled?(enabled: boolean): Promise<boolean>;
  isFloatingDictationBubbleEnabled?(): boolean;
  setThreadDictationButtonEnabled?(enabled: boolean): Promise<boolean>;
  isThreadDictationButtonEnabled?(): boolean;
  isAccessibilityServiceEnabled?(): boolean;
  openAccessibilitySettings?(): void;
  hasHeadlessWindow?(): boolean;
  checkRecentUserInteraction?(windowMs: number, consume: boolean): boolean;
  dispatchVoiceTimelineAction?(action: string): boolean;
}

export interface AndroidMailboxStagedApk {
  readonly jobId: string;
  readonly target: "plus" | "lite";
  readonly packageName: string;
  readonly versionName: string | null;
  readonly versionCode: number;
  readonly notificationsDisabled: boolean;
}

export interface AndroidMailboxStatusSummary {
  readonly enabled: boolean;
  readonly enrolledCount: number;
  readonly enrollments: ReadonlyArray<{
    readonly environmentId: string;
    readonly clientId: string;
    readonly enrollmentId: string;
    readonly baseUrl: string;
    readonly expiresAt: string;
    readonly authRevoked: boolean;
  }>;
  readonly stagedApks: ReadonlyArray<AndroidMailboxStagedApk>;
  readonly periodicWorkState: string;
  readonly drainWorkState: string;
  readonly notificationsEnabled: boolean;
  readonly updateChannelAllowed: boolean;
  readonly ignoringBatteryOptimizations: boolean;
  readonly backgroundRestricted: boolean;
  readonly appStandbyBucket: number;
  readonly appStandbyBucketLabel: string;
  readonly canRequestPackageInstalls: boolean;
  readonly lastSync: {
    readonly lastAttemptAtMs: number | null;
    readonly lastSuccessAtMs: number | null;
    readonly lastHttpStatus: number | null;
    readonly lastError: string | null;
    readonly lastJobId: string | null;
    readonly lastOutcome: string | null;
  };
  readonly selfTestOk?: boolean;
  readonly nativePingOk?: boolean;
  readonly selfTestError?: string;
  readonly drainEnqueued?: boolean;
  readonly nativePing?: {
    readonly ok: boolean;
    readonly environmentId: string;
    readonly baseUrl: string;
    readonly clientId: string;
    readonly httpStatus?: number | null;
    readonly pendingCount?: number;
    readonly error?: string;
  };
}

export const ANDROID_BRIDGE_CAPABILITIES = [
  "status",
  "location",
  "query",
  "health",
  "notifications",
  "deviceAction",
  "apps",
  "launch",
  "open",
  "activity",
  "screenAction",
  "userActions",
  ...(typeof getNativeModule()?.hasHeadlessWindow === "function" ? ["headlessWindow"] : []),
  "files",
  "notify",
  "installApk",
  ...(typeof getNativeModule()?.importExpoUpdate === "function" ? ["importExpoUpdate"] : []),
  ...(nativeImageGen ? (["imageGen"] as const) : []),
  ...(typeof getNativeModule()?.saveMailboxEnrollment === "function" ? ["updateMailbox"] : []),
  "startIntent",
  "requestPermissions",
  "requestRole",
  "requestSpecial",
  "openHost",
  "listPages",
  "writePage",
  "deletePage",
  "saveWebApp",
  "openWebApp",
  "pinWebApp",
  "setPage",
  "show",
  "preview",
  "events",
] as const;

export interface AndroidBridgeDispatchReply {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

function getNativeModule(): NativeT3PlusAndroidControl | null {
  if (Platform.OS !== "android") return null;
  const mod = NativeModules.T3PlusAndroidControl as NativeT3PlusAndroidControl | undefined;
  return mod ?? null;
}

export function hasAndroidUpdateNotice() {
  return typeof getNativeModule()?.getUpdateNotice === "function";
}

export async function readAndroidUpdateNotice() {
  return (await getNativeModule()?.getUpdateNotice?.()) ?? null;
}

export function isAndroidControlAvailable(): boolean {
  return getNativeModule() !== null;
}

export function isThreadSyncControlAvailable(): boolean {
  return typeof getNativeModule()?.setThreadSyncEnabled === "function";
}

export function isAndroidBatterySaverOn(): boolean {
  return getNativeModule()?.isBatterySaverOn?.() === true;
}

export function subscribeAndroidBatterySaver(onChange: () => void): () => void {
  if (!getNativeModule()?.isBatterySaverOn) return () => {};
  const subscription = DeviceEventEmitter.addListener("t3PowerModeChanged", onChange);
  return () => subscription.remove();
}

export function subscribeAndroidThreadSync(onChange: () => void): () => void {
  if (!isThreadSyncControlAvailable()) return () => {};
  const unsubscribePower = subscribeAndroidBatterySaver(onChange);
  const hold = DeviceEventEmitter.addListener("t3ThreadSyncHoldChanged", onChange);
  return () => {
    hold.remove();
    unsubscribePower();
  };
}

export function isThreadSyncEnabled(): boolean {
  const read = getNativeModule()?.isThreadSyncEnabled;
  if (typeof read !== "function") return false;
  try {
    return read() === true;
  } catch {
    return false;
  }
}

export function isThreadSyncHolding(): boolean {
  const read = getNativeModule()?.isThreadSyncHolding;
  if (typeof read !== "function") return false;
  try {
    return read() === true;
  } catch {
    return false;
  }
}

export function checkRecentAndroidUserInteraction(windowMs: number, consume: boolean): boolean {
  const mod = getNativeModule();
  if (!mod?.checkRecentUserInteraction) return false;
  try {
    return mod.checkRecentUserInteraction(windowMs, consume) === true;
  } catch {
    return false;
  }
}

/** `null` when this native build predates direct dispatch; callers then use the view prop. */
export function dispatchAndroidVoiceTimelineAction(wrappedAction: string): boolean | null {
  const mod = getNativeModule();
  if (!mod?.dispatchVoiceTimelineAction) return null;
  try {
    return mod.dispatchVoiceTimelineAction(wrappedAction) === true;
  } catch {
    return false;
  }
}

export function setThreadSyncEnabled(enabled: boolean): Promise<boolean> {
  const write = getNativeModule()?.setThreadSyncEnabled;
  if (typeof write !== "function") return Promise.resolve(false);
  return write(enabled);
}

export async function getAndroidControlStatus(): Promise<AndroidControlStatusSummary | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  const raw = await mod.getStatus();
  return JSON.parse(raw) as AndroidControlStatusSummary;
}

/** Null in a build without this setting. */
export async function getAndroidAgentReads(): Promise<AndroidAgentReads | null> {
  return (await getNativeModule()?.getAgentReads?.()) ?? null;
}

export async function setAndroidAgentReads(
  kind: keyof AndroidAgentReads,
  on: boolean,
): Promise<AndroidAgentReads | null> {
  return (await getNativeModule()?.setAgentReads?.(kind, on)) ?? null;
}

function parseConsentStatus(raw: string | undefined): AndroidControlConsentStatus | null {
  return raw === undefined ? null : (JSON.parse(raw) as AndroidControlConsentStatus);
}

export async function getAndroidControlConsentStatus(): Promise<AndroidControlConsentStatus | null> {
  return parseConsentStatus(await getNativeModule()?.getControlConsentStatus?.());
}

export const ANDROID_ACCESS_HISTORY_KINDS = [
  "media",
  "contacts",
  "calendar",
  "messages",
  "call_log",
  "location",
  "health",
  "notifications",
  "files",
  "clipboard",
  "calendar_write",
] as const;

export type AndroidAccessHistoryKind = (typeof ANDROID_ACCESS_HISTORY_KINDS)[number];

export interface AndroidAccessHistoryEntry {
  readonly id: string;
  readonly kind: AndroidAccessHistoryKind;
  readonly atMs: number;
  readonly thread?: { readonly environmentId: string; readonly threadId: string };
  readonly threadTitle?: string;
  readonly environmentName?: string;
  readonly localPage?: boolean;
}

function parseAccessHistory(raw: string | undefined): AndroidAccessHistoryEntry[] | null {
  if (raw === undefined) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry, index) => {
    if (entry === null || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    if (
      typeof row.kind !== "string" ||
      !(ANDROID_ACCESS_HISTORY_KINDS as readonly string[]).includes(row.kind) ||
      typeof row.atMs !== "number"
    ) {
      return [];
    }
    const environmentId = typeof row.environmentId === "string" ? row.environmentId.trim() : "";
    const threadId = typeof row.threadId === "string" ? row.threadId.trim() : "";
    return [
      {
        id:
          typeof row.id === "string" && row.id.length > 0
            ? row.id
            : `${row.atMs}:${row.kind}:${index}`,
        kind: row.kind as AndroidAccessHistoryKind,
        atMs: row.atMs,
        thread:
          row.localPage !== true && environmentId && threadId
            ? { environmentId, threadId }
            : undefined,
        threadTitle: typeof row.threadTitle === "string" ? row.threadTitle : undefined,
        environmentName: typeof row.environmentName === "string" ? row.environmentName : undefined,
        localPage: row.localPage === true,
      },
    ];
  });
}

/** `null` when this native build predates the history. */
export async function getAndroidAccessHistory(): Promise<AndroidAccessHistoryEntry[] | null> {
  return parseAccessHistory(await getNativeModule()?.getAccessHistory?.());
}

export async function clearAndroidAccessHistory(): Promise<AndroidAccessHistoryEntry[] | null> {
  return parseAccessHistory(await getNativeModule()?.clearAccessHistory?.());
}

export async function stopAndroidControlConsent(): Promise<AndroidControlConsentStatus | null> {
  return parseConsentStatus(await getNativeModule()?.stopControlConsent?.());
}

export async function setAndroidControlConsentPaused(
  paused: boolean,
): Promise<AndroidControlConsentStatus | null> {
  return parseConsentStatus(await getNativeModule()?.setControlConsentPaused?.(paused));
}

export async function requestAndroidRole(
  role: "home",
): Promise<{ role: string; held: boolean } | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.requestRole(role);
}

export function openAndroidControlScreen(screen: AndroidControlScreen): void {
  getNativeModule()?.openNativeScreen(screen);
}

export function isFloatingDictationBubbleAvailable(): boolean {
  const mod = getNativeModule();
  return (
    typeof mod?.setFloatingDictationBubbleEnabled === "function" &&
    typeof mod.isFloatingDictationBubbleEnabled === "function"
  );
}

export function isFloatingDictationBubbleEnabled(): boolean {
  try {
    return getNativeModule()?.isFloatingDictationBubbleEnabled?.() === true;
  } catch {
    return false;
  }
}

export async function setFloatingDictationBubbleEnabled(enabled: boolean): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod?.setFloatingDictationBubbleEnabled) return false;
  return mod.setFloatingDictationBubbleEnabled(enabled);
}

/** The floating Stop and Screenshot of a dictation that goes on while another app is open. */
export function isThreadDictationButtonEnabled(): boolean {
  return getNativeModule()?.isThreadDictationButtonEnabled?.() === true;
}

export async function setThreadDictationButtonEnabled(enabled: boolean): Promise<boolean> {
  return (await getNativeModule()?.setThreadDictationButtonEnabled?.(enabled)) ?? false;
}

export function isAndroidAccessibilityEnabled(): boolean {
  try {
    return getNativeModule()?.isAccessibilityServiceEnabled?.() === true;
  } catch {
    return false;
  }
}

export function openAndroidAccessibilitySettings(): void {
  getNativeModule()?.openAccessibilitySettings?.();
}

export function dictationModels() {
  const mod = getNativeModule();
  if (!mod?.attachDictationModels) return null;
  return {
    attach: (tag: number) => mod.attachDictationModels!(tag),
    release: () => mod.releaseDictationModels?.(),
  };
}

/** False in an older T3Code+, which gives the phone's sound only to a window of its own. */
export function canAttachStudioPage(): boolean {
  return typeof getNativeModule()?.attachStudioPage === "function";
}

/**
 * Gives the next page in this WebView the phone's sound and files. Resolves with the studio page
 * that was pushed to the phone to be tried, if there is one.
 */
export async function attachStudioPage(viewTag: number): Promise<string | null> {
  return (await getNativeModule()?.attachStudioPage?.(viewTag)) ?? null;
}

/** Ends that once the WebView is gone. A WebView that is only hidden keeps it. */
export function releaseStudioPage(): void {
  getNativeModule()?.releaseStudioPage?.();
}

export function isAndroidUpdateMailboxAvailable(): boolean {
  const mod = getNativeModule();
  return (
    typeof mod?.saveMailboxEnrollment === "function" &&
    typeof mod.getMailboxPublicJwk === "function"
  );
}

export async function getAndroidMailboxPublicJwk(
  environmentId: string,
): Promise<PhoneBridgePublicJwk | null> {
  const mod = getNativeModule();
  if (!mod?.getMailboxPublicJwk) return null;
  const raw = await mod.getMailboxPublicJwk(environmentId);
  return JSON.parse(raw) as PhoneBridgePublicJwk;
}

export async function saveAndroidMailboxEnrollment(
  config: PhoneBridgeMailboxEnrollResult,
): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod?.saveMailboxEnrollment) return false;
  return mod.saveMailboxEnrollment(JSON.stringify(config));
}

export async function removeAndroidMailboxEnrollment(environmentId: string): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod?.removeMailboxEnrollment) return false;
  return mod.removeMailboxEnrollment(environmentId);
}

export async function clearAllAndroidMailboxEnrollments(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod?.clearAllMailboxEnrollments) return false;
  return mod.clearAllMailboxEnrollments();
}

export async function setAndroidBackgroundUpdatesEnabled(
  enabled: boolean,
): Promise<AndroidMailboxStatusSummary | null> {
  const mod = getNativeModule();
  if (!mod?.setBackgroundUpdatesEnabled) return null;
  const raw = await mod.setBackgroundUpdatesEnabled(enabled);
  return JSON.parse(raw) as AndroidMailboxStatusSummary;
}

export async function drainAndroidUpdateMailboxNow(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod?.drainUpdateMailboxNow) return false;
  return mod.drainUpdateMailboxNow();
}

export async function getAndroidMailboxStatus(): Promise<AndroidMailboxStatusSummary | null> {
  const mod = getNativeModule();
  if (!mod?.getMailboxStatus) return null;
  const raw = await mod.getMailboxStatus();
  return JSON.parse(raw) as AndroidMailboxStatusSummary;
}

export async function runAndroidMailboxSelfTest(
  environmentId: string | null = null,
): Promise<AndroidMailboxStatusSummary | null> {
  const mod = getNativeModule();
  if (!mod?.runMailboxSelfTest) return null;
  const raw = await mod.runMailboxSelfTest(environmentId);
  return JSON.parse(raw) as AndroidMailboxStatusSummary;
}

let bridgeSeq = 0;

export async function dispatchAndroidBridge(
  method: string,
  params?: Record<string, unknown>,
  caller?: PhoneBridgeRequestCaller,
): Promise<AndroidBridgeDispatchReply> {
  const mod = getNativeModule();
  if (!mod) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
    return { ok: false, error: "T3Code+ Android control module is not available on this device." };
  }
  if (method === "importExpoUpdate") {
    if (!mod.importExpoUpdate) {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
      return { ok: false, error: "Upgrade the T3Code+ APK to import signed updates." };
    }
    if (
      (params?.target !== "plus" && params?.target !== "lite") ||
      typeof params.url !== "string" ||
      typeof params.sha256 !== "string" ||
      typeof params.size !== "number" ||
      !Number.isSafeInteger(params.size)
    ) {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
      return { ok: false, error: "Invalid signed update offer." };
    }
    try {
      return {
        ok: true,
        result: await mod.importExpoUpdate(params.target, params.url, params.sha256, params.size),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (method === "imageGen") {
    if (!nativeImageGen) {
      return {
        ok: false,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
        error: "On-device image generation is not available on this device.",
      };
    }
    const action = params?.action;
    if (action === "status") {
      try {
        return { ok: true, result: await nativeImageGen.status() };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (action === "install") {
      try {
        await nativeImageGen.installModels();
        return { ok: true, result: {} };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (action === "generate") {
      if (typeof params?.prompt !== "string" || params.prompt.trim().length === 0) {
        // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
        return { ok: false, error: "prompt is required." };
      }
      const negativePrompt = typeof params.negativePrompt === "string" ? params.negativePrompt : "";
      const steps =
        typeof params.steps === "number" && Number.isFinite(params.steps) ? params.steps : 20;
      const seed =
        typeof params.seed === "number" && Number.isFinite(params.seed) ? params.seed : -1;
      try {
        const status = await nativeImageGen.status();
        if (!status.modelsReady) {
          await nativeImageGen.installModels();
        }
        const generated = await nativeImageGen.generate(params.prompt, negativePrompt, steps, seed);
        const { File } = await import("expo-file-system");
        const pngBase64 = await new File(generated.uri).base64();
        return {
          ok: true,
          result: {
            pngBase64,
            width: generated.width,
            height: generated.height,
            wallMs: generated.wallMs,
            mimeType: "image/png" as const,
          },
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
    return { ok: false, error: "Invalid imageGen action." };
  }
  const id = `t3c-${++bridgeSeq}`;
  // Servers send `startIntent`; APKs without the native alias only know `intent`.
  const wireMethod = method === "startIntent" ? "intent" : method;
  const wire = JSON.stringify({
    id,
    method: wireMethod,
    ...(params !== undefined ? { params } : {}),
    ...(caller !== undefined ? { caller } : {}),
  });
  try {
    const raw = await mod.dispatchBridge(wire);
    const parsed = JSON.parse(raw) as {
      ok?: boolean;
      result?: unknown;
      error?: string;
    };
    if (parsed.ok) {
      return { ok: true, result: parsed.result ?? {} };
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol error returned to server MCP agents
    return { ok: false, error: parsed.error ?? "Android bridge rejected the request." };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
