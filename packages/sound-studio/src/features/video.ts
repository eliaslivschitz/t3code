import { kitOf, type NodeDef } from "../board.ts";
import type { Pipe } from "../pipe.ts";
import { WAY, wayIn, wayOut } from "./camera-live.ts";
import { CONTENT } from "./camera-steps.ts";
import { toChat, VERSIONS, videoGraph, videoRun } from "./video-runs.ts";

/** A card that tells what happened. What the camera's canvas sets on the same step is not here. */
const shows = (def: Pick<NodeDef, "type" | "title" | "hint" | "icon"> & Partial<NodeDef>) =>
  ({
    group: "way",
    inputs: [wayIn],
    outputs: [],
    single: true,
    ...def,
    fields: [],
    fixed: true,
  }) satisfies NodeDef;
const like = (step: string) => {
  const { type, title, hint, icon } = CONTENT.find((def) => def.type === step)!;
  return { type, title, hint, icon };
};
const { single: _, ...output } = shows({
  type: "output",
  title: "גרסה נוספת",
  hint: "קובץ נוסף שנוצר מהסרטון ונשמר לידו במחשב.",
  icon: "file",
});

/** What happened to one video, from its arrival to every version of it. The chat makes new ones. */
export const video: Pipe = {
  id: "video",
  title: "הסרטון",
  note: "מה נעשה בסרטון הזה",
  icon: "play",
  about: "מה שקרה לסרטון הזה מהרגע שהגיע למחשב, וכל הגרסאות שנוצרו ממנו.",
  alone: true,
  sources: () => [],
  offers: () => false,
  kit: () =>
    kitOf({
      groups: [["way", "הסרטון"]],
      nodes: [
        shows({
          ...like("upload"),
          title: "הסרטון המקורי",
          hint: "הקובץ שהגיע מהטלפון. הוא נשאר שלם, וכל גרסה היא קובץ חדש.",
          inputs: [],
          outputs: [wayOut],
          main: true,
        }),
        shows({ ...like("transcribe"), outputs: [wayOut], main: true }),
        shows({
          type: "render",
          title: "הגרסה הערוכה",
          hint: "החיתוך, הקול והכתוביות נעשים יחד, בקובץ אחד.",
          icon: "cut",
          main: true,
        }),
        output,
        shows(like("instagram")),
        shows({
          type: "chat",
          title: "+ הוסף עריכה / פיצול",
          hint: "עריכות ופיצולים מבקשים בשיחה של הסרטון. כל קובץ חדש מופיע כאן לבד.",
          icon: "chat",
        }),
      ],
      kinds: { [WAY]: { name: "סרטון", color: "--audio" } },
    }),
  toGraph: () => ({ nodes: [], wires: [] }),
  fromGraph: () => ({ values: {}, problems: [], warnings: [] }),
  says: ({ params }) => String(params.says ?? ""),
  monitor: (desk, show, say) => {
    const takeId = desk.doc;
    return desk.server.watch(
      "camera.takes",
      { limit: 1, takeId },
      (takes) => {
        const take = takes.find((t) => t.takeId === takeId);
        if (take) show(videoGraph(take), videoRun(desk, take));
        else say("הסרטון הזה לא נמצא במחשב");
      },
      (no) => say(no.message),
      desk.place,
    );
  },
  main: {
    label: "עריכה או פיצול",
    icon: "chat",
    offered: (desk) => desk.server.has("app.leave"),
    run: toChat,
  },
  tabs: [VERSIONS],
};
