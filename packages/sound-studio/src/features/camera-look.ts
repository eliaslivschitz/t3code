/** The cards that show what the camera sees. The phone that films never hears of them. */
import type { CameraAiPipeline, PipelinePlan } from "@t3tools/client-runtime/camera/pipelines";
import { COLUMN, freshId, type Graph, type NodeDef } from "../board.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Pictures } from "../pipe.ts";
import type { Server } from "../server.ts";
import { effectName, isLive } from "./camera-live.ts";
import { CameraViews } from "./camera-view.ts";

export const VIEW: NodeDef = {
  type: "view",
  extra: true,
  group: "live",
  title: "תצוגה",
  hint: "התמונה של המצלמה בזמן אמת. נגיעה בה מגדילה אותה לכל המסך. היא לא משנה כלום בסרטון, ואפשר לשים כמה.",
  icon: "image",
  inputs: [{ id: "picture", kind: "video", takes: ["filter", "mask"], label: "תמונה" }],
  outputs: [],
  fields: [],
};
/** The card of the camera that a view gets its picture from, also through steps that do nothing yet. */
function seenBy({ nodes, wires }: Graph, id: string): string | undefined {
  const from = wires.find((w) => w.to === id)?.from,
    type = nodes.find((n) => n.id === from)?.type;
  if (from === undefined || type === undefined) return undefined;
  return isLive(type) ? from : seenBy({ nodes, wires }, from);
}

/** Which picture it is, also when the card that it hangs on is not the one that changes it. */
export function saysView(graph: Graph, id: string, plan: PipelinePlan) {
  const from = seenBy(graph, id);
  if (from === undefined) return "צריך לחבר אותה למצלמה, לפילטר או לזיהוי";
  if (from === "camera_video") return "לפני העיבוד";
  return `אחרי העיבוד · ${effectName(plan) ?? "בלי שינוי"}`;
}

/**
 * Hangs a view on the camera, and another one on the step that changes the picture. They stand on
 * two sides of the main line, so that no wire runs behind a picture.
 */
export function withViews(graph: Graph): Graph {
  const has = (id: string) => graph.nodes.some((n) => n.id === id),
    changed = graph.wires.find(
      (w) =>
        w.to === "preview_out" && w.in !== "still" && isLive(w.from) && w.from !== "camera_video",
    ),
    places = [
      ...(has("camera_video") ? [{ from: "camera_video", out: "video", x: -COLUMN }] : []),
      ...(changed ? [{ from: changed.from, out: changed.out, x: COLUMN - 1 }] : []),
    ].filter(
      ({ from }) => !graph.nodes.some((n) => n.type === VIEW.type && seenBy(graph, n.id) === from),
    ),
    fresh = places.map((place) => ({ ...place, id: freshId() }));
  return {
    nodes: [
      ...graph.nodes,
      ...fresh.map(({ id, x }) => ({ id, type: VIEW.type, x, y: 0, params: {} })),
    ],
    wires: [
      ...graph.wires,
      ...fresh.map(({ from, out, id }) => ({ from, out, to: id, in: "picture" })),
    ],
  };
}
/** One camera for all the views of a canvas. `pipeline` is what the cards say now. */
export function picturesOf(
  server: Server,
  pipeline: (edit: PipeEdit) => CameraAiPipeline | undefined,
): Pictures {
  const views = new CameraViews(server);
  let visible = false,
    paused = false;
  return {
    get showing() {
      return views.showing;
    },
    of: (id) => views.elementOf(id),
    look(on) {
      visible = on;
      views.look(visible && !paused);
    },
    pause(value) {
      paused = value;
      views.look(visible && !paused);
    },
    draw(edit) {
      const { graph } = edit.board,
        now = pipeline(edit);
      views.set(
        graph.nodes.flatMap(({ id, type }) => {
          const from = type === VIEW.type ? seenBy(graph, id) : undefined;
          return from === undefined || !now ? [] : [{ id, effect: from !== "camera_video" }];
        }),
        // A new name is no reason to start the camera again.
        now ? JSON.parse(JSON.stringify({ ...now, name: "" })) : null,
      );
    },
  };
}
