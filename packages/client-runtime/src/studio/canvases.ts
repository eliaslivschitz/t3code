/** What the studio keeps as canvases, and not as settings, as every computer has a copy of it. */
import type { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import { canvasKey, editedCanvas, EXTRA_CARD, type Canvases } from "@t3tools/shared/studioCanvases";

import {
  builtInPipeline,
  restorePipelines,
  type CameraAiPipeline,
  type PipelineNodeType,
} from "../camera/pipelines.ts";
import { equalJson, isItems, type Item } from "./changes.ts";
import type { Json } from "./protocol.ts";

type Pipelines = readonly CameraAiPipeline[];
type Saved = NonNullable<StudioCanvas["value"]>;
interface Made {
  readonly who: string;
  readonly by: string;
  readonly now: number;
}

export const CAMERA_CANVAS = "camera";
const namedKind = (feature: string) => `named/${feature}`;
const plain = (value: unknown) => JSON.parse(JSON.stringify(value ?? null)) as Json;
const byId = (pipelines: Pipelines) => new Map(pipelines.map((item) => [item.id, item]));

/**
 * Who makes an edit. One for each run of an app and each computer it edits on: whoever counts as the
 * same must have seen its own last edit.
 */
// oxlint-disable-next-line effecttsgo/global-random -- Plain functions make edits, outside Effect.
export const newWriter = () => Math.random().toString(36).slice(2, 10);

/** Undefined for one that a newer app saved in a shape of its own. It stays saved as it is. */
function readable(id: string, value: Saved): CameraAiPipeline | undefined {
  try {
    const found = restorePipelines([{ ...value, id }]).find((pipeline) => pipeline.id === id);
    return found === builtInPipeline(id) ? undefined : found;
  } catch {
    return undefined;
  }
}

/** The pipelines that these canvases hold, without the parts that this version cannot run. */
export function pipelinesOf(all: Canvases): Pipelines {
  const saved = [...all.values()].flatMap(({ kind, id, value }) => {
    const found = kind === CAMERA_CANVAS && value !== null && readable(id, value);
    return found ? [found] : [];
  });
  return restorePipelines(saved).map((pipeline) => {
    const original = builtInPipeline(pipeline.id);
    return original && equalJson(plain(original), plain(pipeline)) ? original : pipeline;
  });
}

/** An edit made here leaves the parts alone that this version does not know and never showed. */
function withUnknownParts(saved: Saved, next: CameraAiPipeline): Saved {
  const shown = readable(next.id, saved);
  if (!shown) return plain(next) as Saved;
  const all = saved as unknown as CameraAiPipeline,
    nodes = [...next.nodes, ...all.nodes.filter((node) => !shown.nodes.includes(node))],
    there = new Set<PipelineNodeType>(nodes.map((node) => node.type)),
    wires = all.wires.filter(
      (wire) => !shown.wires.includes(wire) && there.has(wire.from) && there.has(wire.to),
    );
  return plain({ ...saved, ...next, nodes, wires: [...next.wires, ...wires] }) as Saved;
}

function edit(
  next: Map<string, StudioCanvas>,
  canvas: Pick<StudioCanvas, "kind" | "id" | "value">,
  { who, by, now }: Made,
) {
  const key = canvasKey(canvas),
    was = next.get(key);
  if (canvas.value === null && !was?.value) return;
  next.set(key, editedCanvas(was, { ...canvas, by }, who, now));
}

/** The canvases after the pipelines went from `before` to `after`. What is equal stays untouched. */
export function withPipelines(
  all: Canvases,
  before: Pipelines,
  after: Pipelines,
  made: Made,
): Canvases {
  const next = new Map(all),
    was = byId(before),
    is = byId(after);
  for (const id of new Set([...was.keys(), ...is.keys()])) {
    const saved = all.get(canvasKey({ kind: CAMERA_CANVAS, id }))?.value ?? {},
      pipeline = is.get(id),
      to = plain(pipeline);
    if (equalJson(plain(was.get(id)), to)) continue;
    const gone = !pipeline || equalJson(plain(builtInPipeline(id)), to),
      value = gone ? null : withUnknownParts(saved, pipeline);
    edit(next, { kind: CAMERA_CANVAS, id, value }, made);
  }
  return next;
}

/**
 * What was saved under a name in one feature. It passes as it is: only the studio's page knows what
 * it can run.
 */
export function namedOf(all: Canvases, feature: string) {
  const canvases: Item[] = [],
    deleted: string[] = [];
  for (const { kind, id, value } of all.values()) {
    if (kind !== namedKind(feature)) continue;
    if (value) canvases.push({ ...value, id });
    else deleted.push(id);
  }
  return { canvases, deleted };
}

/** What one canvas goes by. A new card is saved under the first of them. */
export type CanvasNames = readonly [string, ...string[]];
/** The extra cards of one canvas. Only the studio's page knows what they can be. */
export function extrasOf(all: Canvases, names: CanvasNames): readonly Item[] {
  const cards = [...all.values()].flatMap(({ kind, value }) => {
    if (kind !== EXTRA_CARD || !value || !names.some((name) => name === value["canvas"])) return [];
    const found = [value["card"] ?? null];
    return isItems(found) ? found : [];
  });
  return cards.sort((a, b) => (a.id < b.id ? -1 : 1));
}
export const withExtras = (
  all: Canvases,
  names: CanvasNames,
  cards: readonly Item[],
  made: Made,
): Canvases =>
  withItems(all, extrasOf(all, names), cards, made, (card, value) => {
    const idIn = (name: string) => `${name}/${card}`,
      canvas =
        names.find((name) => all.get(canvasKey({ kind: EXTRA_CARD, id: idIn(name) }))?.value) ??
        names[0];
    return { kind: EXTRA_CARD, id: idIn(canvas), value: value && { canvas, card: value } };
  });

export const withNamed = (
  all: Canvases,
  feature: string,
  after: readonly Item[],
  made: Made,
): Canvases =>
  withItems(all, namedOf(all, feature).canvases, after, made, (id, value) => ({
    kind: namedKind(feature),
    id,
    value,
  }));

function withItems(
  all: Canvases,
  before: readonly Item[],
  after: readonly Item[],
  made: Made,
  canvasOf: (id: string, value: Item | null) => Pick<StudioCanvas, "kind" | "id" | "value">,
): Canvases {
  const next = new Map(all),
    was = new Map(before.map((item) => [item.id, item])),
    is = new Map(after.map((item) => [item.id, item]));
  for (const id of new Set([...was.keys(), ...is.keys()])) {
    const value = is.get(id) ?? null;
    if (!equalJson(was.get(id) ?? null, value)) edit(next, canvasOf(id, value), made);
  }
  return next;
}
