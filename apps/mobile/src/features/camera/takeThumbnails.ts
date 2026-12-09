import { useEffect, useState } from "react";

import { nativeCamera } from "./nativeCamera";

// One request per take for the app's lifetime; the native side keeps the JPEG on disk.
const requests = new Map<string, Promise<string | null>>();
const resolved = new Map<string, string>();

function requestThumbnail(takeId: string): Promise<string | null> {
  const existing = requests.get(takeId);
  if (existing) return existing;
  const request = (nativeCamera?.takeThumbnail(takeId) ?? Promise.resolve(null)).then(
    (uri) => {
      if (uri) resolved.set(takeId, uri);
      else requests.delete(takeId);
      return uri;
    },
    () => {
      requests.delete(takeId);
      return null;
    },
  );
  requests.set(takeId, request);
  return request;
}

export function forgetThumbnail(takeId: string) {
  requests.delete(takeId);
  resolved.delete(takeId);
}

/** The take's poster frame, or null until it exists. Recording takes ask again once finished. */
export function useTakeThumbnail(takeId: string | undefined, ready: boolean): string | null {
  const [, setLoaded] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the native take store for the poster frame
  useEffect(() => {
    if (!takeId || !ready || resolved.has(takeId)) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = (attempt: number) =>
      void requestThumbnail(takeId).then((uri) => {
        if (!live) return;
        if (uri) setLoaded((count) => count + 1);
        // A frame grab can fail while the decoder is busy; one later try covers it.
        else if (attempt === 0) retry = setTimeout(() => load(1), 1500);
      });
    load(0);
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [takeId, ready]);
  return takeId ? (resolved.get(takeId) ?? null) : null;
}
