import { nestPaths } from "@t3tools/client-runtime/studio/changes";
import type { StudioOps, StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, complain, fill, h, toast } from "../dom.ts";
import { select } from "../fields.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { threadField } from "../pickers.ts";
import type { See } from "../see.ts";
import { Refusal } from "../server.ts";
import { DESTINATIONS, PREFIX, stagesOf, type Destination, type Stage } from "./magic-stages.ts";

type Live = StudioTopics["magic.runs"]["data"];
type Result = StudioOps["magic.try"]["output"];
type Entry = StudioOps["magic.history"]["output"][number];
type Trace = Live["stages"][number]["decisions"][number];
type Choice = NonNullable<Trace["choices"]>[number];

/** Why a stage gave no decision. */
const FAILURES: Readonly<Record<string, string>> = {
  not_configured: "חסר מפתח או מודל",
  timeout_or_error: "לא ענה בזמן או נכשל",
  invalid_answer: "התשובה לא הייתה תקינה",
  no_viable_destination: "לא היה לאן לשלוח",
  no_project: "הפרויקט או השיחה כבר לא קיימים",
};
const REASONS: Readonly<Record<string, string>> = {
  ...FAILURES,
  rule_violation: "נבחר יעד שאסרת",
  disabled: "כבוי",
  short_text: "נשלחת כרגיל, בלי בדיקה",
};
const percent = (v: number) => `${Math.round(v * 100)}%`,
  seconds = (ms: number) => `${(ms / 1000).toFixed(1)} שנ'`;

/** One task of a message, and where it goes. */
interface Landing {
  readonly to: Destination;
  /** The chat or the project, when the choice has a name. */
  readonly name: string;
  readonly model: string;
  readonly waits: boolean;
}
const WHERE: Readonly<Record<Destination, (name: string) => string>> = {
  here: () => "השיחה הזאת",
  thread: (name) => name || "שיחה פתוחה",
  sideChat: () => "שיחת צד",
  fork: () => "פיצול של השיחה",
  new: (name) => (name ? `שיחה חדשה ב־${name}` : "שיחה חדשה"),
};
const KINDS: Readonly<Record<string, Destination>> = {
  Here: "here",
  "Existing thread": "thread",
  "Side chat": "sideChat",
  Fork: "fork",
  "New thread": "new",
};
/** The server numbers options of one kind: "New thread 2" is the second project. */
const kindOf = (label: string) => KINDS[label.replace(/ \d+$/, "")];
const nameOf = (c: Choice, option = c.selected) => c.optionNames?.[c.options.indexOf(option)] ?? "",
  about = (c: Choice, what: string) => c.question.startsWith(what),
  sure = (c: Choice) => (c.confidence === undefined ? "" : ` · ${percent(c.confidence)}`),
  said = (c: Choice, option = c.selected) => {
    const to = kindOf(option),
      name = nameOf(c, option);
    if (to) return WHERE[to](name);
    return name || ({ Local: "בתיקייה של הפרויקט", Worktree: "בעותק נפרד" }[option] ?? option);
  };
const splits = (t: Trace) =>
  (t.choices ?? []).filter((c) => about(c, "Boundary") && c.selected !== "same");

const landingsOf = (
  tasks: NonNullable<Result["tasks"]> | Entry["tasks"],
  see: See,
): readonly Landing[] =>
  tasks.map(({ destination: d, modelSelection, dependsOn }) => ({
    to: d._tag,
    name: d._tag === "thread" ? d.title : d._tag === "here" ? "" : see.project(d.projectId),
    model: modelSelection ? see.model(modelSelection) : "",
    waits: (dependsOn?.length ?? 0) > 0,
  }));
/** Where a run that only tells its choices is going: the last stage that chose has the last word. */
function chosenIn(stages: Live["stages"]): readonly Landing[] {
  const last = stages
    .flatMap((s) => s.decisions)
    .findLast((t) => t.choices?.some((c) => about(c, "Destination")));
  return (last?.choices ?? [])
    .filter((c) => about(c, "Destination"))
    .flatMap((c) => {
      const to = kindOf(c.selected),
        model = last!.choices!.find(
          (m) => m.question === c.question.replace("Destination", "Model"),
        );
      return to ? [{ to, name: nameOf(c), model: model ? nameOf(model) : "", waits: false }] : [];
    });
}
/** What each stage did, from the choices that a finished run left. */
function stagesFrom(
  pipeline: readonly Stage[],
  decisions: readonly Trace[],
  reason = "",
): Live["stages"] {
  const last = decisions.reduce((a, t) => Math.max(a, t.stageIndex ?? -1), -1),
    ended = decisions.filter((t) => t.stageIndex === last),
    // An engine that only split the message stopped before it chose where to.
    broke =
      last < 0
        ? 0
        : pipeline[last] === "engine" && ended.every((t) => t.stage === "boundaries")
          ? last
          : Math.min(last + 1, pipeline.length - 1),
    failed = reason in FAILURES ? broke : pipeline.length;
  return pipeline.map((kind, i) => {
    const mine = decisions.filter((t) => t.stageIndex === i);
    return {
      kind,
      state: i < failed ? "done" : i === failed ? "failed" : "notReached",
      ...(mine.length ? { latencyMs: mine.reduce((a, t) => a + t.latencyMs, 0) } : {}),
      decisions: mine,
    };
  });
}

interface Seen {
  readonly targetKind: Live["targetKind"];
  readonly pipeline: readonly Stage[] | undefined;
  readonly stages: Live["stages"];
  readonly gathered?: Live["gathered"];
  readonly result?: Live["result"];
  readonly landings: readonly Landing[];
}
/** What happened, or would happen, in a few words. `breaks`: without a decision, a real one fails. */
function verdict(
  { result, landings }: Pick<Seen, "result" | "landings">,
  tried?: { readonly breaks: boolean },
) {
  if (!result) return "בודק את ההודעה";
  const { disposition, outcome, reason = "", confidence } = result,
    held = disposition === "hold",
    asks = disposition === "review" || (disposition === undefined && outcome === "propose"),
    to = [...new Set(landings.map((l) => WHERE[l.to](l.name)))],
    where = to.length > 2 ? `${landings.length} מקומות` : to.join(" ו");
  if (outcome === undefined) return "נעצר לפני שהייתה תשובה";
  if (reason in REASONS) {
    const then = held
      ? "ההודעה נשארת בתיבה"
      : asks
        ? tried?.breaks && reason in FAILURES
          ? "בהודעה אמיתית תופיע שגיאה, והטיוטה נשארת"
          : "הוא שואל אותך"
        : "נשלחת כרגיל";
    return `${REASONS[reason]}. ${then}`;
  }
  const words = held
    ? "נשארת בתיבה"
    : asks
      ? `שואל לפני שליחה${where ? ` אל ${where}` : ""}`
      : `${tried ? "הייתה נשלחת" : "נשלחת"}${where ? ` אל ${where}` : " כרגיל"}`;
  return `${words}${confidence === undefined ? "" : ` · ${percent(confidence)}`}`;
}

/** Everything one stage was asked and what it chose. */
function explain(stage: Live["stages"][number]) {
  const options = (c: Choice) => {
    const rest = c.options.filter((o) => o !== c.selected).map((o) => said(c, o));
    return rest.length
      ? `במקום ${rest.slice(0, 4).join(", ")}${rest.length > 4 ? ` ועוד ${rest.length - 4}` : ""}`
      : "זו הייתה האפשרות היחידה";
  };
  return stage.decisions.flatMap((t) => {
    const who = t.model ?? (t.engine === "jev" ? "Jev" : t.engine === "gemini" ? "Gemini" : "");
    if (t.stage === "boundaries") {
      const cuts = splits(t);
      return [
        h(
          "p",
          {},
          h("strong", {}, cuts.length ? `חילק ל־${cuts.length + 1} משימות` : "משימה אחת, בלי לחלק"),
          h("small", {}, [who, seconds(t.latencyMs)].filter(Boolean).join(" · ")),
        ),
      ];
    }
    const many = new Set((t.choices ?? []).map((c) => c.question.split(" ").at(-1))).size > 1;
    return [
      ...(t.choices ?? []).map((c) =>
        h(
          "p",
          {},
          h(
            "strong",
            { dir: "auto" },
            `${many ? `משימה ${c.question.split(" ").at(-1)}, ` : ""}${about(c, "Destination") ? "לאן" : about(c, "Model") ? "מודל" : "איפה עובדים"}: ${said(c)}${sure(c)}`,
          ),
          h("small", { dir: "auto" }, options(c)),
        ),
      ),
      who ? h("p", {}, h("small", {}, `${who} · ${seconds(t.latencyMs)}`)) : [],
    ].flat();
  });
}

/** Lights the way that a message took on the canvas. */
function paint(desk: PipeDesk, seen: Seen, title: string): Run {
  const path = new Set<string>(["skip", "context", "guide", "projects", "models"]),
    says = new Map<string, Run["says"] extends ReadonlyMap<string, infer S> ? S : never>(),
    { result, gathered, landings, stages } = seen,
    { graph } = desk.board,
    cards = stagesOf(graph).steps,
    fits =
      seen.pipeline !== undefined &&
      seen.pipeline.length === cards.length &&
      seen.pipeline.every((kind, i) => kind === cards[i]!.type),
    failed = stages.find((s) => s.state === "failed");
  path.add(seen.targetKind === "new" ? "from-draft" : "from-thread");
  if (gathered) {
    says.set("context", [`${gathered.threadCount} שיחות, ${gathered.modelCount} מודלים`, ""]);
    if (gathered.memory === "used") path.add("memory");
    says.set("memory", [
      { used: "נמצא מידע", empty: "אין מידע שקשור", late: "לא הספיק לענות", off: "כבוי" }[
        gathered.memory
      ],
      gathered.memory === "late" ? "slow" : "",
    ]);
  }
  if (fits)
    stages.forEach((s, i) => {
      const { id } = cards[i]!,
        cuts = s.decisions.flatMap(splits).length,
        to = s.decisions
          .flatMap((t) => t.choices ?? [])
          .filter((c) => about(c, "Destination"))
          .map((c) => said(c)),
        did = [
          to.length > 1 ? `${to.length} משימות` : to[0],
          to.length ? "" : cuts ? `חילק ל־${cuts + 1} משימות` : "אין בין מה לבחור",
          s.latencyMs === undefined ? "" : seconds(s.latencyMs),
        ];
      if (s.state !== "waiting" && s.state !== "notReached") path.add(id);
      if (s.state === "running") says.set(id, ["עובד", ""]);
      else if (s.state === "failed")
        says.set(id, [REASONS[result?.reason ?? ""] ?? "לא החליט", "failed"]);
      else if (s.state === "notReached") says.set(id, ["לא הגיע לכאן", "off"]);
      else if (s.state === "done") says.set(id, [did.filter(Boolean).join(" · "), ""]);
    });
  if (result) {
    const { confidence, disposition } = result;
    if (failed) {
      path.add("stuck");
      says.set("stuck", [REASONS[result.reason ?? ""] ?? "לא הייתה החלטה", "slow"]);
    } else {
      for (const id of ["stuck", "linked", "gate"]) path.add(id);
      const waits = landings.filter((l) => l.waits).length;
      if (waits) says.set("linked", [waits === 1 ? "משימה אחת מחכה" : `${waits} משימות מחכות`, ""]);
      if (confidence !== undefined)
        says.set("gate", [
          `${percent(confidence)}, ${disposition === "send" || disposition === undefined ? "מספיק" : "לא מספיק כדי לשלוח לבד"}`,
          disposition === "send" || disposition === undefined ? "" : "slow",
        ]);
      if (disposition !== "hold" && landings.length) path.add("undo");
      for (const [kind, id] of DESTINATIONS) {
        const here = landings.filter((l) => l.to === kind);
        if (!here.length || disposition === "hold") continue;
        path.add(id);
        const [one] = here;
        says.set(id, [
          here.length > 1
            ? `${here.length} משימות`
            : [one!.name, one!.model].filter(Boolean).join(" · ") || "משימה אחת",
          "",
        ]);
      }
    }
  }
  return {
    title,
    path,
    says,
    above: (id) => {
      const i = cards.findIndex((n) => n.id === id),
        stage = fits ? stages[i] : undefined;
      return stage?.decisions.length ? h("div", { class: "story" }, explain(stage)) : undefined;
    },
  };
}
const seenLive = (run: Live): Seen => ({ ...run, landings: chosenIn(run.stages) });

/** Shows messages on the canvas while they are decided, wherever they are written. */
function follow(desk: PipeDesk) {
  let shown: Live | undefined;
  const stop = desk.server.watch(
      "magic.runs",
      null,
      (run) => {
        // Two can overlap, such as a message that is sent while another one is still written.
        if (shown && run.startedAt < shown.startedAt) return;
        shown = run;
        const seen = seenLive(run);
        desk.look({ ...paint(desk, seen, verdict(seen)), stop });
      },
      (no) => {
        desk.look(undefined);
        complain(no);
      },
    ),
    waiting: Run = {
      title: "מחכה להודעה. כותבים אותה באפליקציה, והדרך שלה תופיע כאן",
      path: new Set(),
      says: new Map(),
      stop,
    };
  if (!shown) desk.look(waiting);
  void desk.shell.close();
}

export const TRY: Tab = {
  id: "try",
  title: "ניסיון",
  open: (desk) => {
    const { server, see } = desk,
      text = h("textarea", {
        id: "try-text",
        rows: 4,
        dir: "auto",
        placeholder: "כותבים הודעה כמו באפליקציה",
        "aria-label": "ההודעה לניסיון",
      }),
      place = h("div"),
      out = h("div", { class: "story", role: "status" }),
      go = button("לנסות", "play", () => void run(), { class: "b main" }) as HTMLButtonElement;
    let threadId = "",
      projectId = "";
    const drawPlace = () =>
      fill(
        place,
        threadField(
          {
            id: "try-thread",
            type: "thread",
            label: "איפה היא נכתבת",
            none: "טיוטה של שיחה חדשה",
            value: "",
          },
          {
            value: threadId,
            params: {},
            set: (v) => {
              threadId = String(v ?? "");
              drawPlace();
            },
          },
          see,
          server,
        ),
        threadId
          ? undefined
          : h(
              "div",
              { class: "field" },
              h("label", { for: "try-project" }, "פרויקט"),
              select(
                "try-project",
                [["", "לפי ההודעה"], ...see.projects()],
                projectId,
                (v) => (projectId = v),
              ),
            ),
      );
    const run = async () => {
      const message = text.value.trim(),
        [problem] = desk.reading.problems;
      if (!message) return text.focus();
      if (problem) return toast(`קודם צריך לתקן: ${problem.text}`);
      const { magicComposer: settings } = nestPaths(
          Object.fromEntries(
            desk.changes.filter((c) => c.path.startsWith(PREFIX)).map((c) => [c.path, c.next]),
          ),
        ) as { magicComposer?: StudioOps["magic.try"]["input"]["settings"] },
        pipeline = stagesOf(desk.board.graph).steps.map((n) => n.type as Stage),
        targetKind = threadId ? "existing" : "new";
      let mine: Live | undefined, old: string | undefined;
      go.disabled = true;
      fill(out, h("p", { class: "dim" }, "בודק. זה יכול לקחת עד דקה."));
      desk.look(paint(desk, { targetKind, pipeline, stages: [], landings: [] }, "בודק את ההודעה"));
      void desk.shell.close();
      const stop = server.watch("magic.runs", null, (live) => {
        // The first one to arrive may be an older message, which has nothing to do with this one.
        if (mine === undefined && old === undefined && live.result) old = live.runId;
        if (
          live.runId === old ||
          live.requestedBy !== "preview" ||
          live.targetKind !== targetKind ||
          (mine && live.runId !== mine.runId)
        )
          return;
        mine = live;
        if (!live.result) desk.look(paint(desk, seenLive(live), "בודק את ההודעה"));
      });
      try {
        const got = await server.ask(
            "magic.try",
            {
              text: message,
              ...(threadId ? { threadId } : projectId ? { projectId } : {}),
              ...(settings ? { settings } : {}),
            },
            300,
          ),
          seen: Seen = {
            targetKind,
            pipeline,
            stages: mine?.result
              ? mine.stages
              : stagesFrom(pipeline, got.decisions ?? [], got.reason),
            ...(mine?.gathered ? { gathered: mine.gathered } : {}),
            result: { ...got, latencyMs: Math.round(got.latencyMs) },
            landings: landingsOf(got.tasks ?? [], see),
          },
          title = verdict(seen, { breaks: !desk.reading.values[`${PREFIX}onNoDecision`] });
        desk.look(paint(desk, seen, title));
        fill(
          out,
          h("p", {}, h("strong", {}, title)),
          (got.tasks ?? []).map((t, i) => {
            const landing = seen.landings[i]!;
            return h(
              "p",
              {},
              h(
                "strong",
                {},
                [WHERE[landing.to](landing.name), landing.model].filter(Boolean).join(" · "),
              ),
              h("small", { dir: "auto" }, t.text),
            );
          }),
          h(
            "p",
            {},
            h(
              "small",
              {},
              `${seconds(got.latencyMs)}. לוחצים על שלב בקנבס כדי לראות מה הוא בחר ולמה.`,
            ),
          ),
        );
      } catch (e) {
        desk.look(undefined);
        const old = settings && e instanceof Refusal && e.code === "outdated",
          said = e instanceof Error ? e.message : "זה לא הצליח";
        fill(
          out,
          h(
            "p",
            { class: "said bad" },
            old
              ? "המחשב הזה לא יודע לנסות שינויים שעוד לא נשמרו. אפשר לשמור ואז לנסות, או לעדכן אותו"
              : said,
          ),
        );
      } finally {
        stop();
        go.disabled = false;
      }
    };
    drawPlace();
    return {
      el: h(
        "div",
        {},
        h(
          "p",
          { class: "dim small about" },
          "שום דבר לא נשלח. הבדיקה עובדת לפי הקנבס כמו שהוא עכשיו, גם לפני שמירה, והמודלים עונים באמת.",
        ),
        h("div", { class: "field" }, text),
        place,
        h("div", { class: "actions" }, go),
        out,
      ),
    };
  },
};

const WHEN = new Intl.DateTimeFormat("he", {
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
export const HISTORY: Tab = {
  id: "history",
  title: "היסטוריה",
  open: (desk) => {
    const { server, see } = desk,
      list = h("div"),
      show = (e: Entry) => {
        const seen: Seen = {
          targetKind: e.targetKind,
          pipeline: e.pipeline,
          stages: stagesFrom(e.pipeline ?? [], e.decisions ?? [], e.reason),
          result: e,
          landings: landingsOf(e.tasks, see),
        };
        desk.look(paint(desk, seen, `${WHEN.format(new Date(e.recordedAt))}: ${verdict(seen)}`));
        void desk.shell.close();
      },
      row = (e: Entry) =>
        h(
          "button",
          { type: "button", class: "item", onclick: () => show(e) },
          h(
            "span",
            { class: "grow" },
            h("strong", {}, verdict({ result: e, landings: landingsOf(e.tasks, see) })),
            h(
              "small",
              {},
              [
                WHEN.format(new Date(e.recordedAt)),
                e.source === "agent" ? "סוכן שלח" : "",
                seconds(e.latencyMs),
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        ),
      load = () =>
        server.ask("magic.history", { limit: 50 }).then(
          (entries) =>
            fill(
              list,
              entries.length
                ? entries.map(row)
                : h("p", { class: "empty" }, "עוד לא נבדקה כאן אף הודעה"),
            ),
          (e: unknown) =>
            fill(list, h("p", { class: "empty" }, e instanceof Error ? e.message : "לא נטען")),
        );
    return {
      el: h(
        "div",
        {},
        server.has("magic.runs")
          ? h(
              "div",
              { class: "actions" },
              button("לעקוב בזמן אמת", "ear", () => follow(desk), { class: "b" }),
            )
          : undefined,
        h(
          "p",
          { class: "dim small" },
          "מה הוחלט על ההודעות האחרונות. לחיצה מראה את הדרך על הקנבס.",
        ),
        list,
      ),
      follow: () => {
        void load();
        return () => undefined;
      },
    };
  },
};
