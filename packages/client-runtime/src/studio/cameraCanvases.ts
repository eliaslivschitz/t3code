// oxlint-disable effecttsgo/global-date -- Plain functions stamp the edits, outside Effect.
/**
 * Keeps the pipelines of this phone's camera as canvases too, so that they can travel. The camera
 * goes on reading and saving its own list, which stays readable for an older version of the app.
 */
import type { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import {
  canvasesBeyond,
  canvasKey,
  joinCanvases,
  withoutLongDeleted,
  type Canvases,
} from "@t3tools/shared/studioCanvases";

import { pipelinesToSave, restorePipelines, type CameraAiPipeline } from "../camera/pipelines.ts";
import { CAMERA_CANVAS, newWriter, pipelinesOf, withPipelines } from "./canvases.ts";
import { equalJson } from "./changes.ts";
import type { Json } from "./protocol.ts";

type Pipelines = readonly CameraAiPipeline[];
interface Store<T> {
  /** Undefined when what is saved cannot be read. */
  readonly load: () => Promise<T | undefined>;
  readonly snapshot: () => T;
  readonly subscribe: (listener: () => void) => () => void;
  readonly update: (edit: (current: T) => T) => Promise<boolean>;
}
export interface SavedCameraCanvases {
  readonly canvases: readonly StudioCanvas[];
  /** The camera's own list as it was then. It tells what an older app changed since. */
  readonly pipelines: Pipelines;
}
export interface DeviceCanvases {
  readonly snapshot: () => Canvases;
  /** Hears every change, also one that arrived from outside. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Takes in what a computer has. The newer version of each canvas stays. */
  readonly take: (arriving: Iterable<StudioCanvas>) => void;
}

const same = (a: CameraAiPipeline, b: CameraAiPipeline | undefined) =>
  a === b ||
  equalJson(JSON.parse(JSON.stringify(a)) as Json, JSON.parse(JSON.stringify(b ?? null)));

/** Undefined when the phone cannot read what it saved: nothing may be made of that. */
export async function keepCameraCanvases(options: {
  /** `settled` tells how the last save ended. */
  readonly pipelines: Store<Pipelines> & { readonly settled: () => Promise<boolean> };
  readonly saved: Store<SavedCameraCanvases>;
  /** What the owner calls this phone. */
  readonly by: string;
}): Promise<DeviceCanvases | undefined> {
  const { pipelines, saved, by } = options,
    who = newWriter(),
    listeners = new Set<() => void>();
  const [loaded, before] = await Promise.all([pipelines.load(), saved.load()]);
  if (!loaded || !before) return undefined;

  let list = pipelines.snapshot(),
    all: Canvases = new Map(before.canvases.map((canvas) => [canvasKey(canvas), canvas]));
  /** What each state of the list stands for, also of one that comes back after a failed save. */
  const canvasesOf = new WeakMap<Pipelines, Canvases>([[list, all]]);

  function keep(next: Canvases) {
    all = next;
    canvasesOf.set(list, next);
    const state = { canvases: [...next.values()], pipelines: pipelinesToSave(list) };
    // Always after the list. The other way around, a crash between them would undo the edit.
    void Promise.resolve()
      .then(pipelines.settled)
      .then((stored) => stored && saved.update(() => state));
    for (const listener of listeners) listener();
  }
  function accept(next: Canvases) {
    const shown = new Map(list.map((pipeline) => [pipeline.id, pipeline])),
      view = pipelinesOf(next).map((pipeline) => {
        const now = shown.get(pipeline.id);
        return now && same(now, pipeline) ? now : pipeline;
      });
    if (view.length !== list.length || view.some((pipeline, index) => pipeline !== list[index])) {
      canvasesOf.set(view, next);
      void pipelines.update(() => view);
    } else if (next.size !== all.size || canvasesBeyond(next, all).length > 0) keep(next);
  }

  pipelines.subscribe(() => {
    const now = pipelines.snapshot();
    if (now === list) return;
    const next = canvasesOf.get(now) ?? withPipelines(all, list, now, { who, by, now: Date.now() });
    list = now;
    keep(next);
  });

  const edited = pipelinesToSave(list),
    // Another version of the app may have saved it, so both sides lose what this one cannot run.
    earlier = pipelinesToSave(restorePipelines(before.pipelines)),
    ids = new Set(edited.map(({ id }) => id));
  accept(
    withPipelines(
      withoutLongDeleted(all, Date.now()),
      earlier,
      // One that is missing here was not deleted: this app would have written that down.
      [...edited, ...earlier.filter(({ id }) => !ids.has(id))],
      // At the first start nobody knows when they were made, so any known edit is newer.
      { who, by, now: before.canvases.length ? Date.now() : 1 },
    ),
  );

  return {
    snapshot: () => all,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    take: (arriving) =>
      accept(
        joinCanvases(
          all,
          [...arriving].filter(({ kind }) => kind === CAMERA_CANVAS),
        ),
      ),
  };
}
