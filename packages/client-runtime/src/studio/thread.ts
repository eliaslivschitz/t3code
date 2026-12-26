import { isCameraThread, isStudioThread } from "@t3tools/contracts";

import type { StudioPlace } from "./protocol.ts";

export type ThreadStudioRequest = Partial<StudioPlace>;

/**
 * Picks the Studio destination when opening Studio from inside a thread.
 * Regular threads default to the Threads pipeline rather than dropping into
 * whatever global Voice/Sound view was last opened from the main menu.
 */
export function defaultThreadStudioPlace(input: {
  readonly threadId: string;
  readonly env?: string | undefined;
  readonly lastPlace?: ThreadStudioRequest | undefined;
}): ThreadStudioRequest {
  const env = input.env ?? input.lastPlace?.env;
  if (input.lastPlace?.feature) {
    return { ...input.lastPlace, ...(env ? { env } : {}) };
  }
  if (isCameraThread(input.threadId)) {
    return { feature: "camera", ...(env ? { env } : {}) };
  }
  if (isStudioThread(input.threadId)) {
    return env ? { env } : {};
  }
  return { feature: "threads", ...(env ? { env } : {}) };
}

/** Only the nearest chat can own the canvas. Never cross a draft, another server or an
 * existing standalone studio (which may already have an open microphone). */
export function studioThread(
  stack:
    | {
        readonly routes: readonly { readonly name: string; readonly params?: object | undefined }[];
        readonly index: number;
      }
    | undefined,
  place?: ThreadStudioRequest,
) {
  if (!stack) return;
  for (let i = stack.index; i >= 0; i--) {
    const route = stack.routes[i];
    if (!route || route.name === "Studio" || route.name === "Home") return;
    if (route.name !== "Thread") continue;
    const params = route.params as Record<string, unknown> | undefined;
    if (
      !params ||
      params.draft ||
      params.inspector ||
      typeof params.threadId !== "string" ||
      !params.threadId ||
      typeof params.environmentId !== "string" ||
      !params.environmentId ||
      (place?.env !== undefined && place.env !== params.environmentId)
    )
      return;
    return {
      environmentId: params.environmentId,
      threadId: params.threadId,
      studio: { ...place, env: params.environmentId },
    };
  }
}
