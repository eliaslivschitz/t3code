import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";
import { selectHandoffImageResources } from "../../session-logic";
import type { useQuietThreadVisibleTurnItems } from "../../state/entities";
import { useAssetUrls } from "../../assets/assetUrls";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  clearOptimisticHandoffsForThread,
  dropOptimisticHandoff,
  loadedHandoffMessageIdsAtom,
  mountedOptimisticThreadsVersionAtom,
  mountOptimisticThread,
  optimisticUserMessagesStoreAtom,
  readThreadOptimisticUserMessages,
  type OptimisticBlobPreviews,
  type ThreadOptimisticUserMessages,
} from "./optimisticUserMessages";

interface AttachmentPreviewHandoffInput {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly serverVisibleTurnItems: ReturnType<typeof useQuietThreadVisibleTurnItems>;
  /** Blob preview slots of acknowledged messages, by message id; they stand in for the server's copy. */
  readonly handoff: ThreadOptimisticUserMessages["handoff"];
  readonly blobPreviews: OptimisticBlobPreviews;
}

/**
 * A sent image keeps showing its local blob preview until the server's copy has loaded, so the
 * timeline does not flash an empty frame. The handoff ends, and its blobs are revoked, once the
 * server previews load. Leaving the thread preserves blobs still owned by pending optimistic
 * messages so they survive A -> B -> A switches.
 */
export function useAttachmentPreviewHandoff(input: AttachmentPreviewHandoffInput) {
  const { environmentId, threadKey, serverVisibleTurnItems, blobPreviews } = input;
  const handoffByMessageId = input.handoff;

  // Track mount presence for offscreen reconciliation and revoke handed-off blobs when leaving.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mounted thread and revokes non-pending blob preview URLs when leaving a thread
  useEffect(() => {
    const unmount = mountOptimisticThread(threadKey);
    if (threadKey in appAtomRegistry.get(optimisticUserMessagesStoreAtom)) {
      appAtomRegistry.update(mountedOptimisticThreadsVersionAtom, (version) => version + 1);
    }
    return () => {
      unmount();
      const store = appAtomRegistry.get(optimisticUserMessagesStoreAtom);
      const kept = readThreadOptimisticUserMessages(store, threadKey).entries.map(
        (entry) => entry.message,
      );
      blobPreviews.revokeThreadExcept(threadKey, kept);
      appAtomRegistry.update(optimisticUserMessagesStoreAtom, (current) =>
        clearOptimisticHandoffsForThread(current, threadKey),
      );
      if (kept.length > 0) {
        appAtomRegistry.update(mountedOptimisticThreadsVersionAtom, (version) => version + 1);
      }
    };
  }, [blobPreviews, threadKey]);

  const serverAttachmentResources = selectHandoffImageResources(
    Object.keys(handoffByMessageId).length === 0
      ? undefined
      : serverVisibleTurnItems.flatMap(({ item }) =>
          item.type === "user_message"
            ? [{ id: item.messageId, role: "user" as const, attachments: item.attachments }]
            : [],
        ),
    handoffByMessageId,
  );
  const serverAttachmentUrls = useAssetUrls(environmentId, serverAttachmentResources);
  const serverAttachmentUrlById = new Map(
    serverAttachmentResources.flatMap((resource, index) => {
      const url = serverAttachmentUrls[index];
      return url ? [[resource.attachmentId, url] as const] : [];
    }),
  );

  // Each handoff whose paired server previews are all minted, as [messageId, serverUrls, blobUrls].
  const pendingPreloads: Array<readonly [MessageId, ReadonlyArray<string>, ReadonlyArray<string>]> =
    [];
  for (const row of serverVisibleTurnItems) {
    if (row.item.type !== "user_message") continue;
    const handoffUrls = handoffByMessageId[row.item.messageId];
    if (handoffUrls === undefined || row.item.attachments.length === 0) continue;
    const pairs = row.item.attachments
      .filter((attachment) => attachment.type === "image")
      .flatMap((attachment, imageIndex) => {
        const blobUrl = handoffUrls[imageIndex];
        return blobUrl ? [[serverAttachmentUrlById.get(attachment.id), blobUrl] as const] : [];
      });
    const serverPreviewUrls = pairs.flatMap(([serverUrl]) =>
      serverUrl === undefined || serverUrl.startsWith("blob:") ? [] : [serverUrl],
    );
    if (serverPreviewUrls.length === 0 || serverPreviewUrls.length !== pairs.length) continue;
    pendingPreloads.push([row.item.messageId, serverPreviewUrls, pairs.map(([, url]) => url)]);
  }
  const loadedHandoffMessageIds = useAtomValue(
    loadedHandoffMessageIdsAtom(JSON.stringify(pendingPreloads)),
  );
  const loadedHandoffSet =
    loadedHandoffMessageIds.length > 0 ? new Set(loadedHandoffMessageIds) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops preloaded blob handoffs from the shared store after the server images finish loading
  useEffect(() => {
    if (loadedHandoffMessageIds.length === 0) return;
    appAtomRegistry.update(optimisticUserMessagesStoreAtom, (store) =>
      loadedHandoffMessageIds.reduce(
        (next, messageId) => dropOptimisticHandoff(next, threadKey, messageId),
        store,
      ),
    );
  }, [loadedHandoffMessageIds, threadKey]);

  const timelineAttachmentUrlById = (() => {
    const urls = new Map(serverAttachmentUrlById);
    for (const row of serverVisibleTurnItems) {
      if (row.item.type !== "user_message") continue;
      if (loadedHandoffSet?.has(row.item.messageId)) continue;
      const handoffUrls = handoffByMessageId[row.item.messageId];
      if (handoffUrls === undefined) continue;
      let imageIndex = 0;
      for (const attachment of row.item.attachments) {
        if (attachment.type !== "image") continue;
        const handoffUrl = handoffUrls[imageIndex];
        imageIndex += 1;
        if (handoffUrl) urls.set(attachment.id, handoffUrl);
      }
    }
    return urls;
  })();
  return { timelineAttachmentUrlById };
}
