import type { Graph } from "./board.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}
interface Place extends Point {
  readonly zoom: number;
}
export interface Box extends Point {
  readonly id: string;
  readonly w: number;
  readonly h: number;
}
interface Shift {
  readonly dx: number;
  readonly dy: number;
}

/** How far the next row stays from an open card. */
export const CLEARANCE = 48;
const SIDE = 28,
  NEAR = 12,
  ROW = 90,
  READABLE = 264;

/** How an open card fits the canvas. Without a width no card can be read there at this zoom. */
export function openAt(zoom: number, room: number): { zoom: number; width: number | undefined } {
  const next = Math.max(1, zoom),
    widest = Math.min(room < 760 ? 352 : 368, room - 32),
    width = Math.floor(Math.min(widest, (room - 32) / next));
  return { zoom: next, width: width < Math.min(READABLE, widest) ? undefined : width };
}

/** Which part of the graph is on screen. A zoom that only an open card needed can be taken back. */
export class Camera {
  x = 0;
  y = 0;
  zoom = 1;
  /** What was asked to be in view, so another size of the canvas shows it again. */
  shows: readonly string[] | "all" | "begin" | undefined;
  private kept: (Place & Pick<Camera, "shows">) | undefined;

  /** Someone moved the canvas, so nothing is taken back later. */
  moved() {
    this.shows = undefined;
    this.kept = undefined;
  }
  /** Zooms so that `after` in the graph is on screen where `before` was. */
  raise(zoom: number, before: Point, after: Point) {
    const at = this.toScreen(before);
    if (zoom !== this.zoom) {
      const { x, y, shows } = this;
      this.kept ??= { x, y, zoom: this.zoom, shows };
      this.shows = undefined;
      this.zoom = zoom;
    }
    this.x = at.x - after.x * zoom;
    this.y = at.y - after.y * zoom;
  }
  restore() {
    if (!this.kept) return false;
    Object.assign(this, this.kept);
    this.kept = undefined;
    return true;
  }
  /** Follows the middle of a canvas that changed its size. */
  shift(dx: number, dy: number) {
    this.x += dx;
    this.y += dy;
    if (this.kept) this.kept = { ...this.kept, x: this.kept.x + dx, y: this.kept.y + dy };
  }
  private toScreen(p: Point) {
    return { x: p.x * this.zoom + this.x, y: p.y * this.zoom + this.y };
  }
}

/**
 * Where the other cards stand while one is open. Cards next to it make room sideways and the rows
 * under it move down together. A card that moved into another one pushes that one on.
 */
export function clearOf(open: Box, others: readonly Box[]): Map<string, Shift> {
  const shifts = new Map<string, Shift>(),
    placed: (Box & Shift)[] = [{ ...open, dx: 0, dy: 0 }],
    middle = open.x + open.w / 2,
    put = (box: Box, dx: number, dy: number) => {
      placed.push({ ...box, x: box.x + dx, y: box.y + dy, dx, dy });
      if (dx || dy) shifts.set(box.id, { dx, dy });
    },
    // Two cards that kept their distance stand as the person put them.
    hit = (box: Box, dx: number, dy: number) =>
      placed.find(
        (p) =>
          (p.id === open.id || p.dx !== dx || p.dy !== dy) &&
          box.x + dx < p.x + p.w + NEAR &&
          p.x < box.x + dx + box.w + NEAR &&
          box.y + dy < p.y + p.h + NEAR &&
          p.y < box.y + dy + box.h + NEAR,
      ),
    under = (b: Box) => b.y >= open.y + ROW,
    beside = others.filter((b) => !under(b)),
    right = (b: Box) => b.x + b.w / 2 >= middle;

  for (const b of beside.filter(right).toSorted((p, q) => p.x - q.x)) {
    let dx = 0;
    for (let p = hit(b, dx, 0); p; p = hit(b, dx, 0)) dx = Math.ceil(p.x + p.w + SIDE - b.x);
    put(b, dx, 0);
  }
  for (const b of beside.filter((v) => !right(v)).toSorted((p, q) => q.x + q.w - p.x - p.w)) {
    let dx = 0;
    for (let p = hit(b, dx, 0); p; p = hit(b, dx, 0)) dx = Math.floor(p.x - SIDE - b.w - b.x);
    put(b, dx, 0);
  }

  const lower = others.filter(under).toSorted((p, q) => p.y - q.y),
    bottom = open.y + open.h + CLEARANCE,
    down = Math.max(
      0,
      ...lower
        .filter((b) => b.x < open.x + open.w + NEAR && open.x < b.x + b.w + NEAR && b.y < bottom)
        .map((b) => Math.ceil(bottom - b.y)),
    );
  for (const b of lower) {
    let dy = down;
    for (let p = hit(b, 0, dy); p; p = hit(b, 0, dy)) dy = Math.ceil(p.y + p.h + CLEARANCE - b.y);
    put(b, 0, dy);
  }
  return shifts;
}

/** The ways through a graph, each from where it splits off or joins, so no two that run side by side read as one after the other. */
export function branches({ nodes, wires }: Pick<Graph, "nodes" | "wires">): string[][] {
  const next = new Map(
      nodes.map((n) => [n.id, [...new Set(wires.filter((w) => w.from === n.id).map((w) => w.to))]]),
    ),
    before = (id: string) => new Set(wires.filter((w) => w.to === id).map((w) => w.from)).size,
    inside = (id: string) => before(id) === 1 && next.get(id)!.length === 1,
    told = new Set<string>(),
    ways: string[][] = [],
    follow = (from: string) => {
      for (const to of next.get(from)!) {
        if (told.has(`${from}>${to}`)) continue;
        const way = [from];
        for (let at = from, on: string | undefined = to; on !== undefined;) {
          told.add(`${at}>${on}`);
          way.push(on);
          at = on;
          const go: string = next.get(at)![0]!;
          on = inside(at) && !told.has(`${at}>${go}`) ? go : undefined;
        }
        ways.push(way);
      }
    };
  for (const n of nodes) {
    if (!next.get(n.id)!.length && !before(n.id)) ways.push([n.id]);
    else if (!inside(n.id)) follow(n.id);
  }
  // What is left is a ring.
  for (const n of nodes) follow(n.id);
  return ways;
}
