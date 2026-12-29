import type { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import { joinCanvases } from "@t3tools/shared/studioCanvases";
import { expect, it } from "vite-plus/test";

import {
  createPipeline,
  pipelinesToSave,
  restorePipelines,
  type CameraAiPipeline,
} from "../camera/pipelines.ts";
import { keepCameraCanvases, type SavedCameraCanvases } from "./cameraCanvases.ts";
import { extrasOf, withExtras } from "./canvases.ts";

/** What a phone keeps, with the promises of its store: seen at once, and gone again when it fails. */
function store<T>(value: T) {
  const listeners = new Set<() => void>();
  let writing = Promise.resolve(true);
  const show = (next: T) => {
    value = next;
    for (const listener of listeners) listener();
  };
  const made = {
    full: false,
    load: async () => value,
    snapshot: () => value,
    settled: () => writing,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update: (edit: (current: T) => T) => {
      const before = value;
      show(edit(value));
      writing = Promise.resolve().then(() => {
        if (made.full) show(before);
        return !made.full;
      });
      return writing;
    },
  };
  return made;
}
const own = (id: string, name: string): CameraAiPipeline => ({ ...createPipeline([]), id, name });
async function phone(list: readonly CameraAiPipeline[], saved?: SavedCameraCanvases) {
  const pipelines = store(restorePipelines(list)),
    canvases = store(saved ?? { canvases: [], pipelines: [] }),
    kept = (await keepCameraCanvases({ pipelines, saved: canvases, by: "Phone" }))!;
  return {
    kept,
    pipelines,
    names: () => pipelines.snapshot().flatMap(({ id, name }) => (id.startsWith("own") ? name : [])),
  };
}
const values = (canvases: Iterable<StudioCanvas>) => [...canvases].map(({ value }) => value);

it("keeps a card that this version does not know, and never calls it an edit", async () => {
  const { nodes, wires } = own("own-1", "");
  const newer: StudioCanvas = {
    kind: "camera",
    id: "own-1",
    value: JSON.parse(
      JSON.stringify({
        id: "own-1",
        name: "Newer",
        nodes: [...nodes, { type: "future", enabled: true, backend: "gpu", config: {} }],
        wires: [...wires, { from: "camera_video", to: "future" }],
      }),
    ),
    by: "Laptop",
    edits: { laptop: 5 },
  };
  const { kept, pipelines, names } = await phone([]);
  kept.take([newer]);
  expect(names()).toEqual(["Newer"]);
  expect(values(kept.snapshot().values())).toEqual([newer.value]);

  await pipelines.update((all) =>
    all.map((item) => (item.id === "own-1" ? { ...item, name: "Mine" } : item)),
  );
  expect(values(kept.snapshot().values())).toEqual([{ ...newer.value, name: "Mine" }]);
});

it("takes over what an older app edited, and does not call a missing pipeline deleted", async () => {
  const first = await phone([own("own-1", "One"), own("own-2", "Two")]);
  const again = await phone([own("own-1", "Changed")], {
    canvases: [...first.kept.snapshot().values()],
    pipelines: pipelinesToSave(first.pipelines.snapshot()),
  });
  expect(again.names()).toEqual(["Changed", "Two"]);
  again.kept.take(first.kept.snapshot().values());
  expect(again.names()).toEqual(["Changed", "Two"]);
});

it("keeps what two devices did apart to different cards of one canvas", () => {
  const card = (id: string, ask: string) => ({ id, type: "own", params: { ask }, wires: [] });
  const made = (who: string, now: number) => ({ who, by: who, now });
  const first = [card("x", "old"), card("y", "old"), card("z", "old")];
  const both = withExtras(new Map(), ["threads"], first, made("phone", 1));
  const changed = [card("x", "new"), card("y", "old"), card("z", "old")];
  const here = withExtras(both, ["threads"], changed, made("phone", 2));
  const there = withExtras(both, ["threads"], [card("x", "old"), card("y", "new")], made("pc", 3));
  for (const all of [joinCanvases(here, there.values()), joinCanvases(there, here.values())])
    expect(extrasOf(all, ["threads"])).toEqual([card("x", "new"), card("y", "new")]);
});

it("does not count an edit that the phone could not store", async () => {
  const { kept, pipelines, names } = await phone([own("own-1", "One")]);
  const before = kept.snapshot();
  pipelines.full = true;
  await pipelines.update((all) => all.filter(({ id }) => id !== "own-1"));
  expect(names()).toEqual(["One"]);
  expect(kept.snapshot()).toBe(before);
});
