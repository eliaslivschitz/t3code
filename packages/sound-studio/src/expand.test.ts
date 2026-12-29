import { expect, it } from "vite-plus/test";
import { branches, Camera, clearOf, CLEARANCE, openAt, type Box } from "./expand.ts";

const card = (id: string, x: number, y: number, w = 208, h = 110): Box => ({ id, x, y, w, h });

it("opens a card at the zoom the person has, and raises only one that cannot be read", () => {
  expect([0.4, 0.8, 1, 1.5, 2].map((zoom) => openAt(zoom, 1280))).toEqual([
    { zoom: 1, width: 368 },
    { zoom: 1, width: 368 },
    { zoom: 1, width: 368 },
    { zoom: 1.5, width: 368 },
    { zoom: 2, width: 368 },
  ]);
  expect(openAt(1, 390).width).toBe(352);
  expect(openAt(1, 360).width).toBe(328);
  expect(openAt(1.2, 390).width).toBe(298);
  expect(openAt(2, 390)).toEqual({ zoom: 2, width: undefined });
});

it("goes back to the zoom from before, unless the person moved the canvas", () => {
  const camera = new Camera();
  Object.assign(camera, { x: 30, y: 40, zoom: 0.5, shows: "all" });
  camera.raise(1, { x: 200, y: 100 }, { x: 180, y: 100 });
  // The same point of the card is still at 130, 90 on the screen.
  expect([camera.x + 180, camera.y + 100, camera.zoom]).toEqual([130, 90, 1]);
  camera.raise(1, { x: 300, y: 300 }, { x: 300, y: 300 });
  expect(camera.restore()).toBe(true);
  expect(camera).toMatchObject({ x: 30, y: 40, zoom: 0.5, shows: "all" });

  camera.raise(1, { x: 0, y: 0 }, { x: 0, y: 0 });
  camera.moved();
  expect(camera.restore()).toBe(false);
  expect(camera.zoom).toBe(1);

  camera.zoom = 1.5;
  camera.raise(1.5, { x: 10, y: 10 }, { x: 10, y: 10 });
  expect(camera.restore()).toBe(false);
});

it("pushes a whole row aside and the rows below down, without any two meeting", () => {
  const open = card("open", 164, 0, 368, 500),
    others = [
      card("next", 480, 0),
      card("far", 716, 0, 208, 300),
      card("solo", 204, 182, 272),
      card("under-far", 760, 182, 208, 400),
      card("last", 760, 610),
    ],
    shifts = clearOf(open, others),
    boxes = [
      open,
      ...others.map((b) => {
        const { dx, dy } = shifts.get(b.id) ?? { dx: 0, dy: 0 };
        return { ...b, x: b.x + dx, y: b.y + dy };
      }),
    ];
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(0, i))
      expect(
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h,
        `${a.id} on ${b.id}`,
      ).toBe(false);
  expect(boxes.find((b) => b.id === "solo")!.y).toBe(500 + CLEARANCE);
  expect(clearOf(card("open", 0, 0, 368, 100), [card("apart", 900, 0)]).size).toBe(0);
});

it("tells branches that run side by side apart", () => {
  const wire = (from: string, to: string) => ({ from, out: "x", to, in: "x" }),
    node = (id: string) => ({ id, type: "step", x: 0, y: 0, params: {} });
  expect(
    branches({
      nodes: ["mic", "clean", "gate", "words", "draft", "alone"].map(node),
      wires: [
        wire("mic", "clean"),
        wire("clean", "gate"),
        wire("clean", "words"),
        wire("words", "draft"),
      ],
    }),
  ).toEqual([["mic", "clean"], ["clean", "gate"], ["clean", "words", "draft"], ["alone"]]);
  expect(
    branches({ nodes: ["a", "b"].map(node), wires: [wire("a", "b"), wire("b", "a")] }),
  ).toEqual([["a", "b", "a"]]);
});
