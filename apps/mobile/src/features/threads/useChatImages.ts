import type { AssetResource } from "@t3tools/contracts/assets";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { chatOutputImagePaths, markdownImageSizeKey } from "@t3tools/shared/markdownLinks";
import { fetch } from "expo/fetch";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { privateChatImage, downloadChatImage } from "../../lib/privateChatImage";
import { refreshAssetUrl } from "../../state/assets";
import { usePreparedConnection } from "../../state/session";

type ImageReply = Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">;
function replyImageKey(reply: ImageReply, path: string) {
  return JSON.stringify([reply.sourceThreadId, reply.sourceItemId, path]);
}

function replyImages(environmentId: EnvironmentId, feed: readonly ThreadFeedEntry[]) {
  const images = new Map<
    string,
    { id: string; name: string; resource: Extract<AssetResource, { _tag: "tool-output-image" }> }
  >();
  for (const row of feed) {
    if (row.type !== "message" || row.message.role !== "assistant" || row.message.streaming)
      continue;
    const reply = row.message.projectedItem;
    if (reply?.item.type !== "assistant_message") continue;
    const item = reply.item;
    const threadId = item.threadId;
    const itemId = item.id;
    for (const [index, path] of chatOutputImagePaths(row.message.text).entries()) {
      const resource = { _tag: "tool-output-image", threadId, itemId, index } as const;
      const id = JSON.stringify([environmentId, threadId, itemId, index, path]);
      images.set(replyImageKey(reply, path), {
        id,
        name: path.slice(path.lastIndexOf("/") + 1),
        resource,
      });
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
            return downloadChatImage(async () => {
              const url = await refreshAssetUrl(environmentId, image.resource, signal);
              return url ? fetch(url, { signal }) : null;
            }, signal);
          },
          signal,
        ).catch(() => null);
        if (uri && !signal.aborted) setSaved((current) => new Map(current).set(image.id, uri));
      }
    }
    void save();
    return () => request.abort();
  }, [outputs, environmentId, online]);
  return (href: string, reply?: ImageReply) => {
    if (!reply) return null;
    const image = candidates.get(
      replyImageKey(reply, markdownImageSizeKey(href).replaceAll("\\", "/")),
    );
    if (!image) return null;
    const uri = saved.get(image.id);
    const extension = image.name.split(".").at(-1)?.toLowerCase();
    const mimeType = extension === "jpg" ? "image/jpeg" : "image/" + extension;
    return { name: image.name, resource: image.resource, uri, mimeType };
  };
}
