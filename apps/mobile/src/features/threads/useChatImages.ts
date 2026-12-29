import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { chatOutputImagePaths, markdownImageSizeKey } from "@t3tools/shared/markdownLinks";
import { fetch } from "expo/fetch";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { privateChatImage } from "../../lib/privateChatImage";
import { refreshAssetUrl } from "../../state/assets";
import { usePreparedConnection } from "../../state/session";

function replyImages(environmentId: EnvironmentId, feed: readonly ThreadFeedEntry[]) {
  const images = new Map<
    string,
    { id: string; name: string; resource: Extract<AssetResource, { _tag: "tool-output-image" }> }
  >();
  for (const row of feed) {
    if (row.type !== "message" || row.message.role !== "assistant" || row.message.streaming)
      continue;
    const item = row.message.projectedItem?.item;
    if (item?.type !== "assistant_message") continue;
    const threadId = item.threadId;
    const itemId = item.id;
    for (const [index, path] of chatOutputImagePaths(row.message.text).entries()) {
      const resource = { _tag: "tool-output-image", threadId, itemId, index } as const;
      const id = JSON.stringify([environmentId, threadId, itemId, index, path]);
      images.set(path, { id, name: path.slice(path.lastIndexOf("/") + 1), resource });
    }
  }
  return images;
}

export function useChatImages(environmentId: EnvironmentId, feed: readonly ThreadFeedEntry[]) {
  const online = usePreparedConnection(environmentId)._tag === "Some";
  const candidates = useMemo(() => replyImages(environmentId, feed), [environmentId, feed]);
  const [saved, setSaved] = useState<ReadonlyMap<string, string>>(() => new Map());
  const pending = useEffectEvent(() =>
    [...candidates.values()].reverse().filter((image) => !saved.has(image.id)),
  );
  // Streaming text changes the feed on every token. Only new outputs should restart a transfer.
  const outputs = !candidates.size
    ? null
    : JSON.stringify([...candidates.values()].map((image) => image.id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirror finished replies to app-private storage even when the message is folded.
  useEffect(() => {
    if (!outputs) return;
    const images = pending();
    if (!images.length) return;
    const request = new AbortController();
    const { signal } = request;
    async function save() {
      for (const image of images) {
        if (signal.aborted) return;
        const uri = await privateChatImage(
          environmentId,
          image.id,
          image.name,
          async () => {
            if (!online) return null;
            const url = await refreshAssetUrl(environmentId, image.resource, signal);
            if (!url) return null;
            const response = await fetch(url, { signal });
            if (!response.ok || Number(response.headers.get("content-length")) > 16 * 1024 * 1024)
              return null;
            return new Uint8Array(await response.arrayBuffer());
          },
          signal,
        ).catch(() => null);
        if (uri && !signal.aborted) setSaved((current) => new Map(current).set(image.id, uri));
      }
    }
    void save();
    return () => request.abort();
  }, [outputs, environmentId, online]);
  return (href: string) => {
    const image = candidates.get(markdownImageSizeKey(href).replaceAll("\\", "/"));
    if (!image) return null;
    const uri = saved.get(image.id);
    const extension = image.name.split(".").at(-1)?.toLowerCase();
    const mimeType = extension === "jpg" ? "image/jpeg" : "image/" + extension;
    return { name: image.name, resource: image.resource, uri, mimeType };
  };
}
