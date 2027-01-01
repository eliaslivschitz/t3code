import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, complain, fill, h, icon, toast } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { cardOf, DONE, ENDS, linksOf, MOMENTS, ruleCards } from "./threads-rules.ts";

/** A run of a rule, and the computer that it ran on. */
type HookRun = StudioTopics["hooks.runs"]["data"][number] & { readonly env: string };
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
const actionOf = (run: HookRun) =>
  run.decision === true ? "decision" : run.wrote === true ? "text" : run.action;
const ACTIONS: Readonly<Record<ReturnType<typeof actionOf>, string>> = {
  agents: "סוכנים בודקים",
  script: "סקריפט",
  workflow: "תהליך",
  decision: "מנוע ההחלטות",
  text: "טקסט לזיכרון",
  off: "בלי פעולה",
};
const ROUTES = {
  continue: "ביקש מהסוכן להמשיך",
  integrate: "ביקש מהסוכן לבדוק ולשלב",
  notify: "התריע לך",
  done: "לא נשאר מה לעשות",
};
/** The same routes when nothing came of them. */
const CHOICES = {
  continue: "בחר להמשיך",
  integrate: "בחר בדיקה ושילוב",
  notify: "בחר להתריע לך",
  done: "בחר לא לעשות דבר",
};
const PHONE = {
  posted: "הגיע לטלפון",
  unavailable: "הטלפון לא היה מחובר",
  failed: "לא הגיע לטלפון",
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
  "Workflows are not available on this server": "אין שם תהליכים",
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
  "The run changed no files": "לא השתנו קבצים",
  "The work looked unfinished, so the agent was asked to go on.":
    "העבודה נראתה לא גמורה, אז הסוכן התבקש להמשיך",
  "The work looked finished, so the agent was asked to verify and integrate it.":
    "העבודה נראתה גמורה, אז הסוכן התבקש לבדוק ולשלב אותה",
  "It looks like you need to see this.": "נראה שכדאי לך לראות את זה",
  "Nothing was left to do.": "לא נשאר מה לעשות",
  "The Decision Engine could not answer, so nothing was started.":
    "מנוע ההחלטות לא הצליח לענות, אז שום דבר לא התחיל",
  "The Decision Engine gave no usable answer, so nothing was started.":
    "מנוע ההחלטות לא נתן תשובה ברורה, אז שום דבר לא התחיל",
  "The owner could not be notified": "לא היה אפשר להתריע לך",
  "The rule changed before it acted": "הכלל השתנה לפני שהוא פעל",
  "The thread was archived or deleted": "השיחה נמחקה או עברה לארכיון",
  "The thread moved on": "השיחה כבר המשיכה",
  "The thread already waits for the owner": "השיחה כבר מחכה לך",
  "Child threads are still working": "סוכני משנה עוד עובדים",
  "A hook started this run": "כלל אחר התחיל את הריצה הזאת",
  "This moment has no turn left to put a text in front of":
    "ברגע הזה כבר לא היה תור שהטקסט יכול לבוא לפניו",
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
  [/^The run took less than (\d+) minutes$/, (n) => `הריצה הייתה קצרה מ־${n} דקות`],
  [
    /^The judge said no \((\d+)% yes, (\d+)% needed\)$/,
    (yes, needed) => `מנוע ההחלטות ענה לא: ${yes}% שכן, וצריך ${needed}%`,
  ],
  [
    /^The Decision Engine was not sure enough \((\d+)%, (\d+)% needed\), so nothing was started\.$/,
    (sure, needed) => `מנוע ההחלטות היה בטוח רק ב־${sure}%, וצריך ${needed}%, אז שום דבר לא התחיל`,
  ],
  [/^Wrote "(.+)"$/, (name) => `נכתב לזיכרון ״${name}״`],
  [
    /^"(.+)" was not written and keeps its last text/,
    (name) => `המודל לא כתב כלום, אז ״${name}״ נשאר כמו שהיה`,
  ],
  [/^The message came from /, () => "ההודעה הגיעה ממישהו שהכלל לא בשבילו"],
  [/^The judge could not answer: /, () => "מנוע ההחלטות לא הצליח לענות"],
  [/^Workflows are off on this server/, () => "התהליכים כבויים שם"],
];
export function said(reason = "") {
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
  ended = (run: HookRun) => ENDS.find(([end]) => end === run.outcome)?.[1] ?? run.outcome,
  /** The moment that the rule waited for, in words. */
  at = (run: HookRun) =>
    MOMENTS.find(([moment]) => moment === run.moment)?.[2] ?? `הסוכן ${ended(run)}`;
/** What a chat went through before a moment. A limit stops it while the agent works. */
const WAY = {
  thread_opened: ["sent"],
  turn_starting: ["sent", "starts"],
  run_waiting: ["sent", "starts", "works", "asks"],
  limit_reached: ["sent", "starts", "works", "limit"],
  run_settled: ["sent", "starts", "works", DONE],
  pull_request_merged: ["sent", "starts", "works", DONE, "merged"],
  thread_settled: ["sent", "starts", "works", DONE, "closed"],
};

/** What the action of a run did, in a few words. */
function did(run: HookRun) {
  const { decisionRoute, phoneDelivery, inAppDelivery } = run.result ?? {};
  if (decisionRoute)
    return [
      (run.status === "completed" ? ROUTES : CHOICES)[decisionRoute],
      phoneDelivery && PHONE[phoneDelivery],
      inAppDelivery && (inAppDelivery === "recorded" ? "מופיע ב־T3 Code" : "לא נרשם ב־T3 Code"),
      ...(run.status === "completed" ? [] : [said(run.reason) || STATUS[run.status][0]]),
    ]
      .filter(Boolean)
      .join(" · ");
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
    step = run.step ?? 0,
    drawn = links?.actions[step],
    action = drawn?.type === actionOf(run) ? drawn : undefined,
    asks = links?.judges[0],
    // The moment itself or the question kept it from starting.
    judged = asks && run.reason?.startsWith("The judge") ? asks : undefined,
    from = cardOf(run.moment),
    spot = judged?.id ?? action?.id ?? card?.id ?? from,
    path = new Set<string>(WAY[run.moment ?? "run_settled"]),
    says = new Map<string, Said>(from === DONE ? [[DONE, [ended(run), ""]]] : []),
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
            void server
              .ask("app.open", { to: "thread", id: r.threadId }, { env: run.env })
              .catch(complain),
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
    if (asks && (judged || run.status !== "skipped" || step)) path.add(asks.id);
    // This run is one step. The ones before it have runs of their own in the list.
    for (const n of links!.actions.slice(0, step)) path.add(n.id);
    if (run.status === "skipped") {
      const there = judged ?? (step ? action : undefined) ?? card;
      path.add(there.id);
      says.set(there.id, [said(run.reason) || status, look]);
    } else if (action) {
      path.add(action.id);
      says.set(action.id, [did(run), look]);
      // The answer goes back once a script ran or a reviewer answered, as the rule says now.
      const back = run.action === "script" ? result?.exitCode !== undefined : did(run) !== status;
      if (
        links?.wake &&
        links.answers === action &&
        back &&
        (run.status === "completed" || run.status === "failed") &&
        ["any", run.status].includes(String(links.wake.params.on))
      )
        path.add(links.wake.id);
    } else says.set(card.id, [`${ACTIONS[actionOf(run)]}: ${did(run)}`, look]);
  }
  return {
    at: spot,
    title: `${when(run)} · ${run.ruleName}: ${status}`,
    path,
    says,
    ...(stop ? { stop } : {}),
    above: (id) =>
      id === spot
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
                  step ? `${ACTIONS[actionOf(run)]}, פעולה ${step + 1}` : ACTIONS[actionOf(run)],
                  see.threads.get(run.threadId)?.title,
                  at(run),
                  when(run),
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
              run.reason ? h("small", { dir: "auto" }, said(run.reason)) : undefined,
              card
                ? action || judged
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
              live(run) && see.computer(run.env)?.can.operate && server.has("hooks.cancel")
                ? button(
                    "לעצור",
                    "stop",
                    () =>
                      void server
                        .ask("hooks.cancel", { hookRunId: run.id }, { env: run.env })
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
                        .ask("app.open", { to: "thread", id: run.threadId }, { env: run.env })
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
        const now = runs.find((r) => r.id === run.id);
        if (now) last = { ...now, env: run.env };
        // Leaving the last look in place when it ended also ends this watch.
        if (desk.run?.stop === stop) look(last, live(last) ? stop : undefined);
      },
      (no) => {
        if (desk.run?.stop === stop) look(last);
        complain(no);
      },
      run.env,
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
          ? h("p", { class: "empty" }, "טוען הרצות של כללים…")
          : runs.length
            ? [
                h(
                  "p",
                  { class: "dim small about" },
                  "בחירת הרצה תציג את המסלול שלה בקנבס. התשובות זמינות בכרטיס הפעולה.",
                ),
                runs.map((run) => {
                  const [status, look] = STATUS[run.status],
                    detail = did(run);
                  return h(
                    "button",
                    { type: "button", class: "item", onclick: () => show(desk, run) },
                    h(
                      "span",
                      { class: "grow" },
                      h(
                        "span",
                        { class: "run-heading" },
                        h("strong", { dir: "auto" }, run.ruleName),
                        h(
                          "span",
                          { class: "run-status " + (live(run) ? "running" : look) },
                          status,
                        ),
                      ),
                      h(
                        "small",
                        {},
                        [
                          run.step ? `פעולה ${run.step + 1}` : undefined,
                          see.threads.get(run.threadId)?.title,
                          when(run),
                          see.nameOf(run.env),
                        ]
                          .filter(Boolean)
                          .join(" · "),
                      ),
                      detail !== status &&
                        h(
                          "small",
                          {
                            class: look === "failed" ? "bad" : look === "slow" ? "warn" : "",
                            dir: "auto",
                          },
                          detail,
                        ),
                    ),
                    icon("next"),
                  );
                }),
              ]
            : h(
                "div",
                { class: "empty" },
                icon("hook"),
                h("strong", {}, "אין עדיין הרצות"),
                h("small", {}, "כשכלל יופעל, יוצגו כאן השיחה, זמן ההרצה והתוצאה."),
              ),
      );
    /** Asks once for the names of the chats that the runs belong to. */
    const name = (all: readonly HookRun[]) => {
      const wanted = all
        .filter((r) => !see.threads.has(r.threadId) && !asked.has(r.threadId))
        .map((r) => ({ env: r.env, id: r.threadId }));
      if (!wanted.length) return;
      for (const { id } of wanted) asked.add(id);
      void see.findThreads(wanted).then(draw);
    };
    return {
      el: list,
      follow: () => {
        draw();
        return server.watchEach(
          "hooks.runs",
          RECENT,
          (all) => {
            runs = all
              .flatMap(({ env, data }) => data.map((run) => ({ ...run, env })))
              .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
              .slice(0, RECENT.limit);
            name(runs);
            draw();
          },
          (no) => fill(list, h("p", { class: "empty" }, no.message)),
        );
      },
    };
  },
};
