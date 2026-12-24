import type { StudioOps } from "@t3tools/client-runtime/studio/protocol";
import type { BoardNode } from "../board.ts";
import { button, complain, fill, h, toast } from "../dom.ts";
import type { Pipe, PipeDesk, Run } from "../pipe.ts";
import type { Tab } from "../pipe-panel.ts";
import { isTrigger } from "./tasks-cards.ts";
import { conditions, conditionOf } from "./tasks-saved.ts";
import { otherClock, said, taskOf, type Task } from "./tasks-when.ts";

type Delivery = StudioOps["tasks.deliveries"]["output"][number];

/** What the server writes about a run, in the words of this page. Anything else is shown as it is. */
const ERRORS: Readonly<Record<string, string>> = {
    "The run failed.": "הסוכן נכשל",
    "The run was stopped.": "הסוכן נעצר באמצע",
    "The run was cancelled.": "ההפעלה בוטלה",
    "The run was rolled back.": "השיחה הוחזרה לאחור",
    "A previous occurrence is held in the thread queue. Resume or remove it to run this task again.":
      "ההפעלה הקודמת עוד תקועה בתור של השיחה",
    "Gate scripts cannot run on this server.": "שם אי אפשר להריץ את הבדיקה שלפני",
    "Could not find the thread for the gate script.": "השיחה של המשימה לא נמצאה",
    "Could not find the project folder for the gate script.": "התיקייה של הפרויקט לא נמצאה",
    "The filled-in prompt is too long.": "ההודעה יצאה ארוכה מדי",
    "The task was paused before this delivery ran.": "המשימה כובתה לפני שהבקשה טופלה",
    "The task's trigger changed before this delivery ran.": "מה שמפעיל את המשימה השתנה בינתיים",
  },
  errorOf = (error: string | null) => (error === null ? "" : (ERRORS[error] ?? error));

/** How the last run ended, to be said after "ההפעלה האחרונה". */
export function lastRun({ status, error }: Task) {
  switch (status) {
    case "never":
      return "עוד לא הייתה";
    case "queued":
      return "מחכה בתור של השיחה";
    case "running":
      return "עדיין רצה";
    case "failed":
      return ["נכשלה", errorOf(error)].filter(Boolean).join(": ");
    default:
      return "הצליחה";
  }
}
export const openChat = ({ server }: PipeDesk, id: string) =>
  button(
    "לפתוח את השיחה",
    "chat",
    () => void server.ask("app.open", { to: "thread", id }).catch(complain),
    { class: "b" },
  );

/** What became of a request, and the kind of card where that was decided. */
const OUTCOMES: Readonly<Record<string, readonly [said: string, at: string]>> = {
  accepted: ["נשלחה לסוכן", "done"],
  dispatch_failed: ["לא נשלחה", "chat"],
  duplicate: ["כבר טופלה קודם", "same"],
  coalesced: ["אוחדה עם בקשה מאוחרת יותר", "same"],
  rejected_signature: ["החתימה לא נכונה", "signed"],
  expired: ["חיכתה יותר מדי זמן", "signed"],
  filtered: ["לא מתאימה לתנאי", "if"],
  disabled: ["המשימה הייתה כבויה", "request"],
  rate_limited: ["הגיעו יותר מדי בקשות יחד", "request"],
};
const verdict = ({ outcome, waiting }: Delivery) =>
  waiting ? "מחכה לעוד בקשות כמוה" : (OUTCOMES[outcome]?.[0] ?? outcome);
/** The whole way down the line, from the card that starts it. */
function lineOf({ board: { graph } }: PipeDesk) {
  const way: BoardNode[] = [];
  for (
    let next = graph.nodes.find(isTrigger);
    next;
    next = graph.nodes.find((n) =>
      graph.wires.some((w) => w.from === way.at(-1)!.id && w.to === n.id),
    )
  )
    way.push(next);
  return way;
}
/** The condition that turned a request away, if it still stands where it did. */
function filteredBy({ board }: PipeDesk, error: string | null) {
  const [, number, path] = /^Filter (\d+) \((.*)\) did not match/.exec(error ?? "") ?? [],
    node = conditions(board.graph)[Number(number) - 1];
  return node && conditionOf(node.params).path === path ? node : undefined;
}
/** Shows how far one request came. */
function paint(desk: PipeDesk, delivery: Delivery): Run {
  const zone = (desk.base?.zone ?? null) as string | null,
    title = verdict(delivery),
    way = lineOf(desk),
    kind = delivery.waiting ? "same" : (OUTCOMES[delivery.outcome]?.[1] ?? "request"),
    stop = kind === "if" ? filteredBy(desk, delivery.error) : way.find((n) => n.type === kind),
    // Its card may be gone by now. Then only the start is sure.
    last = stop ?? way[0]!,
    text = [title, kind === "if" ? "" : errorOf(delivery.error)].filter(Boolean).join(": ");
  return {
    title: `${said(delivery.at, zone)}: ${title}`,
    path: new Set(way.slice(0, way.indexOf(last) + 1).map((n) => n.id)),
    says: new Map([
      [
        last.id,
        [text, delivery.outcome === "accepted" ? "" : kind === "chat" ? "failed" : "slow"] as const,
      ],
    ]),
  };
}

export const RUNS: Tab = {
  id: "runs",
  title: "הפעלות",
  open: (desk) => {
    const { server, see } = desk,
      head = h("div"),
      list = h("div"),
      zone = () => (desk.base?.zone ?? null) as string | null,
      row = (d: Delivery) =>
        h(
          "button",
          {
            type: "button",
            class: "item",
            onclick: () => {
              const run = paint(desk, d);
              desk.look(run);
              void desk.shell.close();
              for (const id of run.says.keys()) desk.shell.canvas.reveal(id);
            },
          },
          h(
            "span",
            { class: "grow" },
            h("strong", {}, verdict(d)),
            h(
              "small",
              { dir: "auto" },
              [
                said(d.at, zone()),
                d.outcome === "filtered" ? "" : errorOf(d.error),
                d.missing.length ? `לא היה בבקשה: ${d.missing.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        );
    let loaded = "",
      seen = "";
    const load = () => {
      const { doc } = desk,
        task = taskOf(see, doc);
      if (doc !== loaded) fill(list);
      loaded = doc;
      if (!task?.request || !server.has("tasks.deliveries")) return fill(list);
      seen = `${doc} ${task.lastRunAt} ${task.runCount}`;
      return void server.ask("tasks.deliveries", { id: doc }).then(
        (deliveries) => {
          if (desk.doc !== doc) return;
          fill(
            list,
            h("h3", {}, "הבקשות האחרונות"),
            deliveries.length
              ? [
                  h("p", { class: "dim small" }, "לחיצה מראה על הקנבס עד איפה הבקשה הגיעה."),
                  deliveries.map(row),
                ]
              : h("p", { class: "empty" }, "עוד לא הגיעה אף בקשה"),
          );
        },
        (e: unknown) => {
          if (desk.doc === doc)
            fill(list, h("p", { class: "empty" }, e instanceof Error ? e.message : "לא נטען"));
        },
      );
    };
    return {
      el: h("div", {}, head, list),
      update: () => {
        const task = taskOf(see, desk.doc),
          clock = otherClock(zone()),
          fact = (title: string, text: string, look = "") =>
            h(
              "div",
              { class: "item" },
              h(
                "span",
                { class: "grow" },
                h("strong", {}, title),
                h("small", { class: look, dir: "auto" }, text),
              ),
            );
        if (!task) {
          fill(head, h("p", { class: "empty" }, "ההפעלות יופיעו כאן אחרי השמירה"));
          return fill(list);
        }
        fill(
          head,
          fact(
            "ההפעלה הבאה",
            task.request
              ? task.on
                ? "כשתגיע בקשה"
                : "המשימה כבויה"
              : task.nextRunAt
                ? said(task.nextRunAt, zone())
                : task.on
                  ? "אין מועד"
                  : "המשימה כבויה",
          ),
          fact(
            "ההפעלה האחרונה",
            [task.lastRunAt ? said(task.lastRunAt, zone()) : "", lastRun(task)]
              .filter(Boolean)
              .join(" · "),
            task.status === "failed" ? "bad" : "",
          ),
          task.runCount
            ? fact("סך הכול", task.runCount === 1 ? "הפעלה אחת" : `${task.runCount} הפעלות`)
            : undefined,
          clock ? h("p", { class: "dim small" }, `השעות לפי המחשב: ${clock}`) : undefined,
          task.threadId !== null && task.threadTitle !== null && server.has("app.open")
            ? h("div", { class: "actions" }, openChat(desk, task.threadId))
            : undefined,
        );
        if (task.request && `${desk.doc} ${task.lastRunAt} ${task.runCount}` !== seen) load();
      },
      follow: () => {
        load();
        return () => undefined;
      },
    };
  },
};

/** The main button: runs the saved task once, after asking, because an agent really starts. */
export const NOW: NonNullable<Pipe["main"]> = {
  label: "להריץ עכשיו",
  icon: "play",
  offered: ({ server, see, doc }) =>
    server.has("tasks.run") &&
    server.here?.state === "on" &&
    server.here.can.operate &&
    taskOf(see, doc)?.request === false,
  run: (desk) => {
    const { shell, server, doc } = desk,
      task = taskOf(desk.see, doc)!,
      gated = desk.board.graph.nodes.some((n) => n.type === "gate"),
      start = async () => {
        void shell.close();
        toast("שולח את ההודעה לסוכן");
        try {
          await server.ask("tasks.run", { id: doc }, { seconds: 120 });
          const id = taskOf(desk.see, doc)?.threadId;
          toast(
            "ההודעה נשלחה לסוכן",
            id && server.has("app.open")
              ? {
                  label: "לפתוח",
                  run: () => void server.ask("app.open", { to: "thread", id }).catch(complain),
                }
              : undefined,
          );
        } catch (e) {
          complain(e);
        }
      };
    shell.sheet(`להריץ עכשיו את "${task.title}"?`, [
      h(
        "p",
        {},
        `ההודעה נשלחת עכשיו לסוכן, והוא מתחיל לעבוד.${gated ? " הבדיקה שלפני לא רצה הפעם." : ""}`,
      ),
      h(
        "div",
        { class: "actions" },
        button("להריץ", "play", () => void start(), { class: "b main" }),
        button("לא עכשיו", undefined, () => void shell.close(), { class: "b" }),
      ),
    ]);
  },
};
