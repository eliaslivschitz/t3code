import type { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import { describe, expect, it } from "vite-plus/test";

import {
  canvasesBeyond,
  canvasKey,
  editedCanvas,
  EXTRA_CARD,
  joinCanvases,
  withoutLongDeleted,
  type Canvases,
} from "./studioCanvases.ts";

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

/** A new version of the canvas `portrait`. No name means that it was deleted. */
const edit = (was: StudioCanvas | undefined, device: string, name: string | null, at: number) =>
  editedCanvas(
    was,
    {
      kind: "camera",
      id: "portrait",
      value: name === null ? null : { id: "portrait", name },
      by: device,
    },
    device,
    at,
  );
const names = (all: Canvases) =>
  [...all.values()].flatMap(({ value }) => (value ? [value["name"]] : [])).sort();
const everyOrder = <A>(items: readonly A[]): A[][] =>
  items.length < 2
    ? [[...items]]
    : items.flatMap((item, at) =>
        everyOrder(items.filter((_, other) => other !== at)).map((rest) => [item, ...rest]),
      );

const shared = edit(undefined, "Phone", "Shared", NOW);
const seenLater = edit(shared, "Tablet", "Later", NOW - HOUR);
const deleted = edit(shared, "Tablet", null, NOW + HOUR);

describe("canvases that meet", () => {
  it.each<{ when: string; versions: StudioCanvas[]; left: string[] }>([
    {
      when: "two phones changed the same one before they ever met",
      versions: [
        edit(undefined, "Phone", "Mine", 1),
        edit(undefined, "Tablet", "Other", 1),
        edit(undefined, "Laptop", "Third", 1),
      ],
      left: ["Mine (Phone)", "Other", "Third (Laptop)"].sort(),
    },
    {
      when: "the clock of the device with the newer version runs an hour late",
      versions: [shared, seenLater],
      left: ["Later"],
    },
    {
      when: "it was deleted while another device was off",
      versions: [shared, deleted],
      left: [],
    },
    {
      when: "it was deleted here and changed there",
      versions: [deleted, edit(shared, "Laptop", "Work", NOW + 5)],
      left: ["Work (Laptop)"],
    },
    {
      when: "one of three changed it apart from the others",
      versions: [shared, seenLater, edit(shared, "Laptop", "Apart", NOW + HOUR)],
      left: ["Apart", "Later (Tablet)"],
    },
    {
      when: "two devices made the same change",
      versions: [edit(shared, "Tablet", "Same", NOW + 1), edit(shared, "Laptop", "Same", NOW + 9)],
      left: ["Same"],
    },
  ])("keeps what was made, in any order, when $when", ({ versions, left }) => {
    for (const order of everyOrder(versions)) {
      const all = joinCanvases(new Map(), order);
      expect(names(all)).toEqual(left);
      // Whoever had one of them has nothing new to say, and hears the same thing.
      for (const version of versions) {
        const device = new Map([[canvasKey(version), version]]);
        const met = joinCanvases(device, all.values());
        expect(canvasesBeyond(met, all)).toEqual([]);
        expect(canvasesBeyond(all, met)).toEqual([]);
      }
    }
  });

  it("makes no second card out of one that two devices changed apart", () => {
    const card = (was: StudioCanvas | undefined, device: string, at: number) => {
      const value = { canvas: "threads", card: { id: "a", by: device } };
      return editedCanvas(was, { kind: EXTRA_CARD, id: "a", value, by: device }, device, at);
    };
    const first = card(undefined, "Phone", NOW);
    const versions = [first, card(first, "Tablet", NOW + 1), card(first, "Laptop", NOW + 2)];
    for (const order of everyOrder(versions)) {
      const all = [...joinCanvases(new Map(), order).values()];
      expect(all.map(({ by }) => by)).toEqual(["Laptop"]);
    }
  });

  it("does not bring a deleted copy back", () => {
    const versions = [edit(shared, "Tablet", "A", NOW + 1), edit(shared, "Laptop", "B", NOW + 2)];
    const all = joinCanvases(new Map(), versions);
    const copy = [...all.values()].find(({ id }) => id !== "portrait")!;
    const without = joinCanvases(all, [
      editedCanvas(copy, { ...copy, value: null }, "Phone", NOW + 3),
    ]);
    expect(names(joinCanvases(without, versions))).toEqual(["B"]);
  });

  it("forgets only what was deleted long ago", () => {
    const all = joinCanvases(new Map(), [deleted]);
    expect(withoutLongDeleted(all, NOW + 80 * 24 * HOUR).size).toBe(1);
    expect(withoutLongDeleted(all, NOW + 100 * 24 * HOUR).size).toBe(0);
    expect(withoutLongDeleted(new Map([["x", shared]]), NOW + 1000 * 24 * HOUR).size).toBe(1);
  });
});
