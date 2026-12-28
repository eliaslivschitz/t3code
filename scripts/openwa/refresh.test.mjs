import * as NodeAssert from "node:assert/strict";
import { afterEach, it, vi } from "vite-plus/test";
import { createChatIndex, createRefresh, mergeNewestPage } from "./refresh.mjs";

afterEach(() => {
  vi.useRealTimers();
});

it("a parked document sends no reads and resumes once after both authorization reads", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 0 });
  const reads = [];
  const first = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const loop = createRefresh({
    refreshRoom: async () => reads.push("room"),
    validated: ready.resolve,
    failed: ready.reject,
  });
  loop.registerList(async () => {
    reads.push("list");
    return first.promise;
  });
  loop.setActive(false, 1);
  vi.advanceTimersByTime(120_000);
  NodeAssert.deepEqual(reads, []);
  loop.setActive(true, 2);
  vi.advanceTimersByTime(0);
  NodeAssert.deepEqual(reads, ["list"]);
  loop.setActive(false, 3);
  first.resolve(true);
  await new Promise(setImmediate);
  NodeAssert.deepEqual(reads, ["list"]);
  loop.setActive(true, 4);
  vi.advanceTimersByTime(0);
  NodeAssert.equal(await ready.promise, 4);
  NodeAssert.deepEqual(reads, ["list", "list", "room"]);
});

const rows = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ id: String(from + i) }));

it("head refresh retains loaded history across the shifted page boundary", () => {
  const before = {
    pages: [
      { db: rows(51, 100), history: [], fetched: 50 },
      { db: rows(1, 50), history: [], fetched: 50 },
    ],
    pageParams: [0, "51"],
  };
  const next = mergeNewestPage(before, rows(54, 103).reverse());
  NodeAssert.equal(next.pages[2], before.pages[1]);
  NodeAssert.deepEqual(next.pages[1].db, rows(51, 53));
  NodeAssert.deepEqual(next.pageParams, [0, "54", "51"]);
  NodeAssert.deepEqual(next.pages[0].db, rows(54, 103));
  NodeAssert.deepEqual(mergeNewestPage(next, rows(106, 155).reverse()).pageParams, [0]);
});

it("an inbox applies changed and revoked rows without rereading the baseline", async () => {
  const requests = [];
  const deleted = [];
  const boot = Promise.withResolvers();
  const responses = [
    boot.promise,
    { reset: false, cursor: "2", upsert: [{ id: "a", name: "renamed" }], removed: ["b"] },
    { reset: false, cursor: "3", upsert: [], removed: [] },
    { reset: true, cursor: "4", upsert: [{ id: "c" }], removed: [] },
  ];
  const index = createChatIndex(
    (input) => {
      requests.push(input);
      return responses.shift();
    },
    (ids) => deleted.push(...ids),
  );
  const initial = index.sync();
  const same = index.sync();
  const resume = index.sync(true);
  NodeAssert.deepEqual(requests, [{}]);
  boot.resolve({ reset: true, cursor: "1", upsert: [{ id: "a" }, { id: "b" }], removed: [] });
  await Promise.all([initial, same, resume]);
  NodeAssert.deepEqual(
    index.snapshot().map((row) => [row.id, row.name]),
    [["a", "renamed"]],
  );
  await index.sync();
  NodeAssert.deepEqual(deleted, ["b"]);
  await index.sync();
  NodeAssert.deepEqual(requests, [{}, { cursor: "1" }, { cursor: "2" }, { cursor: "3" }]);
  NodeAssert.deepEqual(deleted, ["b", "a"]);
  NodeAssert.equal(index.has("a"), false);
  NodeAssert.equal(index.has("c"), true);
});
