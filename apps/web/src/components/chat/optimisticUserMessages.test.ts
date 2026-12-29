import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  SEQUENCE_LESS_ACK_TTL_MS,
} from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ChatMessage } from "../../types";
import {
  acknowledgeOptimisticUserMessage,
  applyOptimisticUserMessagesAction,
  clearOptimisticHandoffsForThread,
  createOptimisticBlobPreviews,
  createOptimisticUserMessagesCleanupAtom,
  dropOptimisticHandoff,
  type OptimisticUserMessagesStore,
  readThreadOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./optimisticUserMessages";

const threadA = "env-1:thread-a";
const threadB = "env-1:thread-b";

function message(id: string, ...previewUrls: string[]): ChatMessage {
  return {
    id: MessageId.make(id),
    role: "user",
    text: id,
    runId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    streaming: false,
    ...(previewUrls.length > 0
      ? {
          attachments: previewUrls.map((previewUrl, index) => ({
            type: "image",
            id: `${id}-image-${index}`,
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 1,
            previewUrl,
          })),
        }
      : {}),
  } as ChatMessage;
}

const visibleUserMessage = (id: string) => ({
  item: { type: "user_message" as const, messageId: MessageId.make(id), status: "completed" },
});

describe("optimistic user messages", () => {
  it("retires acknowledged messages via visible turn items or receipt sequence and keeps handoffs", () => {
    let store: OptimisticUserMessagesStore = {};
    store = applyOptimisticUserMessagesAction(store, threadA, [
      message("m1"),
      message("m2", "blob:two"),
      // A draft image restored after a reload previews from a data URL, not a blob.
      message("m3", "data:image/png;base64,AA==", "blob:three"),
    ]);

    // Bare projection.messages without a visible user_message item or receipt sequence must not retire.
    store = reconcileOptimisticUserMessages(store, threadA, {
      sequence: 10,
      status: "live",
      visibleTurnItems: [],
      messages: [{ id: MessageId.make("m1") }],
      runs: [{ status: "running", userMessageId: MessageId.make("m1") }],
    });
    expect(readThreadOptimisticUserMessages(store, threadA).entries).toHaveLength(3);

    // Receipt sequence is authoritative for m1; visible user_message items retire m2 and m3.
    store = acknowledgeOptimisticUserMessage(store, threadA, MessageId.make("m1"), {
      sequence: 12,
    });
    store = reconcileOptimisticUserMessages(store, threadA, {
      sequence: 11,
      status: "live",
      visibleTurnItems: [
        visibleUserMessage("m1"),
        visibleUserMessage("m2"),
        visibleUserMessage("m3"),
      ],
      runs: [],
    });
    expect(
      readThreadOptimisticUserMessages(store, threadA).entries.map((entry) => entry.message.id),
    ).toEqual([MessageId.make("m1")]);

    store = reconcileOptimisticUserMessages(store, threadA, {
      sequence: 12,
      status: "live",
      visibleTurnItems: [],
      runs: [],
    });
    expect(readThreadOptimisticUserMessages(store, threadA).entries).toEqual([]);
    expect(readThreadOptimisticUserMessages(store, threadA).handoff).toEqual({
      m2: ["blob:two"],
      m3: [null, "blob:three"],
    });

    // A cancelled queued run or a rewind removes the server's copy again; retired rows stay gone.
    store = reconcileOptimisticUserMessages(store, threadA, {
      sequence: 13,
      status: "live",
      visibleTurnItems: [],
      runs: [],
    });
    expect(readThreadOptimisticUserMessages(store, threadA).entries).toEqual([]);

    store = dropOptimisticHandoff(store, threadA, MessageId.make("m2"));
    store = dropOptimisticHandoff(store, threadA, MessageId.make("m3"));
    expect(readThreadOptimisticUserMessages(store, threadA).handoff).toEqual({});
    expect(store).toEqual({});
  });

  it("preserves optimistic messages across A -> B -> A thread switches until thread A catches up", () => {
    let store: OptimisticUserMessagesStore = {};
    const sentA = message("a1", "blob:a1");
    store = applyOptimisticUserMessagesAction(store, threadA, [sentA]);

    // Switching to thread B reconciles B only and leaves thread A's pending send intact.
    store = reconcileOptimisticUserMessages(store, threadB, {
      sequence: 20,
      status: "live",
      visibleTurnItems: [],
      runs: [],
    });
    expect(readThreadOptimisticUserMessages(store, threadB).entries).toEqual([]);

    // Receipt for thread A arrives while viewing thread B.
    store = acknowledgeOptimisticUserMessage(store, threadA, sentA.id, { sequence: 15 });

    // Returning to thread A while it is still at sequence 14 keeps the sent message visible.
    store = reconcileOptimisticUserMessages(store, threadA, {
      sequence: 14,
      status: "synchronizing",
      visibleTurnItems: [],
      runs: [],
    });
    expect(
      readThreadOptimisticUserMessages(store, threadA).entries.map((entry) => entry.message),
    ).toEqual([sentA]);

    // Once thread A catches up to sequence 15, the optimistic row retires cleanly.
    store = reconcileOptimisticUserMessages(store, threadA, {
      sequence: 15,
      status: "live",
      visibleTurnItems: [visibleUserMessage("a1")],
      runs: [],
    });
    expect(readThreadOptimisticUserMessages(store, threadA).entries).toEqual([]);
  });

  it("keeps pending message blob previews alive on thread leave while revoking stale handoffs", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    try {
      const previews = createOptimisticBlobPreviews();
      const pending = message("a1", "blob:pending");
      const done = message("a2", "blob:done");
      previews.track(threadA, pending);
      previews.track(threadA, done);

      let store: OptimisticUserMessagesStore = {};
      store = applyOptimisticUserMessagesAction(store, threadA, [pending, done]);
      store = acknowledgeOptimisticUserMessage(store, threadA, done.id, { sequence: 5 });
      store = reconcileOptimisticUserMessages(store, threadA, {
        sequence: 5,
        status: "live",
        visibleTurnItems: [visibleUserMessage("a2")],
        runs: [],
      });
      previews.handOff(readThreadOptimisticUserMessages(store, threadA).handoff);

      // Leaving thread A revokes done's handed-off blob but keeps pending's blob for return.
      const kept = readThreadOptimisticUserMessages(store, threadA).entries.map((e) => e.message);
      previews.revokeThreadExcept(threadA, kept);
      store = clearOptimisticHandoffsForThread(store, threadA);

      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith("blob:done");
      expect(readThreadOptimisticUserMessages(store, threadA).entries).toHaveLength(1);
      expect(readThreadOptimisticUserMessages(store, threadA).handoff).toEqual({});
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it("does not retire sequence-less acks on unrelated sequence advances, and retires on positive evidence or TTL", () => {
    let store: OptimisticUserMessagesStore = {};
    const sent = message("m-seqless");
    store = applyOptimisticUserMessagesAction(store, threadA, [sent]);
    store = acknowledgeOptimisticUserMessage(store, threadA, sent.id, {
      acknowledgedAtMs: 1_000,
    });

    // Unrelated event advances sequence 7 -> 8 with no visible item or run -> stays visible.
    store = reconcileOptimisticUserMessages(
      store,
      threadA,
      {
        sequence: 8,
        status: "live",
        visibleTurnItems: [],
        runs: [],
        messages: [],
      },
      { nowMs: 5_000 },
    );
    expect(readThreadOptimisticUserMessages(store, threadA).entries).toHaveLength(1);

    // Past the 10-minute live TTL while absent -> retired cleanly.
    store = reconcileOptimisticUserMessages(
      store,
      threadA,
      {
        sequence: 8,
        status: "live",
        visibleTurnItems: [],
        runs: [],
        messages: [],
      },
      { nowMs: 1_000 + SEQUENCE_LESS_ACK_TTL_MS },
    );
    expect(readThreadOptimisticUserMessages(store, threadA).entries).toEqual([]);
  });

  it("reconciles offscreen optimistic messages, cleans up removed threads/envs, and revokes blobs", () => {
    vi.useFakeTimers();
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const registry = AtomRegistry.make();
    try {
      const envId = EnvironmentId.make("env-1");
      const threadIdA = ThreadId.make("thread-a");
      const threadIdB = ThreadId.make("thread-b");
      const keyA = scopedThreadKey({ environmentId: envId, threadId: threadIdA });
      const keyB = scopedThreadKey({ environmentId: envId, threadId: threadIdB });
      let fakeNow = 10_000;

      const storeAtom = Atom.make<OptimisticUserMessagesStore>({});
      const catalogAtom = Atom.make<EnvironmentCatalogState>({
        isReady: true,
        entries: new Map([
          [
            envId,
            {
              target: new PrimaryConnectionTarget({
                environmentId: envId,
                label: "Env",
                httpBaseUrl: "https://example.test",
                wsBaseUrl: "wss://example.test",
              }),
              enabled: true,
              profile: Option.none(),
            },
          ],
        ]),
      });
      const shellAtom = Atom.make<EnvironmentShellState>(EMPTY_SHELL_STATE);
      const threadStates = new Map<
        ThreadId,
        Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState, never>>
      >([
        [
          threadIdA,
          Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState, never>>(
            AsyncResult.success<EnvironmentThreadState>({
              ...EMPTY_ENVIRONMENT_THREAD_STATE,
              status: "synchronizing",
              sequence: 1,
            }),
          ),
        ],
        [
          threadIdB,
          Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState, never>>(
            AsyncResult.success<EnvironmentThreadState>({
              ...EMPTY_ENVIRONMENT_THREAD_STATE,
              status: "live",
              sequence: 5,
              data: Option.some({
                visibleTurnItems: [],
                runs: [],
                messages: [],
              } as unknown as NonNullable<Option.Option.Value<EnvironmentThreadState["data"]>>),
            }),
          ),
        ],
      ]);
      const previews = createOptimisticBlobPreviews();
      const forgotten: string[] = [];

      const cleanupAtom = createOptimisticUserMessagesCleanupAtom({
        catalogValueAtom: catalogAtom,
        shellStateValueAtom: () => shellAtom,
        threadStateAtom: (_env, id) => threadStates.get(id)!,
        storeAtom,
        blobPreviews: previews,
        isThreadMounted: () => false,
        onForgetThread: (key) => forgotten.push(key),
        now: () => fakeNow,
      });
      const unmount = registry.mount(cleanupAtom);

      // 1. Offscreen thread A catches up to receipt sequence -> retires AND revokes blob without handoff.
      const msgA = message("a1", "blob:offscreen-a1");
      previews.track(keyA, msgA);
      registry.update(storeAtom, (store) =>
        acknowledgeOptimisticUserMessage(
          applyOptimisticUserMessagesAction(store, keyA, [msgA]),
          keyA,
          msgA.id,
          { sequence: 4 },
        ),
      );
      expect(readThreadOptimisticUserMessages(registry.get(storeAtom), keyA).entries).toHaveLength(
        1,
      );

      registry.set(
        threadStates.get(threadIdA)!,
        AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "live", sequence: 4 }),
      );
      expect(readThreadOptimisticUserMessages(registry.get(storeAtom), keyA).entries).toEqual([]);
      expect(readThreadOptimisticUserMessages(registry.get(storeAtom), keyA).handoff).toEqual({});
      expect(revokeSpy).toHaveBeenCalledWith("blob:offscreen-a1");

      // 2. Sequence-less entry on offscreen live thread B expires after TTL and revokes blob.
      const msgB = message("b1", "blob:ttl-b1");
      previews.track(keyB, msgB);
      registry.update(storeAtom, (store) =>
        acknowledgeOptimisticUserMessage(
          applyOptimisticUserMessagesAction(store, keyB, [msgB]),
          keyB,
          msgB.id,
          { acknowledgedAtMs: fakeNow },
        ),
      );
      expect(readThreadOptimisticUserMessages(registry.get(storeAtom), keyB).entries).toHaveLength(
        1,
      );

      fakeNow += SEQUENCE_LESS_ACK_TTL_MS;
      vi.advanceTimersByTime(SEQUENCE_LESS_ACK_TTL_MS);
      expect(readThreadOptimisticUserMessages(registry.get(storeAtom), keyB).entries).toEqual([]);
      expect(revokeSpy).toHaveBeenCalledWith("blob:ttl-b1");

      // 3. Thread removed in shell cleans up bucket, revokes blobs, and forgets timeline cache.
      const msgRemoved = message("a2", "blob:removed-a2");
      previews.track(keyA, msgRemoved);
      registry.update(storeAtom, (store) =>
        applyOptimisticUserMessagesAction(store, keyA, [msgRemoved]),
      );
      registry.set(shellAtom, {
        ...EMPTY_SHELL_STATE,
        removedAt: new Map([[threadIdA, 10]]),
      });
      expect(registry.get(storeAtom)[keyA]).toBeUndefined();
      expect(revokeSpy).toHaveBeenCalledWith("blob:removed-a2");
      expect(forgotten).toContain(keyA);

      // 4. Environment removed from catalog cleans up remaining threads and revokes blobs.
      const msgEnvGone = message("b2", "blob:env-gone-b2");
      previews.track(keyB, msgEnvGone);
      registry.update(storeAtom, (store) =>
        applyOptimisticUserMessagesAction(store, keyB, [msgEnvGone]),
      );
      registry.set(catalogAtom, { isReady: true, entries: new Map() });
      expect(registry.get(storeAtom)).toEqual({});
      expect(revokeSpy).toHaveBeenCalledWith("blob:env-gone-b2");
      expect(forgotten).toContain(keyB);

      unmount();
    } finally {
      registry.dispose();
      revokeSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
