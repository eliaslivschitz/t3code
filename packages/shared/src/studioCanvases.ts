/**
 * How copies of the studio's canvases become equal. The server and every device use this same code,
 * so it never matters who meets whom first.
 */
import type { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import * as Equal from "effect/Equal";

type Edits = StudioCanvas["edits"];
type Edit = readonly [who: string, when: number];
/** Canvases by `canvasKey`. */
export type Canvases = ReadonlyMap<string, StudioCanvas>;

/** A card that a feature's settings do not know. Each is saved apart, so an edit is of one card. */
export const EXTRA_CARD = "extra-card";

const DELETED_KEPT_MS = 90 * 24 * 60 * 60_000;

export const canvasKey = ({ kind, id }: Pick<StudioCanvas, "kind" | "id">) => `${kind}/${id}`;

const byTime = (a: Edit, b: Edit) => b[1] - a[1] || (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0);
const lastEdit = (edits: Edits): Edit => Object.entries(edits).sort(byTime)[0] ?? ["", 0];

/** Whether everything that `b` holds is in `a` too. */
const holds = (a: Edits, b: Edits) =>
  Object.entries(b).every(([who, when]) => (a[who] ?? -1) >= when);

const both = (a: Edits, b: Edits): Edits =>
  Object.fromEntries(
    [...Object.keys(a), ...Object.keys(b)].map((who) => [who, Math.max(a[who] ?? 0, b[who] ?? 0)]),
  );

/** The version that lost its place. Everyone gives it the same id, so it never comes twice. */
function copyOf({ value, ...lost }: StudioCanvas): StudioCanvas | undefined {
  if (value === null) return undefined;
  const [who, when] = lastEdit(lost.edits),
    id = `${lost.id}~${who}${when.toString(36)}`,
    name = [value["name"], lost.by && `(${lost.by})`].filter(Boolean).join(" ");
  return { ...lost, id, value: { ...value, id, name }, edits: { [who]: when } };
}

/** The newer of two versions. When they were made apart, both: the newest one, and a copy. */
function meet(
  a: StudioCanvas,
  b: StudioCanvas,
): readonly [StudioCanvas, (StudioCanvas | undefined)?] {
  const aHolds = holds(a.edits, b.edits),
    bHolds = holds(b.edits, a.edits),
    order =
      byTime(lastEdit(a.edits), lastEdit(b.edits)) ||
      (JSON.stringify(a.value) < JSON.stringify(b.value) ? 1 : -1),
    [newest, other] = order < 0 ? [a, b] : [b, a];
  if (!Equal.equals(a.value, b.value) && aHolds !== bHolds) return [aHolds ? a : b];
  // A copy of a single card would stand next to it, and nobody asked for two.
  const copy = a.kind !== EXTRA_CARD && !Equal.equals(a.value, b.value);
  return [{ ...newest, edits: both(a.edits, b.edits) }, copy ? copyOf(other) : undefined];
}

/** Everything that two sides have together. A canvas that stays the same stays the same object. */
export function joinCanvases(here: Canvases, arriving: Iterable<StudioCanvas>): Canvases {
  const all = new Map(here);
  const take = (canvas: StudioCanvas) => {
    const key = canvasKey(canvas),
      was = all.get(key);
    if (!was) return void all.set(key, canvas);
    const [now, copy] = meet(was, canvas);
    if (!Equal.equals(was, now)) all.set(key, now);
    if (copy) take(copy);
  };
  for (const canvas of arriving) take(canvas);
  return all;
}

/** What `all` has that `known` does not have in that version. */
export const canvasesBeyond = (all: Canvases, known: Canvases): readonly StudioCanvas[] =>
  [...all].flatMap(([key, canvas]) => (Equal.equals(known.get(key), canvas) ? [] : [canvas]));

/** The next version of a canvas. It is newer than the last one, whatever the clocks say. */
export const editedCanvas = (
  was: StudioCanvas | undefined,
  next: Omit<StudioCanvas, "edits">,
  who: string,
  now: number,
): StudioCanvas => {
  const edits = was?.edits ?? {};
  return { ...next, edits: both(edits, { [who]: Math.max(now, lastEdit(edits)[1] + 1) }) };
};

/** Forgets what was deleted so long ago that no device can still bring it back. */
export const withoutLongDeleted = (all: Canvases, now: number): Canvases =>
  new Map(
    [...all].filter(
      ([, { value, edits }]) => value !== null || lastEdit(edits)[1] > now - DELETED_KEPT_MS,
    ),
  );
