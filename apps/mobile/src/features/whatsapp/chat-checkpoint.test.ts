import { expect, it, vi } from "vite-plus/test";
import { createCheckpointSync, type ChatCheckpoint } from "./chat-checkpoint";

const chat = (id: string) => ({ id, name: id, unreadCount: 0 });
function memoryStore() {
  let saved: ChatCheckpoint | null = null;
  return {
    read: async () => saved,
    save: vi.fn(async (next: ChatCheckpoint) => {
      saved = next;
    }),
    clear: vi.fn(async () => {
      saved = null;
    }),
  };
}

it("rehydrates only live-authorized rows after app restart and reuses the on-disk cursor", async () => {
  const store = memoryStore();
  await createCheckpointSync(store)(undefined, async () => ({
    reset: true,
    cursor: "one",
    removed: [],
    upsert: [chat("kept"), chat("revoked")],
  }));
  const next = createCheckpointSync(store);
  const live = vi.fn(async () => ({
    reset: false,
    cursor: "two",
    removed: ["revoked"],
    upsert: [chat("new")],
  }));
  expect(await next(undefined, live)).toEqual({
    reset: true,
    cursor: "two",
    removed: [],
    upsert: [chat("kept"), chat("new")],
  });
  expect(live).toHaveBeenCalledWith("one");
  const unchanged = { reset: false, cursor: "two", removed: [], upsert: [] };
  expect(await next("two", async () => unchanged)).toEqual(unchanged);
  expect(store.save).toHaveBeenCalledTimes(2);
});

it("replaces an expired checkpoint and deletes it when the live grant is revoked", async () => {
  const store = memoryStore();
  await store.save({ cursor: "expired", upsert: [chat("old")] });
  const next = createCheckpointSync(store);
  const replacement = { reset: true, cursor: "new", removed: [], upsert: [chat("permitted")] };
  expect(await next(undefined, async () => replacement)).toEqual(replacement);
  await expect(
    next("new", async () => {
      throw Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  expect(await store.read()).toBeNull();
});
