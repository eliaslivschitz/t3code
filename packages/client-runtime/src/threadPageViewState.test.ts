import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPageStoredView, ThreadPageViewSnapshot } from "@t3tools/shared/threadPage";
import { expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "./environment/scoped.ts";
import {
  createThreadPageViewStore,
  MAX_THREAD_PAGE_VIEWS,
  threadPageViewFor,
  type ThreadPageViewSession,
} from "./threadPageViewState.ts";

const environmentId = EnvironmentId.make("env");
const thread = (id: string): ScopedThreadRef => ({ environmentId, threadId: ThreadId.make(id) });

const at = (y: number): ThreadPageViewSnapshot => ({
  scroll: { x: 0, y },
  containers: [],
  details: [],
  controls: [],
});

function setup() {
  const saved = new Map<string, string>();
  const store = createThreadPageViewStore({
    load: (ref) => saved.get(scopedThreadKey(ref)) ?? null,
    save: (ref, payload) => void saved.set(scopedThreadKey(ref), payload),
  });
  return { saved, store };
}

const save = (session: ThreadPageViewSession, load: string, seq: number, y: number, final = true) =>
  session.receive({ type: "save", load, seq, final, snapshot: at(y) }, () => {});

/** What a page that loads now gets back. */
const restored = (session: ThreadPageViewSession, load: string) => {
  const reply = vi.fn();
  session.receive({ type: "ready", load }, reply);
  expect(reply).toHaveBeenCalledOnce();
  return reply.mock.lastCall?.[0].params.snapshot as ThreadPageViewSnapshot | null;
};

it("keeps the newest view of the load on screen, also for the next start of the app", () => {
  const { saved, store } = setup();
  const session = store.open(thread("a"), "r1");
  expect(restored(session, "first")).toBeNull();
  save(session, "first", 2, 200);
  save(session, "first", 1, 100);
  expect(restored(session, "second")?.scroll.y).toBe(200);
  // The renderer that died may still have something on its way.
  save(session, "first", 3, 300);
  expect(restored(store.open(thread("a"), "r1"), "third")?.scroll.y).toBe(200);
  expect(restored(store.open(thread("b"), "r1"), "other")).toBeNull();

  save(session, "second", 1, 400, false);
  store.flush();
  const next = createThreadPageViewStore({
    load: (ref) => saved.get(scopedThreadKey(ref)) ?? null,
    save: () => {},
  });
  expect(restored(next.open(thread("a"), "r1"), "fourth")?.scroll.y).toBe(400);
});

it("does not put a slowly read view over what the reader did meanwhile", async () => {
  const stored = JSON.stringify({ version: 1, fileRevision: "r1", savedAt: 1, snapshot: at(900) });
  const reads: Array<(payload: string | null) => void> = [];
  const store = createThreadPageViewStore({
    load: () => new Promise((resolve) => reads.push(resolve)),
    save: () => {},
  });
  const session = store.open(thread("a"), "r1");
  const reply = vi.fn();
  session.receive({ type: "ready", load: "one" }, reply);
  save(session, "one", 1, 50);
  reads[0]!(stored);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
  expect(reply.mock.lastCall?.[0].params.snapshot.scroll.y).toBe(50);

  // Deleted while it was read.
  const deleted = store.open(thread("b"), "r1");
  const late = vi.fn();
  deleted.receive({ type: "ready", load: "one" }, late);
  store.remove(thread("b"));
  reads[1]!(stored);
  await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
  expect(late.mock.lastCall?.[0].params.snapshot).toBeNull();
});

it("drops the view of a deleted thread, whatever its open page still says", () => {
  const { saved, store } = setup();
  const removed = store.open(thread("a"), "r1");
  const cleared = store.open(thread("b"), "r1");
  for (const session of [removed, cleared]) {
    restored(session, "one");
    save(session, "one", 1, 100, false);
  }
  store.remove(thread("a"));
  store.clear(environmentId);
  store.flush();
  for (const session of [removed, cleared]) save(session, "one", 2, 200);
  expect([...saved.keys()]).toEqual([]);
});

it("forgets the threads used longest ago", () => {
  const store = createThreadPageViewStore({ load: () => null, save: () => {} });
  for (let index = 0; index <= MAX_THREAD_PAGE_VIEWS; index += 1) {
    const session = store.open(thread(`t${index}`), "r1");
    restored(session, "one");
    save(session, "one", 1, index + 1);
    // The first one stays in use.
    restored(store.open(thread("t0"), "r1"), "again");
  }
  expect(restored(store.open(thread("t0"), "r1"), "two")?.scroll.y).toBe(1);
  expect(restored(store.open(thread("t1"), "r1"), "two")).toBeNull();
  expect(restored(store.open(thread("t2"), "r1"), "two")?.scroll.y).toBe(3);
});

it("gives a rewritten page only what its author marked as lasting", () => {
  const control = { is: "input:search", kind: "value", value: "open" } as const;
  const snapshot: ThreadPageViewSnapshot = {
    scroll: { x: -20, y: 700 },
    containers: [
      { key: "p:list", is: "div", x: 0, y: 5 },
      { key: "s:div:2[]", is: "div", x: 0, y: 9 },
    ],
    details: [{ key: "i:more", is: "details", open: true }],
    controls: [
      { key: "p:filter", ...control },
      { key: "i:search", ...control },
      { key: "s:input:1[]", ...control },
    ],
    page: { state: 1 },
  };
  const view: ThreadPageStoredView = { version: 1, fileRevision: "r1", savedAt: 1, snapshot };
  const { scroll } = snapshot;

  expect(threadPageViewFor(view, "r1")).toEqual(snapshot);
  expect(threadPageViewFor(view, "r2")).toEqual({
    scroll,
    containers: [snapshot.containers[0]],
    details: [],
    controls: [snapshot.controls[0]],
  });
  const versioned = { ...snapshot, page: { version: "1", state: 1 } };
  expect(threadPageViewFor({ ...view, snapshot: versioned }, "r2").page).toEqual(versioned.page);
  const onlyScroll = { scroll, containers: [], details: [], controls: [] };
  expect(threadPageViewFor(view, undefined)).toEqual(onlyScroll);
  expect(threadPageViewFor({ version: 1, savedAt: 1, snapshot }, "r1")).toEqual(onlyScroll);
});
