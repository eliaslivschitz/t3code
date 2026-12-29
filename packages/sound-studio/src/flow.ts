import type { Wire } from "./board.ts";

/**
 * Tells why nothing can go through a wire: the card before it failed, or one of its ends cannot work.
 * A card that still has a working input keeps going, so what comes out of it is not stopped.
 * Every card is settled once here, for all the wires of one drawing.
 */
export function stopped(
  wires: readonly Wire[],
  statusOf: (id: string) => string | undefined,
): (wire: Wire) => "failed" | "blocked" | undefined {
  const after = new Map<string, string[]>(),
    working = new Map<string, number>();
  for (const { from, to } of wires) {
    const next = after.get(from);
    if (next) next.push(to);
    else after.set(from, [to]);
    working.set(to, (working.get(to) ?? 0) + 1);
  }
  const failed = new Set<string>(),
    broken = new Set<string>();
  for (const id of new Set([...after.keys(), ...working.keys()])) {
    const status = statusOf(id);
    if (status === "failed") failed.add(id);
    if (status === "failed" || status === "missing") broken.add(id);
  }
  // Grows while it is walked. Cards in a circle that nothing broke never get in.
  const dead = new Set(broken);
  for (const id of dead)
    for (const to of after.get(id) ?? []) {
      const left = working.get(to)! - 1;
      working.set(to, left);
      if (!left) dead.add(to);
    }
  return ({ from, to }) =>
    failed.has(from) ? "failed" : broken.has(to) || dead.has(from) ? "blocked" : undefined;
}
