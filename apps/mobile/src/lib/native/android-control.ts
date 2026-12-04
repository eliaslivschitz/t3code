import { NativeModules, Platform } from "react-native";

export type AndroidControlScreen = "roles" | "permissions" | "apps" | "webapps";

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

interface NativeT3PlusAndroidControl {
  getStatus(): Promise<string>;
  importExpoUpdate?(
    target: "plus" | "lite",
    url: string,
    sha256: string,
    size: number,
  ): Promise<string>;
  requestRole(role: string): Promise<{ role: string; held: boolean }>;
  openNativeScreen(screen: AndroidControlScreen): void;
  consumePendingNavigation(): Promise<string | null>;
  dispatchBridge(messageJson: string): Promise<string>;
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
  "files",
  "notify",
  "installApk",
  ...(typeof getNativeModule()?.importExpoUpdate === "function" ? ["importExpoUpdate"] : []),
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

export function isAndroidControlAvailable(): boolean {
  return getNativeModule() !== null;
}

export async function getAndroidControlStatus(): Promise<AndroidControlStatusSummary | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  const raw = await mod.getStatus();
  return JSON.parse(raw) as AndroidControlStatusSummary;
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

let bridgeSeq = 0;

export async function dispatchAndroidBridge(
  method: string,
  params?: Record<string, unknown>,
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
  const id = `t3c-${++bridgeSeq}`;
  const wire = JSON.stringify({
    id,
    method,
    ...(params !== undefined ? { params } : {}),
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
