import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, complain, fill, h, toast } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { DONE, ENDS, linksOf, ruleCards } from "./threads-rules.ts";

type HookRun = StudioTopics["hooks.runs"]["data"][number];
type Reviewer = NonNullable<NonNullable<HookRun["result"]>["reviewers"]>[number];
type Said = Run["says"] extends ReadonlyMap<string, infer S> ? S : never;

const STATUS: Readonly<Record<HookRun["status"], Said>> = {
  queued: ["מחכה להתחיל", ""],
  running: ["רץ עכשיו", ""],
  completed: ["הסתיים", ""],
  failed: ["נכשל", "failed"],
  skipped: ["דולג", "off"],
  cancelled: ["בוטל", "off"],
  unknown: ["לא ידוע איך נגמר", "slow"],
};
const ACTIONS: Readonly<Record<HookRun["action"], string>> = {
  agents: "סוכנים בודקים",
  script: "סקריפט",
  workflow: "תהליך",
  off: "בלי פעולה",
};
const REVIEWER = { running: "עובד", completed: "ענה", failed: "נכשל", stopped: "נעצר" };
/** The server says why in English. These are the reasons it has, and the rest stay as they come. */
const REASONS: Readonly<Record<string, string>> = {
  "The rule was removed before it ran": "הכלל נמחק לפני שהגיע תורו",
  "The rule was disabled before it ran": "הכלל כובה לפני שהגיע תורו",
  "The rule was switched off before it ran": "הפעולה של הכלל הוסרה לפני שהגיע תורו",
  "The rule's action changed before it ran": "הפעולה של הכלל הוחלפה לפני שהגיע תורו",
  "The thread was deleted before the hook ran": "השיחה נמחקה לפני שהכלל רץ",
  "The rule no longer matches this run": "הכלל כבר לא מתאים לריצה הזאת",
  "The run is gone": "הריצה כבר לא קיימת",
  "The project is gone": "הפרויקט כבר לא קיים",
  "The rule has no script configured": "לכלל אין סקריפט",
  "The rule has no agents configured": "לכלל אין בודקים",
  "The rule has no workflow configured": "לכלל אין תהליך",
  "Workflows are not available on this server": "אין תהליכים במחשב הזה",
  "The previous run of this rule on this thread is still active":
    "הפעם הקודמת של הכלל בשיחה הזאת עוד רצה",
  "No reviewer finished": "אף בודק לא ענה",
  "No reviewer could be started": "אף בודק לא הצליח להתחיל",
  "The hook run was cancelled": "ההרצה בוטלה",
  "The hook could not finish": "ההרצה לא הצליחה להסתיים",
  "The script could not run.": "הסקריפט לא הצליח לרוץ",
  "The script closed its input before reading the payload.": "הסקריפט סגר את הקלט לפני שקרא אותו",
  "The server stopped while this script was running, so its outcome is unknown.":
    "השרת נעצר בזמן שהסקריפט רץ, אז לא ידוע איך הוא נגמר",
  "The reviewer thread is gone.": "השיחה של הבודק כבר לא קיימת",
  "No model is configured for this reviewer or its project.": "לא נבחר מודל, לא לבודק ולא לפרויקט",
  "The reviewer could not be started.": "הבודק לא הצליח להתחיל",
};
const SHAPES: readonly (readonly [RegExp, (...found: string[]) => string])[] = [
  [
    /^Script exited with code (-?\d+)$/,
    (code) => (code === "0" ? "הסקריפט עבר" : `הסקריפט נכשל, קוד ${code}`),
  ],
  [/^Script timed out after (\d+) seconds$/, (s) => `הסקריפט נעצר אחרי ${s} שניות`],
  [
    /^Script (.+) is not declared in project (.+)$/,
    (script, project) => `בפרויקט ${project} אין סקריפט בשם ${script}`,
  ],
  [
    /^Too many hook runs are active on this thread \(limit (\d+)\)$/,
    (n) => `כבר רצו ${n} פעולות של כללים בשיחה הזאת`,
  ],
  [/^Workflows are off on this server/, () => "תהליכים כבויים במחשב הזה"],
];
function said(reason = "") {
  for (const [shape, words] of SHAPES) {
    const found = shape.exec(reason);
    if (found) return words(...found.slice(1));
  }
  return REASONS[reason] ?? reason;
}

const WHEN = new Intl.DateTimeFormat("he", {
    day: "numeric",
    month: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }),
  when = (run: HookRun) => WHEN.format(new Date(run.createdAt)),
  live = (run: HookRun) => run.status === "queued" || run.status === "running",
  ended = (run: HookRun) => ENDS.find(([end]) => end === run.outcome)?.[1] ?? run.outcome;

/** What the action of a run did, in a few words. */
function did(run: HookRun) {
  const all = run.result?.reviewers ?? [],
    still = all.filter((r) => r.status === "running").length,
    answered = all.filter((r) => r.status === "completed").length;
  if (run.action !== "agents" || !all.length || run.status === "queued")
    return said(run.reason) || STATUS[run.status][0];
  if (run.status === "running" && still === all.length)
    return still === 1 ? "בודק אחד עובד" : `${still} בודקים עובדים`;
  return all.length === 1
    ? `הבודק ${REVIEWER[all[0]!.status ?? "running"]}`
    : `${answered} מתוך ${all.length} בודקים ענו`;
}

/** Lights the way of one run of a rule, on the canvas as it is drawn now. */
function paint(desk: PipeDesk, run: HookRun, stop?: () => void): Run & { readonly at: string } {
  const { see, server } = desk,
    { graph } = desk.board,
    card = ruleCards(graph).find((n) => n.params.id === run.ruleId),
    links = card && linksOf(graph, card),
    action = links?.action?.type === run.action ? links.action : undefined,
    at = action?.id ?? card?.id ?? DONE,
    path = new Set(["sent", "works", DONE]),
    says = new Map<string, Said>([[DONE, [ended(run), ""]]]),
    [status, look] = STATUS[run.status],
    { result } = run,
    reviewer = (r: Reviewer) => {
      const model =
        r.providerInstanceId && r.model
          ? see.model({ instanceId: r.providerInstanceId, model: r.model })
          : "המודל של הפרויקט";
      return h(
        "button",
        {
          type: "button",
          class: "item",
          onclick: () =>
            void server.ask("app.open", { to: "thread", id: r.threadId }).catch(complain),
        },
        h(
          "span",
          { class: "grow" },
          h("strong", {}, `${REVIEWER[r.status ?? "running"]} · ${model}`),
          r.reply ? h("small", { dir: "auto" }, said(r.reply)) : undefined,
        ),
      );
    };
  if (card) {
    path.add(card.id);
    if (run.status === "skipped") says.set(card.id, [said(run.reason) || status, look]);
    else if (action) {
      path.add(action.id);
      says.set(action.id, [did(run), look]);
      // The answer goes back once a script ran or a reviewer answered, as the rule says now.
      const back = run.action === "script" ? result?.exitCode !== undefined : did(run) !== status;
      if (links?.wake && run.status === "completed" && back) path.add(links.wake.id);
    } else says.set(card.id, [`${ACTIONS[run.action]}: ${did(run)}`, look]);
  }
  return {
    at,
    title: `${when(run)} · ${run.ruleName}: ${status}`,
    path,
    says,
    ...(stop ? { stop } : {}),
    above: (id) =>
      id === at
        ? h(
            "div",
            { class: "story" },
            h(
              "p",
              {},
              h("strong", {}, `${run.ruleName} · ${status}`),
              h(
                "small",
                { dir: "auto" },
                [
                  ACTIONS[run.action],
                  see.threads.get(run.threadId)?.title,
                  `הסוכן ${ended(run)}`,
                  when(run),
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
              run.reason ? h("small", { dir: "auto" }, said(run.reason)) : undefined,
              card
                ? action
                  ? undefined
                  : h("small", {}, "מאז הוחלפה הפעולה של הכלל, אז היא לא מסומנת כאן.")
                : h("small", {}, "הכלל הזה כבר לא קיים."),
              result?.pendingChildren
                ? h("small", {}, `${result.pendingChildren} סוכני משנה עוד עבדו כשהכלל התחיל.`)
                : undefined,
            ),
            result?.reviewers?.map(reviewer),
            result?.output ? h("p", {}, h("small", { dir: "ltr" }, result.output)) : undefined,
            h(
              "div",
              { class: "actions" },
              live(run) && server.here?.can.operate && server.has("hooks.cancel")
                ? button(
                    "לעצור",
                    "stop",
                    () =>
                      void server
                        .ask("hooks.cancel", { hookRunId: run.id })
                        .then(() => toast("נעצר"), complain),
                    { class: "b" },
                  )
                : undefined,
              server.has("app.open")
                ? button(
                    "לשיחה",
                    "chat",
                    () =>
                      void server
                        .ask("app.open", { to: "thread", id: run.threadId })
                        .catch(complain),
                    { class: "b" },
                  )
                : undefined,
            ),
          )
        : undefined,
  };
}

const RECENT = { limit: 50 } as const;
/** Shows a run on the canvas. One that still runs is followed until it ends. */
function show(desk: PipeDesk, run: HookRun) {
  const look = (now: HookRun, stop?: () => void) => {
    const painted = paint(desk, now, stop);
    desk.look(painted);
    return painted.at;
  };
  if (!live(run)) desk.shell.canvas.reveal(look(run));
  else {
    let last = run;
    const stop = desk.server.watch(
      "hooks.runs",
      RECENT,
      (runs) => {
        last = runs.find((r) => r.id === run.id) ?? last;
        // Leaving the last look in place when it ended also ends this watch.
        if (desk.run?.stop === stop) look(last, live(last) ? stop : undefined);
      },
      (no) => {
        if (desk.run?.stop === stop) look(last);
        complain(no);
      },
    );
    desk.shell.canvas.reveal(look(run, stop));
  }
  void desk.shell.close();
}

export const RUNS: Tab = {
  id: "runs",
  title: "הרצות",
  open: (desk) => {
    const { server, see } = desk,
      list = h("div"),
      asked = new Set<string>();
    let runs: readonly HookRun[] | undefined;
    const draw = () =>
      fill(
        list,
        runs === undefined
          ? h("p", { class: "empty" }, "טוען")
          : runs.length
            ? runs.map((run) => {
                const [status, look] = STATUS[run.status];
                return h(
                  "button",
                  { type: "button", class: "item", onclick: () => show(desk, run) },
                  h(
                    "span",
                    { class: "grow" },
                    h("strong", { dir: "auto" }, run.ruleName),
                    h(
                      "small",
                      {},
                      [see.threads.get(run.threadId)?.title, when(run)].filter(Boolean).join(" · "),
                    ),
                    h(
                      "small",
                      {
                        class: look === "failed" ? "bad" : look === "slow" ? "warn" : "",
                        dir: "auto",
                      },
                      run.status === "skipped" && run.reason
                        ? `${status}: ${said(run.reason)}`
                        : did(run),
                    ),
                  ),
                );
              })
            : h("p", { class: "empty" }, "עוד לא רץ כאן אף כלל"),
      );
    /** Asks once for the names of the chats that the runs belong to. */
    const name = (all: readonly HookRun[]) => {
      const ids = [...new Set(all.map((r) => r.threadId))].filter(
        (id) => !see.threads.has(id) && !asked.has(id),
      );
      if (!ids.length) return;
      for (const id of ids) asked.add(id);
      void server
        .ask("threads.find", { ids, limit: ids.length })
        .then((found) => {
          for (const id of ids) see.threads.set(id, found.find((t) => t.id === id) ?? null);
          draw();
        })
        .catch(() => undefined);
    };
    return {
      el: h(
        "div",
        {},
        h(
          "p",
          { class: "dim small about" },
          "הפעמים האחרונות שכלל רץ. לחיצה מראה על הקנבס מה קרה, ובכרטיס של הפעולה יש את התשובות.",
        ),
        list,
      ),
      follow: () => {
        draw();
        return server.watch(
          "hooks.runs",
          RECENT,
          (now) => {
            runs = now;
            name(now);
            draw();
          },
          (no) => fill(list, h("p", { class: "empty" }, no.message)),
        );
      },
    };
  },
};
