/**
 * Edits of saved values, as plain functions: the studio page bundles this file too, to carry a
 * draft over when something changed elsewhere, so it must not import any runtime code.
 */
import type { StudioChange } from "./coreProtocol.ts";
import type { AssistantPipeline, Json } from "./protocol.ts";

/** A small change indicator for the Studio UI. Keep local recordings and instructions off the bridge. */
export function assistantSnapshotKey(input: AssistantPipeline): string {
  const { steps, mode, provider, speak, instructions } = input;
  // Object property order can change when the host decodes the stored copy.
  const text = JSON.stringify({ steps, mode, provider, speak, instructions }, (_, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  );
  let key = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) key = Math.imul(key ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}-${(key >>> 0).toString(36)}`;
}

const isObject = (value: Json): value is { readonly [key: string]: Json } =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function equalJson(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, index) => equalJson(item, b[index]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equalJson(a[key]!, b[key]!))
  );
}

export type Item = { readonly [key: string]: Json; readonly id: string };
export const isItems = (value: Json): value is readonly Item[] =>
  Array.isArray(value) && value.every((item) => isObject(item) && typeof item.id === "string");

/**
 * What to save when an edit from `base` to `next` meets a value that is `current` by now. Answers
 * `undefined` when both sides changed the same thing. A list whose items have an `id` is merged
 * item by item, so an item that someone else added, changed or moved meanwhile stays that way.
 */
export function mergeEdit(current: Json, base: Json, next: Json): Json | undefined {
  if (equalJson(next, base) || equalJson(next, current)) return current;
  if (equalJson(current, base)) return next;
  if (!isItems(current) || !isItems(base) || !isItems(next)) return undefined;
  const find = (list: readonly Item[], id: string) => list.find((item) => item.id === id) ?? null;
  // The items that all three have, in the order of each.
  const order = (list: readonly Item[]) =>
    list.flatMap(({ id }) => ([current, base, next].every((l) => find(l, id)) ? [id] : []));
  const moved = !equalJson(order(next), order(base)),
    theyMoved = !equalJson(order(current), order(base));
  if (moved && theyMoved && !equalJson(order(current), order(next))) return undefined;
  const [lead, other] = theyMoved && !moved ? [current, next] : [next, current];
  const ids = [...new Set(lead.map((item) => item.id))];
  // What only the other list has goes right behind the item it stood behind there.
  other.forEach(({ id }, index) => {
    if (!ids.includes(id)) ids.splice(index ? ids.indexOf(other[index - 1]!.id) + 1 : 0, 0, id);
  });
  const merged: Json[] = [];
  for (const id of ids) {
    const kept = mergeEdit(find(current, id), find(base, id), find(next, id));
    if (kept === undefined) return undefined;
    if (kept !== null) merged.push(kept);
  }
  return merged;
}

/** Reads `a.b.c`. Anything that is not there is `null`. */
export function readPath(root: unknown, path: string): Json {
  let at: unknown = root;
  for (const key of path.split("."))
    at =
      at !== null && typeof at === "object" && Object.hasOwn(at, key)
        ? (at as Record<string, unknown>)[key]
        : undefined;
  return (at ?? null) as Json;
}

/** Turns `{"a.b": 1, "a.c": 2}` into `{a: {b: 1, c: 2}}`. */
export function nestPaths(values: Readonly<Record<string, Json>>): Record<string, unknown> {
  // Paths come from the page. Without a prototype, one like `a.__proto__.b` leads nowhere.
  const bare = () => Object.create(null) as Record<string, unknown>,
    root = bare();
  for (const [path, value] of Object.entries(values)) {
    const keys = path.split("."),
      last = keys.pop()!;
    let at = root;
    for (const key of keys) at = (at[key] ??= bare()) as Record<string, unknown>;
    at[last] = value;
  }
  return root;
}

/** Every path that differs between two sets of values. */
export function changesBetween(
  base: Readonly<Record<string, Json>>,
  next: Readonly<Record<string, Json>>,
): StudioChange[] {
  return [...new Set([...Object.keys(base), ...Object.keys(next)])].flatMap((path) => {
    const from = base[path] ?? null,
      to = next[path] ?? null;
    return equalJson(from, to) ? [] : [{ path, base: from, next: to }];
  });
}

/** Applies edits to what is saved now, or names the paths that both sides changed. */
export function applyChanges(
  current: Readonly<Record<string, Json>>,
  changes: readonly StudioChange[],
):
  | { readonly values: Record<string, Json>; readonly conflicts?: undefined }
  | { readonly conflicts: readonly string[] } {
  const values: Record<string, Json> = { ...current },
    conflicts: string[] = [];
  for (const { path, base, next } of changes) {
    const merged = mergeEdit(current[path] ?? null, base, next);
    if (merged === undefined) conflicts.push(path);
    else values[path] = merged;
  }
  return conflicts.length ? { conflicts } : { values };
}
