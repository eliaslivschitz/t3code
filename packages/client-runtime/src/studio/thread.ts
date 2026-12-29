import { CAMERA_THREAD_PREFIX, isCameraThread } from "@t3tools/contracts/cameraTakes";
import { isStudioThread } from "@t3tools/contracts/studioCanvases";

import type { StudioPlace } from "./protocol.ts";

export type ThreadStudioRequest = Partial<StudioPlace>;

const takeOf = (cameraThreadId: string) => cameraThreadId.slice(CAMERA_THREAD_PREFIX.length);

/**
 * Whether Studio itself opens inside this chat. The chat of a video has the canvas of that video
 * and the settings of the camera. Any other chat has only a canvas of its own settings, so
 * shortcuts to the pipelines never open there.
 */
export const hostsStudio = (threadId: string, place?: ThreadStudioRequest) =>
  isStudioThread(threadId) ||
  (isCameraThread(threadId) &&
    (place?.feature === "camera" || (place?.feature === "video" && place.at === takeOf(threadId))));

/**
 * Picks the Studio destination when opening Studio from inside a thread. The chat of a video always
 * comes back to that video, also after a visit to the settings of the camera.
 * Regular threads open the canvas of their own settings and nothing else.
 */
export function defaultThreadStudioPlace(input: {
  readonly threadId: string;
  readonly env?: string | undefined;
  readonly lastPlace?: ThreadStudioRequest | undefined;
}): ThreadStudioRequest {
  if (isCameraThread(input.threadId)) {
    const at = takeOf(input.threadId);
    return { feature: "video", at, ...(input.env ? { env: input.env } : {}) };
  }
  const env = input.env ?? input.lastPlace?.env;
  if (!isStudioThread(input.threadId)) {
    return { feature: "thread", at: input.threadId, ...(env ? { env } : {}) };
  }
  if (input.lastPlace?.feature) {
    return { ...input.lastPlace, ...(env ? { env } : {}) };
  }
  return env ? { env } : {};
}

/**
 * The one chat Studio always comes back to when no open chat owns the canvas. Archiving or deleting
 * it is how a person starts over. The newest wins, so a server with several settles on one.
 */
export function standingStudioThread<
  Thread extends {
    readonly id: string;
    readonly environmentId: string;
    readonly createdAt: string;
    readonly archivedAt: string | null;
  },
>(threads: ReadonlyArray<Thread>, env?: string): Thread | undefined {
  let standing: Thread | undefined;
  for (const thread of threads) {
    if (!isStudioThread(thread.id) || thread.archivedAt !== null) continue;
    if (env !== undefined && thread.environmentId !== env) continue;
    if (!standing || thread.createdAt > standing.createdAt) standing = thread;
  }
  return standing;
}

/** Only the nearest chat can own the canvas, when Studio opens inside it. Never cross a draft,
 * another server or an existing standalone studio (which may already have an open microphone). */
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
      !hostsStudio(params.threadId, place) ||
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
