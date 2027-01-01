import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import type {
  DecisionEngineAnswer,
  DecisionEngineQuestion,
} from "@t3tools/contracts/decisionEngine";
import type { DecisionAsker } from "@t3tools/contracts/decisionLog";
import { STALL_QUESTIONS, taskDoneQuestion } from "@t3tools/contracts/decisionQuestions";
import {
  COLUMN,
  type BoardNode,
  type Graph,
  type NodeDef,
  type Port,
  type Wire,
} from "../board.ts";
import { complain, fill, h, icon } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run, Values } from "../pipe.ts";
import type { See } from "../see.ts";
import { cardOf, linksOf, ruleCards } from "./threads-rules.ts";
import { said } from "./threads-runs.ts";

type Entry = StudioTopics["hooks.decisions"]["data"][number];
type Said = Run["says"] extends ReadonlyMap<string, infer S> ? S : never;
type System = Extract<DecisionAsker, "stall_watchdog" | "beads_judge">;

export const ASK = "ask",
  THEN = "then";
const askId = (asker: string) => `${ASK}:${asker}`,
  thenId = (asker: string, what: string) => `${THEN}:${asker}:${what}`,
  VERDICT = "verdict",
  verdict: Port = { id: "out", kind: VERDICT, label: "מה החליט", optional: true };

const percent = (share: number) => `${Math.round(share * 100)}%`,
  number = (values: Values, path: string, usual: number) => Number(values[path] ?? usual);

/** What T3 Code asks by itself about every chat: one card of the same kind for each of these. */
interface Asker {
  readonly id: System;
  readonly title: string;
  /** The question in a few words. The exact words stand under the card. */
  readonly asks: string;
  readonly starts: (values: Values) => string;
  readonly needs: (values: Values) => string;
  readonly off: (values: Values) => string | undefined;
  readonly questions: Readonly<Record<string, DecisionEngineQuestion>>;
  /** What can follow, and the outcomes in the log that say that it did. */
  readonly follows: readonly {
    readonly id: string;
    readonly title: string;
    readonly says: (values: Values) => string;
    readonly off?: (values: Values) => string | undefined;
    readonly outcomes: readonly string[];
  }[];
}
const WATCH = "stallWatchdog.",
  toOwner = (values: Values) =>
    values["beads.enabled"] === true && values[`${WATCH}response`] !== "nudge";
const ASKERS: readonly Asker[] = [
  {
    id: "stall_watchdog",
    title: "מנוע ההחלטות: נתקע?",
    asks: "האם הטרד חייב עבודה שאף אחד לא עושה, ומה לעשות איתו",
    starts: (values) =>
      (values[`${WATCH}judgeEveryTurn`] === true
        ? "סוף של כל תור."
        : "סוף של תור שבו הסוכן הבטיח צעד הבא, נעצר באמצע או נכשל.") +
      ` מה שלא נבדק אז נבדק אחרי ${number(values, `${WATCH}quietMinutes`, 10)} דקות בלי תזוזה.`,
    needs: (values) =>
      `פועלים רק אם הוא בטוח ב־${percent(number(values, `${WATCH}stalledThreshold`, 0.7))} שהטרד תקוע, וב־${percent(number(values, `${WATCH}actionConfidence`, 0.6))} שצריך לדחוף אותו. בכל תשובה אחרת לא קורה כלום, גם כשהוא עונה שאתה צריך להחליט.`,
    off: (values) =>
      (values.nudgeStalledThreads ?? true) !== true || (values[`${WATCH}useJudge`] ?? true) !== true
        ? "כבוי"
        : undefined,
    questions: STALL_QUESTIONS,
    follows: [
      {
        id: "nudge",
        title: "הודעה לטרד",
        says: (values) => `מבקשת מהסוכן להמשיך, עד ${number(values, `${WATCH}maxNudges`, 2)} פעמים`,
        off: (values) => (values[`${WATCH}response`] === "owner" ? "כבוי" : undefined),
        outcomes: ["nudged"],
      },
      {
        id: "owner",
        title: "משימה בשבילך",
        says: (values) =>
          values[`${WATCH}response`] === "owner"
            ? "נרשמת ב־Beads מיד, בלי לדחוף קודם"
            : "נרשמת ב־Beads כשהדחיפות לא עזרו",
        off: (values) => (toOwner(values) ? undefined : "כבוי"),
        outcomes: ["filed"],
      },
    ],
  },
  {
    id: "beads_judge",
    title: "מנוע ההחלטות: המשימות",
    asks: "על כל משימה פתוחה של הטרד: האם היא גמורה",
    starts: () => "הסוכן סיים תור שהייתה בו עבודה, ויש לטרד משימות פתוחות.",
    needs: (values) =>
      `סוגרים משימה רק אם הציון שהיא גמורה הוא לפחות ${percent(number(values, "beads.judgeDoneThreshold", 0.8))}, והוא בטוח בו ב־${percent(number(values, "beads.judgeConfidence", 0.6))}.`,
    off: (values) =>
      values["beads.enabled"] !== true || (values["beads.judgeEnabled"] ?? true) !== true
        ? "כבוי"
        : undefined,
    questions: { task: taskDoneQuestion("…", "…") },
    follows: [
      {
        id: "close",
        title: "המשימה נסגרת",
        says: () => "עם סיבה שאומרת מי החליט ובאיזה ציון",
        outcomes: ["tasks_closed"],
      },
    ],
  },
];
/** What the cards read. They only show it: these settings are the same for every chat. */
export const ASKER_PATHS = [
  "nudgeStalledThreads",
  ...[
    "useJudge",
    "judgeEveryTurn",
    "quietMinutes",
    "stalledThreshold",
    "actionConfidence",
    "maxNudges",
    "response",
  ].map((key) => WATCH + key),
  "beads.enabled",
  "beads.judgeEnabled",
  "beads.judgeDoneThreshold",
  "beads.judgeConfidence",
];

export const askNodes = (on: string): readonly NodeDef[] => [
  {
    type: ASK,
    group: VERDICT,
    title: "מנוע ההחלטות",
    hint: "T3 Code שואל אותו לבד. אלה הגדרות של כל הטרדים, ולכן לא משנים אותן כאן.",
    icon: "tune",
    inputs: [{ id: "in", kind: on, label: "הרגע", fixed: true }],
    outputs: [verdict],
    fields: [],
    fixed: true,
  },
  {
    type: THEN,
    group: VERDICT,
    title: "מה קורה",
    hint: "מה T3 Code עושה עם ההחלטה.",
    icon: "next",
    inputs: [{ id: "in", kind: VERDICT, label: "ההחלטה", fixed: true }],
    outputs: [],
    fields: [],
    fixed: true,
  },
];
export const askGroup = [VERDICT, "מנוע ההחלטות"] as const;
export const askKind = { [VERDICT]: { name: "החלטה", color: "--events" } };

const DONE = cardOf("run_settled"),
  askerOf = (node: Pick<BoardNode, "id">) =>
    ASKERS.find(({ id }) => node.id === askId(id) || node.id.startsWith(`${THEN}:${id}:`)),
  thenOf = (node: Pick<BoardNode, "id">) =>
    askerOf(node)?.follows.find(({ id }) => node.id.endsWith(`:${id}`));

/** The askers, hung on the moment that makes them ask. */
export const drawAskers = (): Graph => {
  const nodes: BoardNode[] = [],
    wires: Wire[] = [];
  ASKERS.forEach((asker, i) => {
    const id = askId(asker.id),
      x = -COLUMN * (i + 1);
    nodes.push({ id, type: ASK, x, y: 0, params: {} });
    wires.push({ from: DONE, out: "asks", to: id, in: "in" });
    for (const { id: what } of asker.follows) {
      const to = thenId(asker.id, what);
      nodes.push({ id: to, type: THEN, x, y: 0, params: {} });
      wires.push({ from: id, out: "out", to, in: "in" });
    }
  });
  return { nodes, wires };
};
export const askName = (node: BoardNode) =>
  node.type === ASK ? askerOf(node)?.title : node.type === THEN ? thenOf(node)?.title : undefined;
export const askSays = (node: BoardNode, values: Values) =>
  node.type === ASK
    ? askerOf(node)?.asks
    : node.type === THEN
      ? thenOf(node)?.says(values)
      : undefined;
export const askIdle = (node: BoardNode, values: Values, see: See) =>
  node.type === ASK || node.type === THEN
    ? (askerOf(node)?.off(values) ??
      (see.get("magic.engine")?.ready === false ? "אין מפתח" : undefined) ??
      (node.type === THEN ? thenOf(node)?.off?.(values) : undefined))
    : undefined;

const part = (title: string, ...said: (Node | string | undefined)[]) =>
  h("p", {}, h("strong", {}, title), ...said.map((s) => s && h("small", { dir: "auto" }, s)));
/** The exact words, in the language that the engine gets them. */
const exactly = (title: string, text: string) =>
  h("details", {}, h("summary", {}, title), h("small", { dir: "ltr", class: "exact" }, text));
const inWords = (questions: Entry["questions"]) =>
  Object.values(questions)
    .map((question) =>
      [
        question.instructions,
        ...Object.entries(question.criteria ?? {}).map(
          ([answer, means]) => `• ${answer}: ${means}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");

export function askBelow(node: BoardNode, desk: PipeDesk): HTMLElement | undefined {
  const asker = node.type === ASK ? askerOf(node) : undefined;
  // While a decision is on the canvas, the card tells only of that one.
  if (!asker || desk.run) return undefined;
  const values = desk.base ?? {};
  return h(
    "div",
    { class: "story" },
    part("מה מפעיל אותו", asker.starts(values)),
    part("מה הוא נשאל", asker.asks),
    exactly("השאלה המלאה", inWords(asker.questions)),
    part("מתי זה משנה משהו", asker.needs(values)),
    h(
      "div",
      { class: "actions" },
      h(
        "button",
        { type: "button", class: "b", onclick: () => desk.openTab(LOG.id) },
        icon("turn"),
        "מה הוא החליט בטרד הזה",
      ),
    ),
  );
}

const TRIGGERS: Readonly<Record<string, string>> = {
  cut_by_restart: "התור נקטע בהפעלה מחדש של השרת",
  failed_run: "התור האחרון נכשל",
  unanswered_message: "הודעה נשארה בלי תשובה",
  promised_next_step: "הסוכן הבטיח צעד הבא ולא המשיך",
  cut_mid_sentence: "התשובה נקטעה באמצע משפט",
  silent_run: "התור רץ בלי לומר כלום",
  wait_cycle: "טרדים מחכים זה לזה",
  turn_ended: "הסוכן סיים תור",
  thread_opened: "הטרד נפתח",
  turn_starting: "תור עמד להתחיל",
  run_settled: "הסוכן סיים תור",
  run_waiting: "הסוכן חיכה לתשובה",
  limit_reached: "נגמרה המכסה",
  pull_request_merged: "ה־PR מוזג",
  thread_settled: "הטרד נסגר",
  t3_decide: "הסוכן של הטרד שאל בעצמו",
};
const OUTCOMES: Readonly<Record<string, Said>> = {
  left_alone: ["לא נעשה כלום", "off"],
  stalled: ["הוחלט לדחוף את הטרד", ""],
  nudged: ["נשלחה לטרד הודעה להמשיך", ""],
  filed: ["נרשמה לך משימה ב־Beads", ""],
  give_up: ["הדחיפות לא עזרו, ולא נרשמה משימה", "slow"],
  moved_on: ["הטרד כבר המשיך לבד", "off"],
  cooling_down: ["נדחף לא מזמן, אז חיכו", "off"],
  act_failed: ["הפעולה נכשלה", "failed"],
  bead_failed: ["המשימה לא נרשמה", "failed"],
  bead_gave_up: ["המשימה לא נרשמה", "failed"],
  tasks_kept: ["שום משימה לא נסגרה", "off"],
  tasks_closed: ["נסגרו משימות", ""],
  rule_ran: ["הכלל המשיך לפעולה", ""],
  rule_refused: ["הכלל לא פעל", "off"],
  route_continue: ["הוחלט שהסוכן ימשיך", ""],
  route_integrate: ["הוחלט לבדוק ולשלב", ""],
  route_notify: ["הוחלט להתריע לך", ""],
  route_done: ["הוחלט שהכול גמור", "off"],
  not_sure: ["לא היה בטוח מספיק, אז הוחלט להתריע לך", "slow"],
  not_acted: ["הוחלט, אבל בסוף לא קרה כלום", "off"],
  judge_failed: ["הבדיקה הבאה נכשלה", "failed"],
  answered: ["הסוכן קיבל את התשובה", ""],
  no_answer: ["מנוע ההחלטות לא ענה", "failed"],
};
const CHOICES: Readonly<Record<string, string>> = {
  nudge: "לדחוף את הטרד",
  tell_owner: "אתה צריך להחליט",
  nothing: "לא לעשות כלום",
  continue: "להמשיך",
  integrate: "לבדוק ולשלב",
  notify: "להתריע לך",
  done: "הכול גמור",
};
const outcome = (entry: Entry): Said => OUTCOMES[entry.outcome] ?? [entry.outcome, ""],
  trigger = (entry: Entry) =>
    entry.trigger ? (TRIGGERS[entry.trigger] ?? entry.trigger) : "לא נשמר מה הפעיל";
/** An answer in a few words. The share is how true it is, or how sure the choice. */
const answer = (key: string, said: DecisionEngineAnswer) =>
  said.type === "noul"
    ? `${key === "stalled" ? "תקוע" : key === "answer" ? "כן" : key} ${percent(said.noul)}`
    : said.type === "choice"
      ? `בחר: ${CHOICES[said.choice] ?? said.choice} (בטוח ב־${percent(said.confidence)})`
      : `${key} ${said.score}`;
const answers = (entry: Entry) =>
  Object.entries(entry.answers)
    .map(([key, said]) => answer(key, said))
    .join(" · ");

const WHEN = new Intl.DateTimeFormat("he", {
    day: "numeric",
    month: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }),
  when = (entry: Entry) => WHEN.format(new Date(entry.at));

function asker(desk: PipeDesk, entry: Entry) {
  const own = ASKERS.find(({ id }) => id === entry.asker);
  if (own) return { title: own.title, card: askId(own.id), own };
  const card = ruleCards(desk.board.graph).find((n) => n.params.id === entry.ruleId);
  if (!card)
    return {
      title: entry.asker === "agent" ? "הסוכן שאל את מנוע ההחלטות" : "כלל ששואל את מנוע ההחלטות",
      card: entry.asker === "agent" ? "model" : cardOf(entry.trigger),
    };
  const links = linksOf(desk.board.graph, card),
    step =
      entry.asker === "hook_judge"
        ? links.judges[0]
        : links.actions.find((n) => n.type === "decision");
  return { title: String(card.params.name || "כלל"), card: (step ?? card).id, rule: card.id };
}

/** Lights the whole way of one decision: what started it, what was asked, and what followed. */
function paint(desk: PipeDesk, entry: Entry) {
  const at = asker(desk, entry),
    [came, look] = outcome(entry),
    followed = at.own?.follows.find(({ outcomes }) => outcomes.includes(entry.outcome)),
    last = followed && at.own ? thenId(at.own.id, followed.id) : undefined,
    from = at.own ? DONE : cardOf(entry.trigger),
    path = new Set([from, at.card, ...(at.rule ? [at.rule] : []), ...(last ? [last] : [])]);
  desk.look({
    title: `${when(entry)} · ${came}`,
    path,
    says: new Map<string, Said>([
      [from, [trigger(entry), ""]],
      [at.card, [answers(entry) || came, look]],
      ...(last ? [[last, [came, look]] as const] : []),
    ]),
    above: (id) =>
      id === at.card
        ? h(
            "div",
            { class: "story" },
            part("מה הפעיל", `${trigger(entry)} · ${when(entry)}`),
            part("מה הוא ענה", answers(entry) || "לא הגיעה תשובה"),
            part("מה קרה", came, said(entry.detail)),
            Object.keys(entry.questions).length > 0 &&
              exactly("מה הוא נשאל", inWords(entry.questions)),
            entry.state && exactly("מה הוא קיבל לקרוא", entry.state),
            entry.model &&
              h("small", { dir: "ltr" }, [entry.engine, entry.model].filter(Boolean).join(" · ")),
          )
        : undefined,
  });
  return at.card;
}
function show(desk: PipeDesk, entry: Entry) {
  desk.shell.canvas.reveal(paint(desk, entry));
  void desk.shell.close();
  // The list leaves out the long part, so it comes only for the one that was chosen.
  const shown = desk.run;
  void desk.server
    .ask("hooks.decision", { threadId: entry.threadId, id: entry.id })
    .then((whole) => {
      if (whole && desk.run === shown) paint(desk, whole);
    }, complain);
}

export const LOG: Tab = {
  id: "decisions",
  title: "החלטות",
  open(desk) {
    const list = h("div");
    const draw = (entries: readonly Entry[] | undefined) =>
      fill(
        list,
        entries === undefined
          ? h("p", { class: "empty" }, "טוען את ההחלטות…")
          : entries.length
            ? [
                h("p", { class: "dim small about" }, "בחירת החלטה מראה את כל הדרך שלה בקנבס."),
                entries.map((entry) => {
                  const [came, look] = outcome(entry);
                  return h(
                    "button",
                    { type: "button", class: "item", onclick: () => show(desk, entry) },
                    h(
                      "span",
                      { class: "grow" },
                      h(
                        "span",
                        { class: "run-heading" },
                        h("strong", { dir: "auto" }, asker(desk, entry).title),
                        h("span", { class: `run-status ${look}` }, came),
                      ),
                      h("small", {}, [when(entry), trigger(entry)].join(" · ")),
                      answers(entry) && h("small", { dir: "auto" }, answers(entry)),
                    ),
                    icon("next"),
                  );
                }),
              ]
            : h(
                "div",
                { class: "empty" },
                icon("turn"),
                h("strong", {}, "עוד לא הייתה החלטה בטרד הזה"),
                h("small", {}, "כשמנוע ההחלטות יישאל עליו, יוצגו כאן השאלה, התשובה ומה קרה."),
              ),
      );
    return {
      el: list,
      follow: () => {
        draw(undefined);
        return desk.server.watch("hooks.decisions", { threadId: desk.doc }, draw, (no) =>
          fill(
            list,
            h(
              "p",
              { class: "empty" },
              no.code === "outdated"
                ? "המחשב הזה עוד לא שומר החלטות. הן יופיעו אחרי שיעודכן."
                : no.message,
            ),
          ),
        );
      },
    };
  },
};
