import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { COLUMN, ROW, type BoardNode, type Graph } from "../board.ts";
import { button, clock, complain, fill, h, megabytes, toast } from "../dom.ts";
import { line, type Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { known, lasted, POST, reason, STATUS, WHEN, type Say } from "./camera-runs.ts";
import { WAY } from "./camera-live.ts";
import { titleOfStep } from "./camera-steps.ts";

type Take = StudioTopics["camera.takes"]["data"][number];
type Output = NonNullable<Take["outputs"]>[number];
/** The run of a video, with what the computer told about it. */
interface VideoRun extends Run {
  readonly take: Take;
}
type Row = readonly [title: string, text: string, look?: string];
type Rows = readonly (Row | undefined | null | false)[];

/** Keeps the name of a file in its own order inside a Hebrew line. */
const name = (file: string) => `\u2066${file}\u2069`;
const ran = ({ timeline }: Take, step: Take["timeline"][number]["step"]) =>
  timeline.find((t) => t.step === step);
/** The server reports steps of the computer beside a version from the chat, and only time tells which is newer. */
const editing = (take: Take, step: "silence" | "render") => {
  const run = ran(take, step),
    replaced =
      typeof run?.ms === "number" &&
      take.editedAt !== undefined &&
      take.editedAt > run.startedAt + run.ms;
  return replaced ? undefined : run;
};

/**
 * The edit that counts, and every other file. Two folders can hold the same file name, and then the
 * server lists the edit that counts first. Without a revision nobody knows which one of several it is.
 */
export function filesOf({ outputs = [], revision }: Take) {
  const main =
    revision === undefined
      ? outputs.length === 1
        ? outputs[0]
        : undefined
      : outputs.find((o) => o.fileName === revision);
  return { main, variants: outputs.filter((o) => o !== main) };
}
/** Cutting, the sound and the captions are made together, as one new video. */
const asked = ({ steps }: Take) =>
  steps
    ? (["silence", "sound", "captions"] as const).filter((step) =>
        step === "sound"
          ? steps.sound?.denoise || steps.sound?.loudness
          : step === "captions"
            ? steps.captions && steps.transcribe
            : steps.silence,
      )
    : [];
const hasRender = (take: Take) =>
  filesOf(take).main !== undefined ||
  take.revision !== undefined ||
  take.status === "rendering" ||
  take.status === "ready" ||
  ran(take, "render") !== undefined ||
  asked(take).length > 0;

const outputId = ({ key }: Output) => `output:${key}`;

/**
 * The video goes down one line and splits after the transcript. The first card of the row is on
 * the right and the edit that counts is in its middle, right under the line.
 */
function arrange(graph: Graph) {
  const [upload, transcribe, ...ends] = graph.nodes as [BoardNode, BoardNode, ...BoardNode[]],
    render = ends.find((n) => n.id === "render"),
    others = ends.filter((n) => n !== render),
    half = Math.floor(others.length / 2),
    row = render ? [...others.slice(0, half), render, ...others.slice(half)] : others,
    middle = render ? half : (row.length - 1) / 2;
  Object.assign(upload, { x: 0, y: 0 });
  Object.assign(transcribe, { x: 0, y: ROW });
  row.forEach((n, i) => Object.assign(n, { x: (middle - i) * COLUMN, y: 2 * ROW }));
  const wire = (from: string, to: string) => ({ from, out: WAY, to, in: WAY });
  graph.wires = [wire("upload", "transcribe"), ...row.map((n) => wire("transcribe", n.id))];
  return graph;
}
export function videoGraph(take: Take): Graph {
  const { main, variants } = filesOf(take),
    card = (id: string, says = "", type = id): BoardNode => ({
      id,
      type,
      x: 0,
      y: 0,
      params: { says },
    }),
    edited = main?.fileName ?? take.revision;
  return arrange({
    nodes: [
      card("upload", name(take.fileName)),
      card("transcribe"),
      ...(hasRender(take) ? [card("render", edited === undefined ? "" : name(edited))] : []),
      ...variants.map((o) => card(outputId(o), name(o.fileName), "output")),
      ...(take.instagram === null ? [] : [card("instagram")]),
      card("chat", "אומרים לסוכן בשיחה מה להכין"),
    ],
    wires: [],
  });
}

function transcribing(take: Take): Say {
  const { steps, status, error, workerPending } = take,
    run = ran(take, "transcribe"),
    failed = run ? run.error : status === "failed" ? (error ?? "") : undefined;
  if (failed !== undefined) {
    if (/No speech/u.test(failed)) return ["לא נשמע דיבור, אז אין כתוביות", "slow"];
    if (workerPending) return ["נכשל, והמחשב ינסה שוב", "slow"];
    return [known(failed) ?? "התמלול נכשל", "failed"];
  }
  if (run) return run.ms === null ? [STATUS.transcribing, ""] : [`תומלל תוך ${lasted(run.ms)}`, ""];
  if (steps?.transcribe === null) return ["היה כבוי כשהסרטון הגיע", "off"];
  if (status === "waiting" || status === "queued" || status === "transcribing")
    return [STATUS[status], ""];
  if (error !== null) return [known(error) ?? "התמלול נכשל", "failed"];
  return status === "transcribed" ? [STATUS.transcribed, ""] : ["אין רישום של התמלול", "off"];
}
function rendering(take: Take): Say {
  const { status, workerPending, editedAt } = take,
    { main } = filesOf(take),
    run = editing(take, "render"),
    problem = run?.error ?? editing(take, "silence")?.error,
    failed = problem !== undefined || status === "failed";
  if (status === "rendering" || (run?.ms === null && run.error === undefined))
    return [STATUS.rendering, ""];
  if (failed && workerPending) return ["נכשל, והמחשב ינסה שוב", "slow"];
  if (main || take.revision !== undefined) {
    if (failed) return ["יש גרסה, אבל הניסיון האחרון נכשל", "slow"];
    return [
      [editedAt && WHEN.format(editedAt), main && megabytes(main.sizeBytes)]
        .filter(Boolean)
        .join(" · ") || STATUS.ready,
      "",
    ];
  }
  if (failed) return [known(problem ?? take.error ?? "") ?? "העריכה נכשלה", "failed"];
  if (workerPending ?? ["waiting", "queued", "transcribing"].includes(status))
    return ["מחכה לתורו", ""];
  return ["לא נוצרה גרסה ערוכה", "off"];
}
function posting({ instagram, status, workerPending }: Take): Say | undefined {
  if (!instagram) return undefined;
  const [text, look] = POST[instagram.status];
  if (instagram.status === "declined") return [text, "off"];
  if (instagram.status === "waiting" && status === "failed" && !workerPending)
    return ["לא התחיל, כי שלב לפניו נכשל", "slow"];
  return [text, look];
}

const LANGUAGE = { auto: "זיהוי אוטומטי", he: "עברית", en: "אנגלית" } as const;
/** What stands in the way of seeing the files, or that there are none. */
const unseen = ({ outputs }: Take): Row | undefined =>
  outputs === undefined
    ? ["גרסאות נוספות", "אי אפשר לראות אותן עכשיו. אולי צריך לעדכן את T3 Code במחשב", "warn"]
    : undefined;

function story(desk: PipeDesk, take: Take, id: string): Rows {
  const { main, variants } = filesOf(take),
    { steps, error, instagram: post } = take,
    failure = (text: string | undefined | null, look = "bad"): Row | undefined =>
      text ? ["מה קרה", reason(text), look] : undefined;
  switch (id) {
    case "upload":
      return [
        ["הקובץ המקורי", name(take.fileName)],
        ["אורך", clock(take.durationMs / 1000)],
        ["גודל", megabytes(take.sizeBytes)],
        ["הגיע ונבדק", WHEN.format(take.receivedAt)],
        ["המחשב", desk.server.here?.label ?? ""],
      ];
    case "transcribe": {
      const run = ran(take, "transcribe"),
        failed = run ? run.error : take.status === "ready" ? undefined : error;
      return [
        steps?.transcribe && ["השפה", LANGUAGE[steps.transcribe.language]],
        typeof run?.ms === "number" && ["זמן העבודה", lasted(run.ms)],
        failure(failed, failed && /No speech/u.test(failed) ? "warn" : "bad"),
        !run && steps?.transcribe === null && ["לא תומלל", "התמלול היה כבוי כשהסרטון הגיע"],
      ];
    }
    case "render": {
      const run = editing(take, "render"),
        cut = editing(take, "silence"),
        wordless = ran(take, "transcribe")?.error !== undefined,
        // What was asked for is what was made only when the computer itself finished the video.
        made =
          run && run.error === undefined && run.ms !== null
            ? asked(take).filter(
                (step) => !(step === "captions" && wordless) && !(step === "silence" && cut?.error),
              )
            : [],
        file = main?.fileName ?? take.revision;
      return [
        file !== undefined && ["הגרסה הנוכחית", name(file)],
        main && ["גודל", megabytes(main.sizeBytes)],
        take.editedAt !== undefined && ["הסתיים", WHEN.format(take.editedAt)],
        made.length > 0 && ["שלבי העריכה שרצו", made.map(titleOfStep).join(" · ")],
        file !== undefined && !run && ["איך נוצרה", "בשיחה או ביד. אין רישום של השלבים"],
        typeof run?.ms === "number" && ["זמן היצירה", lasted(run.ms)],
        failure(run?.error ?? cut?.error ?? error, file === undefined ? "bad" : "warn"),
        file === undefined && ["אין גרסה ערוכה", rendering(take)[0]],
        unseen(take),
      ];
    }
    case "instagram":
      return [
        post && ["איפה זה עומד", posting(take)![0], posting(take)![1] === "failed" ? "bad" : ""],
        failure(post?.error),
        post?.url !== undefined && ["הקישור לפוסט", name(post.url)],
        post?.status === "asked" && ["האישור", "מאשרים את הפוסט בשיחה"],
      ];
    default: {
      const file = variants.find((o) => outputId(o) === id);
      return file
        ? [
            ["הקובץ", name(file.fileName)],
            ["גודל", megabytes(file.sizeBytes)],
            [
              "הגרסה הנוכחית",
              take.revision === undefined
                ? "המחשב לא רשם איזו גרסה היא הנוכחית"
                : `קובץ אחר: ${name(take.revision)}`,
            ],
          ]
        : [];
    }
  }
}

export const toChat = (desk: PipeDesk) => void desk.server.ask("app.leave", null).catch(complain);
const chatButton = (desk: PipeDesk, label = "+ הוסף עריכה / פיצול") =>
  desk.server.has("app.leave")
    ? button(label, "chat", () => toChat(desk), { class: "b main" })
    : h("p", {}, "ממשיכים בשיחה של הסרטון, ואומרים שם לסוכן מה להכין.");
const nextTakes = (desk: PipeDesk) =>
  button(
    "הגדרות לצילומים הבאים",
    "camera",
    () => {
      const { env } = desk.server;
      void desk.shell.visit({ feature: "camera", ...(env ? { env } : {}) }).catch(complain);
    },
    { class: "b" },
  );

export function videoRun(desk: PipeDesk, take: Take): VideoRun {
  const says = new Map<string, Say>([
      ["upload", [`${WHEN.format(take.receivedAt)} · ${megabytes(take.sizeBytes)}`, ""]],
      ["transcribe", transcribing(take)],
      ...filesOf(take).variants.map((o) => [outputId(o), [megabytes(o.sizeBytes), ""]] as const),
    ]),
    post = posting(take);
  if (hasRender(take)) says.set("render", rendering(take));
  if (post) says.set("instagram", post);
  return {
    take,
    title:
      take.status === "failed" && take.workerPending
        ? "נכשל, והמחשב ינסה שוב"
        : STATUS[take.status],
    // A step that was off or has not begun is no part of the way that this video took.
    path: new Set([
      "chat",
      ...[...says].flatMap(([id, [text, look]]) =>
        look === "off" || (id === "render" && text === "מחכה לתורו") ? [] : [id],
      ),
    ]),
    says,
    above(id) {
      if (id === "chat") return h("div", { class: "actions" }, chatButton(desk), nextTakes(desk));
      const { instagram: post } = take,
        url = id === "instagram" ? post?.url : undefined;
      return h(
        "div",
        { class: "story" },
        rows(desk, story(desk, take, id)),
        id === "instagram" && post?.status === "asked"
          ? h("div", { class: "actions" }, chatButton(desk, "לראות ולאשר בשיחה"))
          : undefined,
        url === undefined
          ? undefined
          : button(
              "להעתיק את הקישור",
              "copy",
              () =>
                void navigator.clipboard
                  .writeText(url)
                  .then(() => toast("הקישור הועתק"))
                  .catch(complain),
              { class: "b" },
            ),
      );
    },
  };
}
const rows = (desk: PipeDesk, all: Rows) =>
  all.map((row) => row && line(desk, { text: row[1] }, { title: row[0], look: row[2] ?? "" }));

export const VERSIONS: Tab = {
  id: "versions",
  title: "גרסאות",
  open(desk) {
    const el = h("div", { class: "pipe-state" });
    return {
      el,
      update() {
        const take = (desk.run as VideoRun | undefined)?.take;
        if (!take) return fill(el, h("p", { class: "empty" }, desk.none ?? "טוען"));
        const { main, variants } = filesOf(take),
          edited = main?.fileName ?? take.revision,
          row = (node: string, title: string, text: string, look = "") =>
            line(desk, { node, text }, { title, look });
        fill(
          el,
          row(
            "upload",
            name(take.fileName),
            `המקור · ${clock(take.durationMs / 1000)} · ${megabytes(take.sizeBytes)}`,
          ),
          edited === undefined
            ? undefined
            : row(
                "render",
                name(edited),
                ["הגרסה הנוכחית", main && megabytes(main.sizeBytes)].filter(Boolean).join(" · "),
              ),
          variants.map((o) =>
            row(outputId(o), name(o.fileName), `גרסה נוספת · ${megabytes(o.sizeBytes)}`),
          ),
          take.outputs?.length === 0 && edited === undefined
            ? h("p", { class: "empty" }, "עוד אין לסרטון הזה גרסאות ערוכות")
            : undefined,
          rows(desk, [
            unseen(take),
            take.error !== null && [
              "מה קרה",
              reason(take.error),
              take.status === "failed" ? "bad" : "warn",
            ],
          ]),
          h("div", { class: "actions" }, chatButton(desk), nextTakes(desk)),
        );
      },
    };
  },
};
