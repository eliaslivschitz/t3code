import { nestPaths } from "@t3tools/client-runtime/studio/changes";
import { magicComposerRules } from "@t3tools/client-runtime/studio/magic-flow";
import type { StudioOps, StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, complain, fill, h, toast } from "../dom.ts";
import { select } from "../fields.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { threadField } from "../pickers.ts";
import type { See } from "../see.ts";
import { Refusal } from "../server.ts";
import { briefly, whatItDid } from "./magic-questions.ts";
import {
  DESTINATIONS,
  ENDS,
  isStage,
  PREFIX,
  TRIAL,
  type Destination,
  type Stage,
} from "./magic-stages.ts";
import { isAll, projectIn, threadIn } from "./magic-scopes.ts";
import { wayOn } from "./magic-steps.ts";

type Live = StudioTopics["magic.runs"]["data"];
type Result = StudioOps["magic.try"]["output"];
/** A decision of the past, and the computer that made it. */
type Entry = StudioOps["magic.history"]["output"][number] & { readonly env: string };
type Sample = StudioOps["magic.backtest"]["output"]["samples"][number];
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
  dead_end: "הדרך נקטעת באמצע",
};
/** These end a run before its first step. */
const EARLY: ReadonlySet<string | undefined> = new Set(["disabled", "no_project", "short_text"]);
/** How a way can end by itself, without a decision and without a failure. */
const ENDED: Readonly<Record<string, string>> = {
  straight: "נשלחת כרגיל",
  kept: "נשארת בתיבה",
};
const percent = (v: number) => `${Math.round(v * 100)}%`,
  seconds = (ms: number) => `${(ms / 1000).toFixed(1)} שנ'`,
  /** Why a message of the past did not reach its project, or that it did. */
  outcomeOf = (sample: Sample, see: See) => {
    if (sample.match) return "הגיעה לפרויקט הנכון";
    const went = sample.routedProjectIds.map(see.project);
    if (went.length)
      return `הלכה אל ${went.join(", ")} במקום אל ${see.project(sample.expectedProjectId)}`;
    return REASONS[sample.reason] ?? ENDED[sample.reason] ?? "לא נבחר לה פרויקט";
  };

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
/** An older computer splits inside the engine, with a question for every gap between two words. */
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
/** A step that decides, by its card. */
interface Decider extends Omit<Live["stages"][number], "step"> {
  readonly id: string;
}
interface Seen {
  readonly targetKind: Live["targetKind"];
  readonly deciders: readonly Decider[];
  /** The cards that it went through, in order. An older server does not tell them. */
  readonly way?: readonly string[] | undefined;
  readonly questions?: Live["questions"];
  readonly gathered?: Live["gathered"];
  readonly result?: Live["result"];
  readonly landings: readonly Landing[];
}

/**
 * Finds the card of a step. The settings pages keep no names of cards, so a way that they can hold
 * has the names that the server gives it.
 */
function cardsOn(desk: PipeDesk) {
  const names = magicComposerRules(wayOn(desk.board.graph, desk.base ?? {}))?.names ?? [],
    cards = new Map([...names].map(([id, name]) => [name, id]));
  return (step: string) => cards.get(step) ?? step;
}
const wayOf = (path: readonly string[] | undefined, card: (step: string) => string) =>
  path && { way: path.map(card) };
const seenLive = (desk: PipeDesk, run: Live): Seen => {
  const card = cardsOn(desk);
  return {
    ...run,
    ...wayOf(run.path, card),
    deciders: run.stages.map((s, i) => ({ ...s, id: card(s.step ?? `stage-${i}`) })),
    landings: chosenIn(run.stages),
  };
};
/** What each step that decides did, from what a finished run left. */
function decidersFrom(
  desk: PipeDesk,
  {
    path,
    pipeline = [],
    decisions = [],
    reason = "",
  }: Pick<Entry, "path" | "pipeline" | "decisions" | "reason">,
): readonly Decider[] {
  const card = cardsOn(desk),
    { graph, node } = desk.board,
    did = (kind: Stage, id: string, mine: readonly Trace[], state: Decider["state"]): Decider => ({
      id,
      kind,
      state,
      ...(mine.length ? { latencyMs: mine.reduce((a, t) => a + t.latencyMs, 0) } : {}),
      decisions: mine,
    });
  if (path) {
    const way = path.map(card),
      met = way.filter((id) => isStage(node(id) ?? { type: "" }));
    return met.map((id) => {
      const mine = decisions.filter((t) => t.step !== undefined && card(t.step) === id),
        after = way[way.indexOf(id) + 1],
        outs = graph.wires.filter((w) => w.from === id && w.to === after).map((w) => w.out),
        gaveUp = outs.length ? !outs.includes("out") : reason in FAILURES && id === met.at(-1);
      return did(
        node(id)!.type as Stage,
        id,
        mine,
        gaveUp || (outs.includes("failed") && !mine.length) ? "failed" : "done",
      );
    });
  }
  if (EARLY.has(reason))
    return pipeline.map((kind, i) => did(kind, card(`stage-${i}`), [], "notReached"));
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
  return pipeline.map((kind, i) =>
    did(
      kind,
      card(`stage-${i}`),
      decisions.filter((t) => t.stageIndex === i),
      i < failed ? "done" : i === failed ? "failed" : "notReached",
    ),
  );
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
  if (reason in ENDED) return ENDED[reason]!;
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
function explain(stage: Decider) {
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
function paint(desk: PipeDesk, seen: Seen, title: string, trial = false): Run {
  const says = new Map<string, Run["says"] extends ReadonlyMap<string, infer S> ? S : never>(),
    { result, gathered, landings, way, questions = [] } = seen,
    { board } = desk,
    { wires, nodes } = board.graph,
    card = cardsOn(desk),
    typeOf = (id: string) => board.node(id)?.type,
    // The canvas can have changed since, and then a name stands for something else.
    deciders = seen.deciders.filter((d) => typeOf(d.id) === d.kind),
    failed = deciders.some((d) => d.state === "failed"),
    over = result && !failed,
    path = new Set([
      ...(trial ? nodes.filter((n) => n.type === TRIAL).map((n) => n.id) : []),
      seen.targetKind === "new" ? "from-draft" : "from-thread",
      ...(way ??
        (EARLY.has(result?.reason)
          ? []
          : [
              ...[
                "context",
                ...questions.map((q) => q.id),
                ...(over ? ["linked", "gate"] : []),
              ].map(card),
              ...deciders
                .filter((d) => d.state !== "waiting" && d.state !== "notReached")
                .map((d) => d.id),
              ...(over && result.disposition !== "hold" && landings.length ? ["send"] : []),
            ])),
    ]),
    sent = path.has("send") && result?.disposition !== "hold",
    asks = result?.disposition === "review";
  for (const { id, type } of nodes) {
    if (!["memory", "guide", "projects", "models"].includes(type)) continue;
    const { memory } = gathered ?? {};
    if (
      wires.some((w) => w.from === id && path.has(w.to)) &&
      (type !== "memory" || memory === "used")
    )
      path.add(id);
    if (type === "memory" && memory)
      says.set(id, [
        { used: "נמצא מידע", empty: "אין מידע שקשור", late: "לא הספיק לענות", off: "כבוי" }[memory],
        memory === "late" ? "slow" : "",
      ]);
  }
  const last = (type: string) => (way ?? [...path]).findLast((id) => typeOf(id) === type),
    after = (id: string) => {
      const next = way?.[way.indexOf(id) + 1];
      return next === undefined
        ? undefined
        : wires.find((w) => w.from === id && w.to === next)?.out;
    },
    context = last("context"),
    linked = last("linked"),
    gate = last("gate");
  if (gathered && context !== undefined)
    says.set(context, [`${gathered.threadCount} שיחות, ${gathered.modelCount} מודלים`, ""]);
  for (const asked of questions) says.set(asked.id, briefly(asked));
  for (const { id, state, latencyMs, decisions } of deciders) {
    const cuts = decisions.flatMap(splits).length,
      to = decisions
        .flatMap((t) => t.choices ?? [])
        .filter((c) => about(c, "Destination"))
        .map((c) => said(c)),
      did = [
        to.length > 1 ? `${to.length} משימות` : to[0],
        to.length ? "" : cuts ? `חילק ל־${cuts + 1} משימות` : "אין בין מה לבחור",
        latencyMs === undefined ? "" : seconds(latencyMs),
      ];
    if (state === "running") says.set(id, ["עובד", ""]);
    else if (state === "failed")
      says.set(id, [FAILURES[result?.reason ?? ""] ?? "לא החליט", "failed"]);
    else if (state === "notReached") says.set(id, ["לא הגיע לכאן", "off"]);
    else if (state === "done") says.set(id, [did.filter(Boolean).join(" · "), ""]);
  }
  for (const id of path) {
    const out = after(id);
    if (typeOf(id) === "check" && out) says.set(id, [out === "yes" ? "כן" : "לא", ""]);
    if (typeOf(id) === "gate" && out === "unsure") says.set(id, ["לא מספיק בטוח", "slow"]);
  }
  if (result) {
    const { confidence } = result,
      waits = landings.filter((l) => l.waits).length,
      stop = way?.at(-1);
    if (linked !== undefined && waits)
      says.set(linked, [waits === 1 ? "משימה אחת מחכה" : `${waits} משימות מחכות`, ""]);
    if (gate !== undefined && confidence !== undefined && !says.has(gate))
      says.set(gate, [
        `${percent(confidence)}, ${asks ? "לא מספיק כדי לשלוח לבד" : "מספיק"}`,
        asks ? "slow" : "",
      ]);
    if (stop !== undefined && !(ENDS as readonly string[]).includes(stop) && !says.has(stop))
      says.set(stop, ["הדרך נקטעה כאן", "slow"]);
    for (const [kind, id] of DESTINATIONS) {
      const here = landings.filter((l) => l.to === kind),
        [one] = here;
      if (!one || !sent) continue;
      path.add(id);
      says.set(id, [
        here.length > 1
          ? `${here.length} משימות`
          : [one.name, one.model].filter(Boolean).join(" · ") || "משימה אחת",
        "",
      ]);
    }
  }
  const pairs = way && new Set(way.map((id, i) => `${id} ${way[i + 1] ?? ""}`));
  return {
    title,
    path,
    took: ({ from, to, in: into }) =>
      !pairs || into === "know" || into !== "in" || pairs.has(`${from} ${to}`),
    says,
    above: (id) => {
      const asked = questions.find((q) => q.id === id),
        decider = deciders.find((d) => d.id === id);
      if (asked)
        return h(
          "div",
          { class: "story" },
          h(
            "p",
            {},
            h("strong", { dir: "auto" }, briefly(asked)[0]),
            h("small", {}, `${whatItDid(asked)} · ${seconds(asked.latencyMs)}`),
          ),
        );
      return decider?.decisions.length ? h("div", { class: "story" }, explain(decider)) : undefined;
    },
  };
}

/** Shows messages on the canvas while they are decided, wherever they are written. */
function follow(desk: PipeDesk) {
  let shown: Live | undefined;
  const stop = desk.server.watchEach(
      "magic.runs",
      null,
      (all) => {
        // A message can be written to any computer, and the newest one is what counts.
        const [run] = all
          .map((a) => a.data)
          .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
        // Two can overlap, such as a message that is sent while another one is still written.
        if (!run || (shown && run.startedAt < shown.startedAt)) return;
        shown = run;
        const seen = seenLive(desk, run);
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

// Both entry points share one sample. It never enters board history, drafts or agent reads.
const trials = new WeakMap<PipeDesk, ReturnType<typeof makeTrial>>();
function trial(desk: PipeDesk) {
  let view = trials.get(desk);
  if (!view) {
    view = makeTrial(desk);
    trials.set(desk, view);
  }
  view.update();
  return view;
}
export const TRY: Tab = {
  id: "try",
  title: "ניסיון",
  open: trial,
};
export const trialCard = (desk: PipeDesk) => trial(desk).card;

function makeTrial(desk: PipeDesk) {
  const { server, see } = desk;
  let pending: AbortController | undefined, checking: AbortController | undefined;
  let threadId = "",
    chosenProject = "",
    recent = "",
    scope = "";
  const project = () => {
    if (chosenProject) return chosenProject;
    const options = see.projectsOfAll(recent);
    return (options.find(([id]) => id === recent) ?? options[0])?.[0] ?? "";
  };
  const backtestProject = () =>
    threadId ? (see.threads.get(threadId)?.projectId ?? "") : project();
  const reset = (label: string, action: () => void) =>
    button("ברירת מחדל", "undo", action, {
      class: "b quiet small",
      "aria-label": "איפוס " + label + " לברירת מחדל",
    });
  function form(prefix: string) {
    const text = h("textarea", {
      id: prefix + "-text",
      rows: 3,
      dir: "auto",
      placeholder: "כותבים הודעה כמו באפליקציה",
      oninput: () => {
        pending?.abort();
        for (const other of forms) if (other.text !== text) other.text.value = text.value;
      },
    });
    const place = h("div"),
      draft = h("div"),
      out = h("div", { class: "story", role: "status" }),
      go = button("לנסות", "play", () => void run(text), { class: "b main" }),
      backtestOut = h("div", { class: "story", role: "status" }),
      backtest = server.has("magic.backtest")
        ? button("בדיקה על 3 הודעות אחרונות", "turn", () => void runBacktest(), { class: "b" })
        : undefined;
    const drawThread = () => {
      if (threadIn(scope) !== undefined)
        return fill(place, h("p", { class: "dim small" }, "הניסיון הוא בשיחה הזאת."));
      const inside = projectIn(scope);
      fill(
        place,
        threadField(
          {
            id: prefix + "-thread",
            type: "thread",
            label: "שיחה",
            none: "טיוטה של שיחה חדשה",
            value: "",
            ...(inside === undefined ? { anywhere: true } : { project: "project" }),
          },
          {
            value: threadId,
            params: { project: inside ?? null },
            set: (v) => chooseThread(String(v ?? "")),
          },
          see,
          server,
          reset("השיחה", () => chooseThread("")),
        ),
      );
    };
    const drawProject = () => {
      const id = prefix + "-project",
        current = project();
      if (threadId) {
        const at = see.threads.get(threadId)?.projectId;
        return fill(
          draft,
          h(
            "p",
            { class: "dim small" },
            at ? "הפרויקט נקבע לפי השיחה · " + see.project(at) : "השיחה לא זמינה",
          ),
        );
      }
      if (projectIn(scope) !== undefined)
        return fill(
          draft,
          h("p", { class: "dim small" }, "שיחה חדשה בפרויקט " + see.project(current)),
        );
      const choices = see.projectsOfAll(current);
      fill(
        draft,
        h(
          "div",
          { class: "field" },
          h(
            "div",
            { class: "row" },
            h("label", { class: "grow", for: id }, "פרויקט"),
            reset("הפרויקט", () => chooseProject("")),
          ),
          select(
            id,
            choices.some(([key]) => key === current) ? choices : [["", "בחירת פרויקט"], ...choices],
            current,
            chooseProject,
          ),
        ),
      );
    };
    return {
      text,
      go,
      out,
      backtest,
      backtestOut,
      drawThread,
      drawProject,
      el: h(
        "div",
        {},
        h(
          "p",
          { class: "dim small about" },
          "המודלים בודקים את הקנבס גם לפני שמירה. ההודעה לא נשלחת לשיחה.",
        ),
        h(
          "div",
          { class: "field" },
          h(
            "div",
            { class: "row" },
            h("label", { class: "grow", for: text.id }, "הודעה לניסיון"),
            reset("ההודעה", () => {
              pending?.abort();
              for (const other of forms) other.text.value = "";
              text.focus();
            }),
          ),
          text,
        ),
        place,
        draft,
        h("div", { class: "actions" }, go, backtest),
        backtest &&
          h(
            "p",
            { class: "dim small" },
            "הבדיקה על הודעות אחרונות היא לפי הכללים ששמורים עכשיו. שינויים שעוד לא נשמרו לא נכללים בה.",
          ),
        out,
        backtestOut,
      ),
    };
  }
  const tab = form("try"),
    card = form("sample"),
    forms = [tab, card];
  const show = (...content: (HTMLElement | HTMLElement[])[]) => {
    fill(tab.out, ...content);
    card.out.replaceChildren(...Array.from(tab.out.childNodes, (node) => node.cloneNode(true)));
  };
  const showBacktest = (...content: (HTMLElement | HTMLElement[])[]) => {
    fill(tab.backtestOut, ...content);
    card.backtestOut.replaceChildren(
      ...Array.from(tab.backtestOut.childNodes, (node) => node.cloneNode(true)),
    );
  };
  /** The canvas can move to another project or chat, and the trial goes along. */
  const settle = () => {
    if (desk.doc === scope) return;
    scope = desk.doc;
    pending?.abort();
    checking?.abort();
    threadId = threadIn(scope) ?? "";
    chosenProject = projectIn(scope) ?? "";
    show();
    showBacktest();
    for (const view of forms) view.drawThread();
    if (threadId && !see.threads.has(threadId))
      void see.findChat(threadId).then(update, () => undefined);
  };
  function chooseThread(value: string) {
    pending?.abort();
    checking?.abort();
    threadId = value;
    showBacktest();
    for (const view of forms) view.drawThread();
    update();
  }
  function chooseProject(value: string) {
    pending?.abort();
    checking?.abort();
    chosenProject = value;
    showBacktest();
    update();
  }
  function update() {
    settle();
    const canBacktest = backtestProject() !== "" && !checking;
    for (const view of forms) {
      view.drawProject();
      if (view.backtest) view.backtest.disabled = !canBacktest;
    }
  }
  const runBacktest = async () => {
    const projectId = backtestProject();
    if (!projectId || checking) return;
    const env = isAll(desk.doc) ? see.computerOf(projectId) : server.env;
    if (!env) return toast("צריך לבחור פרויקט זמין לבדיקה");
    const controller = new AbortController(),
      { signal } = controller;
    checking = controller;
    update();
    showBacktest(
      h("p", { class: "dim" }, "בודק עד 3 הודעות אחרונות בפרויקט. זה יכול לקחת כמה דקות."),
    );
    try {
      const got = await server.ask(
        "magic.backtest",
        { projectId, limit: 3 },
        { seconds: 300, env, signal },
      );
      if (signal.aborted) return;
      const { samples, matched, replayed, answered } = got;
      showBacktest(
        h(
          "p",
          {},
          h(
            "strong",
            {},
            replayed
              ? `${matched} מתוך ${replayed} הגיעו לפרויקט הנכון${answered < replayed ? `. על ${replayed - answered} לא הייתה תשובה` : ""}`
              : "אין בפרויקט הזה הודעות שאפשר לבדוק",
          ),
        ),
        samples.map((sample) =>
          h(
            "p",
            {},
            h("strong", { dir: "auto" }, `${sample.match ? "✓" : "✗"} ${sample.title}`),
            h("small", { dir: "auto" }, outcomeOf(sample, see)),
          ),
        ),
      );
    } catch (e) {
      if (!signal.aborted)
        showBacktest(
          h("p", { class: "said bad" }, e instanceof Error ? e.message : "הבדיקה לא הצליחה"),
        );
    } finally {
      if (checking === controller) checking = undefined;
      update();
    }
  };
  const run = async (text: HTMLTextAreaElement) => {
    const message = text.value.trim(),
      projectId = project(),
      [problem] = desk.reading.problems;
    if (!message) return text.focus();
    if (problem) return toast(`קודם צריך לתקן: ${problem.text}`);
    const { magicComposer: settings } = nestPaths(
        Object.fromEntries(
          desk.changes.filter((c) => c.path.startsWith(PREFIX)).map((c) => [c.path, c.next]),
        ),
      ) as { magicComposer?: StudioOps["magic.try"]["input"]["settings"] },
      targetKind = threadId ? "existing" : "new";
    let mine: Live | undefined, old: string | undefined;
    // It is tried on the computer that has the chat or the project.
    const at = threadId ? see.threads.get(threadId)?.projectId : projectId,
      env = !isAll(desk.doc)
        ? server.env
        : at
          ? see.computerOf(at)
          : threadId
            ? undefined
            : server.env;
    if (!env) return toast("צריך לבחור שיחה או פרויקט זמינים לניסיון");
    if (pending) return;
    const controller = new AbortController();
    pending = controller;
    const { signal } = controller;
    const cancel = () => {
      if (pending === controller) controller.abort();
    };
    const progress = (seen: Seen) => {
      if (!signal.aborted)
        desk.look({ ...paint(desk, seen, "בודק את ההודעה", true), stop: cancel });
    };
    for (const form of forms) form.go.disabled = true;
    show(h("p", { class: "dim" }, "בודק. זה יכול לקחת עד דקה."));
    progress({ targetKind, deciders: [], landings: [] });
    void desk.shell.close();
    const stop = server.watch(
      "magic.runs",
      null,
      (live) => {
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
        if (!live.result) progress(seenLive(desk, live));
      },
      undefined,
      env,
    );
    try {
      const got = await server.ask(
        "magic.try",
        {
          text: message,
          ...(threadId ? { threadId } : projectId ? { projectId } : {}),
          ...(settings ? { settings } : {}),
        },
        { seconds: 300, env, signal },
      );
      if (signal.aborted) return;
      const { graph } = desk.board,
        seen: Seen = {
          targetKind,
          ...wayOf(got.path, cardsOn(desk)),
          deciders: mine?.result
            ? seenLive(desk, mine).deciders
            : decidersFrom(desk, {
                ...got,
                pipeline: graph.nodes.filter(isStage).map((n) => n.type as Stage),
              }),
          ...(got.questions ? { questions: got.questions } : {}),
          ...(mine?.gathered ? { gathered: mine.gathered } : {}),
          result: { ...got, latencyMs: Math.round(got.latencyMs) },
          landings: landingsOf(got.tasks ?? [], see),
        },
        title =
          "ניסיון · " + verdict(seen, { breaks: !graph.wires.some((w) => w.out === "failed") });
      pending = undefined;
      desk.look(paint(desk, seen, title, true));
      show(
        h("p", {}, h("strong", {}, title)),
        got.text !== undefined
          ? h("p", { dir: "auto", style: "white-space: pre-wrap" }, got.text)
          : [],
        (got.tasks ?? []).map((t, i) => {
          const landing = seen.landings[i]!;
          return h(
            "p",
            {},
            h(
              "strong",
              {},
              [
                WHERE[landing.to](landing.name),
                landing.model,
                t.workspaceStrategy?.type,
                t.dependsOn?.length ? `תלוי ב־${t.dependsOn.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join(" · "),
            ),
            // The only task is the whole message, which already stands above.
            t.text === got.text || t.text === message
              ? undefined
              : h("small", { dir: "auto" }, t.text),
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
      if (signal.aborted) return;
      pending = undefined;
      desk.look(undefined);
      const old = settings && e instanceof Refusal && e.code === "outdated",
        said = e instanceof Error ? e.message : "זה לא הצליח";
      show(
        h(
          "p",
          { class: "said bad" },
          old
            ? "הגרסה של T3 Code שם לא יודעת לנסות שינויים שעוד לא נשמרו. אפשר לשמור ואז לנסות, או לעדכן אותה"
            : said,
        ),
      );
    } finally {
      stop();
      pending = undefined;
      if (signal.aborted) {
        if (desk.run?.stop === cancel) desk.look(undefined);
        show(h("p", { class: "dim" }, "הניסיון בוטל"));
      }
      for (const form of forms) form.go.disabled = false;
    }
  };

  chooseThread("");
  void see.chats({ limit: 1 }).then(
    ([last]) => {
      recent = last?.projectId ?? "";
      update();
    },
    () => undefined,
  );
  return { el: tab.el, card: card.el, update };
}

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
            ...wayOf(e.path, cardsOn(desk)),
            deciders: decidersFrom(desk, e),
            ...(e.questions ? { questions: e.questions } : {}),
            result: e,
            landings: landingsOf(e.tasks, see),
          },
          changed = seen.way?.some((id) => !desk.board.node(id));
        desk.look(
          paint(
            desk,
            seen,
            `${WHEN.format(new Date(e.recordedAt))}: ${verdict(seen)}${changed ? ". הדרך השתנתה מאז" : ""}`,
          ),
        );
        void desk.shell.close();
      },
      shadowTag = (e: Entry) =>
        e.shadow === undefined
          ? ""
          : e.shadow.agreement === "agree"
            ? "צל · התאים"
            : e.shadow.agreement === "diverge"
              ? "צל · היה מנתב אחרת"
              : "צל · ללא החלטה",
      actualPlace = (e: Entry) => {
        if (e.shadow === undefined) return "";
        const project = see.project(e.shadow.actualProjectId);
        return e.targetKind === "existing" ? `נשלח לשיחה ב־${project}` : `שיחה חדשה ב־${project}`;
      },
      summaryOf = (entries: readonly Entry[]) => {
        const shadow = entries.filter((e) => e.shadow !== undefined);
        if (shadow.length === 0) return undefined;
        const agreed = shadow.filter((e) => e.shadow!.agreement === "agree").length,
          diverged = shadow.filter((e) => e.shadow!.agreement === "diverge").length,
          errors = shadow.filter((e) => e.shadow!.agreement === "error").length,
          answered = agreed + diverged,
          latencies = shadow.map((e) => e.latencyMs).toSorted((a, b) => a - b),
          mid = Math.floor(latencies.length / 2),
          median =
            latencies.length % 2 === 1
              ? latencies[mid]!
              : (latencies[mid - 1]! + latencies[mid]!) / 2;
        return h(
          "div",
          { class: "story" },
          h(
            "p",
            {},
            h(
              "strong",
              {},
              answered
                ? `מצב צל · התאמה ${percent(agreed / answered)} (${agreed}/${answered})`
                : `מצב צל · ${shadow.length} בדיקות`,
            ),
            h(
              "small",
              {},
              [
                diverged ? `${diverged} היו מנותבים אחרת` : "",
                errors ? `${errors} ללא החלטה` : "",
                `חציון ${seconds(median)}`,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        );
      },
      row = (e: Entry) =>
        h(
          "button",
          { type: "button", class: "item", onclick: () => show(e) },
          h(
            "span",
            { class: "grow" },
            h(
              "strong",
              {},
              [shadowTag(e), verdict({ result: e, landings: landingsOf(e.tasks, see) })]
                .filter(Boolean)
                .join(" · "),
            ),
            h(
              "small",
              {},
              [
                WHEN.format(new Date(e.recordedAt)),
                actualPlace(e),
                e.source === "agent" ? "סוכן שלח" : "",
                seconds(e.latencyMs),
                see.nameOf(e.env),
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        ),
      load = () =>
        server.askEach("magic.history", { limit: 50 }).then(
          (all) => {
            const entries = all
              .flatMap(({ env, data }) => data.map((entry) => ({ ...entry, env })))
              .toSorted((a, b) => b.recordedAt.localeCompare(a.recordedAt))
              .slice(0, 50);
            const summary = summaryOf(entries);
            fill(
              list,
              entries.length
                ? [...(summary ? [summary] : []), ...entries.map(row)]
                : h("p", { class: "empty" }, "עוד לא נבדקה כאן אף הודעה"),
            );
          },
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
