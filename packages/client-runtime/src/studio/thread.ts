import type { StudioPlace } from "./protocol.ts";

export type ThreadStudioRequest = Partial<StudioPlace>;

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
