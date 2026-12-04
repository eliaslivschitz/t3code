import { buildPairingUrl } from "./pairing";

export interface LitePairRequest {
  readonly environmentId: string;
  readonly generation: number;
}

export type LitePairResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: string };

export type LitePairErrorKey = "plus_missing" | "not_connected" | "denied" | "timeout" | "failed";

export interface PreparedBaseUrlSource {
  readonly get: () => string | null;
  readonly subscribe: (listener: (url: string | null) => void) => () => void;
}

export function parseLitePairRequest(value: unknown): LitePairRequest | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as { environmentId?: unknown; generation?: unknown };
    if (typeof parsed.environmentId !== "string" || typeof parsed.generation !== "number") return null;
    if (!Number.isInteger(parsed.generation)) return null;
    return { environmentId: parsed.environmentId, generation: parsed.generation };
  } catch {
    return null;
  }
}

export function pairingUrlForLite(httpBaseUrl: string, credential: string): string | null {
  const token = credential.trim();
  if (!token) return null;
  let origin: string;
  try {
    const url = new URL(httpBaseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    origin = url.origin;
  } catch {
    return null;
  }
  const pairingUrl = buildPairingUrl(origin, token);
  return pairingUrl.includes("#token=") ? pairingUrl : null;
}

export function litePairErrorKey(error: unknown): LitePairErrorKey {
  const code = readString(error, "code");
  const message = readString(error, "message");
  if (code === "PLUS_MISSING") return "plus_missing";
  if (message === "not_connected" || message === "environment_mismatch") return "not_connected";
  if (message === "denied") return "denied";
  if (message === "timeout" || message === "cancelled") return "timeout";
  return "failed";
}

function readString(error: unknown, field: "code" | "message"): string {
  if (error instanceof Error && field === "message") return error.message;
  if (!error || typeof error !== "object" || !(field in error)) return "";
  const value = (error as { readonly code?: unknown; readonly message?: unknown })[field];
  return typeof value === "string" ? value : "";
}

/** Keeps the source subscribed until a URL arrives or the wait ends. A sync listener is armed after subscribe returns. */
export function watchPreparedBaseUrl(
  source: PreparedBaseUrlSource,
  timeoutMs: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    let pending: string | null = null;
    let armed = false;
    let unsubscribe = () => {};
    const finish = (url: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(url);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    unsubscribe = source.subscribe((url) => {
      if (!url) return;
      pending = url;
      if (armed) finish(url);
    });
    armed = true;
    const initial = source.get() ?? pending;
    if (initial) finish(initial);
  });
}

export async function fulfillLitePairRequest(
  request: LitePairRequest,
  deps: {
    readonly baseUrl: (environmentId: string) => Promise<string | null>;
    readonly mint: (environmentId: string) => Promise<string>;
    readonly finish: (generation: number, result: LitePairResult) => Promise<void>;
  },
): Promise<void> {
  const fail = (reason: string) => deps.finish(request.generation, { ok: false, reason });
  try {
    if (!request.environmentId) {
      await fail("not_connected");
      return;
    }
    const baseUrl = await deps.baseUrl(request.environmentId);
    if (!baseUrl) {
      await fail("not_connected");
      return;
    }
    const url = pairingUrlForLite(baseUrl, await deps.mint(request.environmentId));
    if (!url) {
      await fail("mint_failed");
      return;
    }
    await deps.finish(request.generation, { ok: true, url });
  } catch {
    await fail("mint_failed").catch(() => {});
  }
}
