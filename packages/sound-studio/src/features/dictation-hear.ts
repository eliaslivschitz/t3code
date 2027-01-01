import type { StudioOps } from "@t3tools/client-runtime/studio/protocol";
import { REHEARING_CARD as AGAIN } from "@t3tools/client-runtime/voice-input/rehearing";
import type { SPEECH_STEPS_TRY_SECONDS, SpeechStepCard } from "@t3tools/contracts/speechSteps";
import { Monitor, openMic, type Mic } from "../audio.ts";
import { freshId, wireKey, type Graph, type NodeDef, type Wire } from "../board.ts";
import { button, clock, fill, h, toast } from "../dom.ts";
import { concat, peak, rms } from "../dsp.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { Refusal } from "../server.ts";
import { pcm16, type Track } from "../store.ts";
import { pieces } from "../score.ts";
import { SR } from "../types.ts";
import type { Bar } from "../shell.ts";
import { base64, decodeVoice } from "../voice-code.ts";
import { trialArchive, trialPlayback } from "./dictation-archive.ts";
import { TrialFlow } from "./dictation-flow.ts";
import { perfLine, perfTable } from "./dictation-perf.ts";
import { DRAFT } from "./dictation-cards.ts";
import {
  canFix,
  checksFirst,
  correctionLimit,
  correctionOutput,
  fixedOn,
  swaps,
  type Tried,
} from "./dictation-fix.ts";
import {
  effectiveSteps,
  intoDraft,
  lacking,
  onTheWay,
  rehears,
  running,
} from "./dictation-steps.ts";
import { STEPS } from "./dictation-voices.ts";
import { onDevice, toSettings, unavailableRoute, wayOf } from "./dictation-way.ts";

// Only replay is bounded by the one-shot RPC. Live frames continue until Stop.
const REPLAY: typeof SPEECH_STEPS_TRY_SECONDS = 60,
  /** Fewer samples than this hold no word. */
  SHORTEST = SR / 2,
  SILENCE = 0.002,
  /** Seconds of work after which a card says that it still works. */
  SLOW = 3;

const levelOf = (power: number) =>
  power < SILENCE ? "שקט" : `\u2066${Math.round(20 * Math.log10(power))} dBFS\u2069`;

type Heard = StudioOps["voice.hear"]["output"];
interface Result {
  readonly trial: Graph;
  readonly microphone: Float32Array;
  readonly flow?: TrialFlow;
  readonly archive?: ReturnType<typeof trialArchive>;
  /** The cards that it went through, by name. */
  readonly way: string;
  readonly local: boolean;
  readonly live: boolean;
  /** Seconds until a live way first told anything, when that took long enough to notice. */
  readonly late?: number;
  readonly seconds: number;
  readonly heard: Heard;
  /** What the check and the correction made of the text, once they answered. */
  readonly correctionNotice?: string;
  readonly fixed?: Tried;
  readonly checked: boolean;
}

/** Why a recording cannot go through this canvas now, and what leads out of that. */
function whyDeaf({
  server,
  see,
  reading,
  title,
}: PipeDesk): readonly [text: string, choose?: string] | undefined {
  const old = ["הגרסה של האפליקציה לא יודעת להקליט מכאן. צריך לעדכן אותה."] as const;
  if (!server.has("voice.hear")) return old;
  const device = see.get("voice.device"),
    steps = running(see),
    choose = "לבחור מכשיר להכתבה";
  const unavailable = unavailableRoute(see);
  if (unavailable) return [unavailable, choose];
  switch (device?.route) {
    case "off":
      return ["ההכתבה כבויה במכשיר הזה, אז אין מי שישמע הקלטה.", choose];
    case "unset":
      return ["עוד לא נבחר מי שומע את ההכתבות שלך, אז אין לאן לשלוח הקלטה.", choose];
    case "device":
      if (!server.has("voice.hear.device")) return old;
      break;
    default:
      if (!device || steps === undefined) return ["בודק מי שומע את ההכתבה במכשיר הזה."];
      if (steps === null) return [`בשביל לנסות הקלטה צריך גרסה חדשה יותר של T3 Code ${see.at}.`];
  }
  const [problem] = reading.problems;
  if (!problem) return undefined;
  const { node, text } = problem;
  return [`הדרך עוד לא שלמה. ${node === undefined ? text : `${title(node)}: ${text}`}.`];
}

/** The cards on the way by name, each after the ones that it waits for. */
function wayName({ board: { graph }, title }: PipeDesk) {
  const way = onTheWay(graph),
    seen = new Set(["mic", "draft"]),
    names: string[] = [],
    visit = (id: string) => {
      for (const w of graph.wires)
        if (w.to === id && w.out !== DRAFT && way.has(w.from) && !seen.has(w.from)) {
          seen.add(w.from);
          visit(w.from);
          names.push(title(w.from));
        }
    };
  visit("draft");
  if (graph.nodes.some((n) => n.type === AGAIN) && rehears(graph)) names.push(title(AGAIN));
  return names.join(" · ");
}

const plainly = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
/** What stood in the draft until a computer heard the words again, if it heard them otherwise. */
function writtenFirst({ trial, heard: { cards, text } }: Result) {
  if (!cards.some((card) => card.id === AGAIN && card.failed === undefined)) return undefined;
  const last = intoDraft(trial)?.from,
    first = cards.find((card) => card.id === last)?.text;
  return first !== undefined && plainly(first) !== plainly(text) ? first : undefined;
}

/** The text as it is, with a mark on the words that the recognizer scored under the mark of its card. */
function marked({ text, sure, perf }: Heard) {
  const doubt = perf?.words?.doubt ?? 0,
    all = pieces(text, sure, doubt),
    scored = all.filter((piece) => piece.sure !== null).length,
    count = all.filter((piece) => piece.doubtful).length;
  return {
    count,
    text: all.map((piece) =>
      piece.doubtful
        ? h("mark", { title: `ציון גולמי ${piece.sure!.toFixed(2)}` }, piece.text)
        : piece.text,
    ),
    line: !doubt
      ? undefined
      : scored
        ? `${count} מתוך ${scored} מילים עם ציון מסומנות, מתחת ל־${(doubt / 100).toFixed(2)}`
        : "אין ציונים מהמנוע, אז אין מילים מסומנות",
  };
}
const NO_TEXT = "לא יצא טקסט",
  short = (text: string) => (text.length > 90 ? `${text.slice(0, 88).trimEnd()}…` : text);
function trialSummary({ heard, local, seconds, live, late }: Result) {
  const runs = heard.cards.flatMap((c) => (c.localRun ? [c.localRun] : []));
  const failures = heard.cards.filter((c) => c.failed !== undefined).length;
  const devices = [...new Set(runs.map((r) => r.device.toUpperCase()))];
  const models = [
    ...new Set(
      runs.flatMap((r) =>
        r.models.map((m) =>
          m.startsWith("asr-") ? "Zipformer" : m.startsWith("whisper-") ? "Whisper Turbo" : m,
        ),
      ),
    ),
  ];
  return [
    local ? "במכשיר" : "מחוץ למכשיר",
    local && (devices.length ? devices.join(" + ") : "אין דיווח על הרצת מודל"),
    local && models.join(", "),
    failures ? `שלבים שנכשלו · ${failures}` : "",
    late === undefined ? "" : `התמלול התחיל אחרי ${late} שנ׳`,
    `הקלטה ${seconds.toFixed(1)} שנ׳ · ${live ? "המתנה לאחר העצירה" : "עיבוד"} ${(heard.ms / 1000).toFixed(2)} שנ׳`,
  ]
    .filter(Boolean)
    .join(" · ");
}
/** What a card did with the recording, in a few words. */
function did({ text, share, labels }: SpeechStepCard, { type, outputs }: NodeDef) {
  const gives = (kind: string) => outputs.some((p) => p.kind === kind);
  if (text !== undefined || gives("text")) return text || NO_TEXT;
  if (share !== undefined && gives("audio"))
    return share
      ? `ניקה ${Math.round(share * 100)}% מהזמן: ${labels?.join(", ")}`
      : "לא ניקה: לא נמצא רעש קבוע ליד הדיבור";
  if (share !== undefined) {
    const said = `כן ב־${Math.round(share * 100)}% מהזמן`;
    // A saved voice that sounds unlike this microphone almost never matches, and nothing else says so.
    return type === "voiceprint" && share < 0.1
      ? `${said}. אם זה היה הקול שלך, כדאי להקליט אותו שוב במכשיר הזה`
      : said;
  }
  if (gives("speakers"))
    return labels?.length
      ? labels.length === 1
        ? "דובר אחד"
        : `${labels.length} דוברים`
      : "לא נמצא מי דיבר";
  if (labels?.length) return labels.join(", ");
  return gives("audio") ? "הקול עבר כאן" : "לא נשמע כלום כזה";
}
const REASONS: readonly (readonly [said: RegExp, why: string])[] = [
  [/ is downloading$/, "המודל שלו יורד עכשיו. אפשר לנסות שוב עוד מעט"],
  [/ did not download$/, "המודל שלו לא ירד, אז ההקלטה דילגה עליו"],
  [/^missing input/, "חסר לו חיבור, אז ההקלטה דילגה עליו"],
  [/ in time$/, "המודל לא ענה בזמן, אז הטקסט עבר כמו שהוא"],
  [/^nothing is asked|does not say what to do/, "לא כתוב מה לעשות, אז הטקסט עבר כמו שהוא"],
  [/ is not connected/, "המחשב עם המודל לא מחובר, אז הטקסט עבר כמו שהוא"],
];
const why = (message: string) =>
  REASONS.find(([said]) => said.test(message))?.[1] ??
  (/[א-ת]/.test(message) ? message : "לא הצליח לעבוד, אז ההקלטה דילגה עליו");

/** The recording on the canvas: every card says what it did with it. */
function runOf({ board, see, store }: PipeDesk, seconds: number, result: Result): Run {
  const { heard, fixed, checked } = result,
    first = writtenFirst(result),
    written = fixed?.text ?? heard.text,
    after = fixed && fixedOn(fixed, checked),
    path = new Set(["mic", "draft", ...(after?.path ?? [])]),
    says = new Map<string, readonly [string, "" | "failed" | "slow" | "off"]>([
      ["mic", [`הקלטה של ${clock(seconds)}`, ""]],
      ...(after?.says ?? []),
      ["draft", [short(written) || NO_TEXT, ""]],
    ]),
    // What T3 Code cannot do yet already says so by itself.
    cards = heard.cards.filter(({ id }) => {
      const node = board.node(id);
      return node && lacking(node.type, see) === undefined;
    });
  if (result.correctionNotice) {
    says.set("correct", [result.correctionNotice, "slow"]);
    says.set("check", ["הניסיון ארוך מדי לבדיקה", "off"]);
  }
  for (const card of cards) {
    if (card.id === "draft" && card.failed === undefined) continue;
    if (card.failed === undefined) path.add(card.id);
    says.set(
      card.id,
      card.failed === undefined
        ? [
            board.node(card.id)?.type === "other-voices"
              ? "להשמעת פיצולים וחפיפות · לפתיחה"
              : card.id === AGAIN && writtenFirst(result) === undefined
                ? "לא היה מה להחליף"
                : (result.flow?.summary(card.id) ?? short(did(card, board.def(card.id)))),
            "",
          ]
        : [why(card.failed), "failed"],
    );
  }
  return {
    ...(result.archive && { stop: result.archive.stop }),
    tone: (part) => result.flow?.tone(part),
    returned: after?.returned === true,
    title: `ניסיון: הקלטה של ${clock(seconds)}`,
    path,
    says,
    above: (id) => {
      const card = cards.find((c) => c.id === id),
        text = id === "draft" ? written : card?.text;
      const trace = result.flow?.inspect(id);
      const previews = card?.previews ?? [];
      const history =
        id === "mic"
          ? h(
              "div",
              {},
              h(
                "small",
                {},
                seconds > REPLAY ? "פלט המיקרופון · הדקה האחרונה" : "פלט המיקרופון · זמני",
              ),
              trialPlayback(store, result.microphone, true),
              trace,
            )
          : previews.length
            ? h(
                "div",
                {},
                previews.map(({ port, sound }) =>
                  h(
                    "div",
                    {},
                    h("small", {}, "פלט שמע לפני השלב הבא · " + port + " · עד 4 שנ׳ אחרונות"),
                    trialPlayback(store, decodeVoice(sound)),
                  ),
                ),
                trace,
              )
            : trace;
      if (result.correctionNotice && (id === "correct" || id === "check"))
        return h("p", { class: "said warn" }, result.correctionNotice);
      if (fixed && (id === "correct" || id === "check"))
        return correctionOutput(id, fixed, checked);
      if (result.archive?.id === id)
        return h(
          "div",
          { class: "story" },
          result.archive.mount,
          text && h("p", { dir: "auto" }, text),
          history,
          card?.failed && why(card.failed),
        );
      if (!text && card?.failed === undefined && !card?.localRun) return history;
      return h(
        "div",
        { class: "story" },
        history,
        id === "draft" &&
          first &&
          h("p", {}, h("small", {}, "לפני האזנה חוזרת"), h("bdi", {}, first)),
        id === "draft" && fixed?.edits.length
          ? h("p", {}, h("small", {}, "לפני תיקון"), h("bdi", {}, heard.text))
          : undefined,
        text
          ? h(
              "p",
              {},
              h(
                "small",
                {},
                id === "draft"
                  ? fixed?.edits.length
                    ? "טיוטת הניסיון אחרי תיקון"
                    : "טיוטת הניסיון"
                  : "פלט הצומת בניסיון",
              ),
              h(
                "span",
                { dir: "auto" },
                id === "draft" && written === heard.text ? marked(heard).text : text,
              ),
            )
          : undefined,
        card?.localRun &&
          h(
            "small",
            { dir: "ltr" },
            card.localRun.device.toUpperCase() + " · " + card.localRun.models.join(", "),
          ),
        card?.failed === undefined
          ? undefined
          : h("p", { class: "dim small detail", dir: "ltr" }, card.failed),
      );
    },
  };
}

/** A recording goes through the way that is drawn now, and can go through another one again. */
export function recording(desk: PipeDesk) {
  const stepsNow = () => effectiveSteps(desk.reading.values, desk.see);
  const snapshot = () => ({
    steps: structuredClone(stepsNow()),
    trial: structuredClone(desk.board.graph),
    way: wayName(desk),
    checked: checksFirst(desk),
    ...wayOf(desk.reading.values, desk.see),
  });
  const canStream = () => {
    const device = desk.see.get("voice.device");
    return (
      desk.server.has("voice.live") &&
      desk.server.has("voice.frame") &&
      (device?.route === "device" || device?.route === "computer")
    );
  };
  const recent = new Map<string, number>();
  /** The cards that still hold what they were given, and since when. */
  const working = new Map<string, number>();
  /** When the live way was opened, and when sound first went all of it. */
  let opened = 0,
    answered = 0;
  const partial = h("p", { class: "story", dir: "auto", hidden: true });
  const numbers = h("div");
  let speed = "";
  const clearLive = () => {
    recent.clear();
    working.clear();
    opened = answered = 0;
    partial.hidden = true;
    partial.textContent = "";
    numbers.replaceChildren();
    speed = "";
  };
  const openLive = (plan: ReturnType<typeof snapshot>) => {
    const flow = new TrialFlow(plan.trial);
    const key = freshId(),
      device = plan.device!,
      direct = plan.trial.wires.find((w) => w.from === "engine" && w.to === "draft"),
      local = device.route === "device";
    const controller = new AbortController();
    const { signal } = controller;
    clearLive();
    opened = performance.now();
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      capture.cancel();
      if (flow.failed.length && JSON.stringify(stepsNow()) === JSON.stringify(plan.steps)) {
        flow.finish([]);
        desk.look({
          title: "הניסיון נעצר · " + flow.failed.map((id) => desk.title(id)).join(" · "),
          path: new Set<string>(),
          says: new Map(flow.failed.map((id) => [id, ["השלב נכשל", "failed"] as const])),
          tone: (part) => flow.tone(part),
          above: (id) => flow.inspect(id),
        });
      }
      bad(error instanceof Error ? error.message : "הניסיון נקטע");
    };
    const close = desk.server.watch(
      "voice.live",
      {
        key,
        device: local,
        steps: plan.steps,
      },
      ({ text, activity, working: still, perf }) => {
        if (signal.aborted) return;
        const now = performance.now();
        if (perf) {
          numbers.replaceChildren(perfTable(perf));
          speed = perfLine(perf);
        }
        if (text || !still?.length) answered ||= now;
        flow.receive(activity);
        for (const wire of activity) {
          recent.set(wire.from, now);
          recent.set(wire.to, now);
          recent.set(wireKey(wire), now);
        }
        if (still) {
          for (const id of working.keys()) if (!still.includes(id)) working.delete(id);
          for (const id of still) if (!working.has(id)) working.set(id, now);
        }
        if (partial.textContent !== text) {
          recent.set("draft", now);
          // Built-in recognition can return provisional text straight to the draft.
          if (direct) {
            recent.set("engine", now);
            recent.set(wireKey(direct), now);
          }
          partial.textContent = text;
          partial.hidden = !text;
        }
      },
      fail,
      device.computer,
    );
    signal.addEventListener("abort", close, { once: true });
    let sent = Promise.resolve();
    return {
      plan,
      flow,
      controller,
      feed(x: Float32Array) {
        sent = sent
          .then(async () => {
            if (signal.aborted) return;
            if (destination !== route()) throw new Error("יעד ההכתבה השתנה. הניסיון נעצר.");
            await desk.server.ask(
              "voice.frame",
              { key, pcm: base64(pcm16(x)) },
              { env: device.computer },
            );
          })
          .catch(fail);
      },
      async finish() {
        await sent;
        signal.throwIfAborted();
        const heard = await desk.server.ask(
          "voice.frame",
          { key, pcm: null },
          { env: device.computer, signal, seconds: local ? 1800 : 300 },
        );
        if (!heard) throw new Error("לא התקבלה תוצאה מההכתבה");
        return heard;
      },
    };
  };
  let stream: ReturnType<typeof openLive> | undefined;
  const approved = new WeakSet<Graph>();
  function approve({ trial, heard, fixed, way }: Result) {
    if (approved.has(trial)) return h("small", {}, "נשמר ברשימת ההכתבה");
    if (
      !(fixed ?? heard).text.trim() ||
      !heard.cards.length ||
      heard.cards.some((card) => card.failed !== undefined)
    )
      return;
    const save = button(
      "התמלול תקין · לשמור לרשימת ההכתבה",
      "check",
      async () => {
        save.disabled = true;
        try {
          const result = await desk.saveTestedDictation(way || "הכתבה", trial);
          if (!result.durable) {
            toast("לא הצלחתי לשמור את המסלול במכשיר");
            save.disabled = false;
            return;
          }
          approved.add(trial);
          save.replaceWith(h("small", {}, "נשמר ברשימת ההכתבה"));
        } catch {
          save.disabled = false;
          toast("לא הצלחתי לשמור את המסלול במכשיר");
        }
      },
      { class: "b" },
    );
    return save;
  }
  let state: "idle" | "opening" | "on" | "sending" | "fixing" = "idle",
    /** Counts the recordings, so that a microphone that opens late cannot join another one. */
    turn = 0,
    mic: Mic | undefined,
    monitor: Monitor | undefined,
    failedOutput: string | undefined,
    listening: string | undefined,
    outputLevel = "",
    levelText = "",
    parts: Float32Array[] = [],
    recording: Track | undefined,
    audible = false,
    length = 0,
    /** Whether the recording that is made now was promised to stay on this device. */
    stays = false,
    destination = "",
    take:
      | {
          readonly samples: Float32Array;
          readonly elapsed: number;
          readonly seconds: number;
          readonly stays: boolean;
        }
      | undefined,
    asked: AbortController | undefined,
    results: readonly Result[] = [],
    drawn = "",
    waited = "";
  const saveNext = h("input", { type: "checkbox" }),
    saveOption = h("label", { class: "row" }, saveNext, "לשמור במכשיר את כל ההרצה הבאה"),
    bar = h("i"),
    time = h("span", { class: "num" }),
    level = h("div", { class: "row", hidden: true }, time, h("div", { class: "meter" }, bar)),
    note = h("p", { class: "dim small" }),
    acts = h("div", { class: "actions" }),
    out = h("div", { class: "story", role: "status" }),
    el = h("div", {}, note, saveOption, level, acts, partial, numbers, out);

  const route = () => {
    const device = desk.see.get("voice.device");
    return JSON.stringify([device?.route, device?.computer]);
  };
  const here = () => desk.see.get("voice.device")?.route === "device",
    /** Whether the sound of the way that is drawn now stays on this device. */
    isPrivate = () => here() && !rehears(desk.board.graph),
    /** The recording that can go through the way again, wherever that is now. */
    kept = () => (take?.stays && !isPrivate() ? undefined : take);
  const draw = () => {
    const no = whyDeaf(desk),
      busy = state !== "idle",
      { cleaned, unfixed } = wayOf(desk.reading.values, desk.see),
      { graph } = desk.board,
      way = onTheWay(graph),
      /** Whether a model gets the words. */
      asks =
        graph.nodes.some((n) => n.type === "rewrite" && way.has(n.id)) ||
        (unfixed === undefined && canFix(desk)),
      again = kept() !== undefined,
      key = JSON.stringify([state, again, no, canStream()]);
    note.textContent = (
      no && state !== "on"
        ? [no[0]]
        : [
            canStream()
              ? "ההרצה חיה עד לעצירה. הדקה האחרונה זמינה בזיכרון להשמעה ולניסיון חוזר. שמירה במכשיר רק בלחיצה על שמירה."
              : "המסלול הזה תומך בבדיקה של קובץ בלבד, עד דקה. השמע זמני עד לבחירת שמירה.",
            desk.changes.some((c) => c.path !== STEPS)
              ? `מה שהשתנה ${here() ? "" : "בתמלול הרגיל, "}בבדיקה או בתיקון נכנס לניסיון רק אחרי שמירה.`
              : "",
            !here()
              ? ""
              : !isPrivate()
                ? `הקול נשלח גם למחשב שלך עם Hex${asks ? ", והטקסט נשלח למודל" : ""}.`
                : asks
                  ? "הקול לא יוצא מהמכשיר הזה, רק הטקסט נשלח למודל."
                  : "הקול לא יוצא מהמכשיר הזה.",
            cleaned ? "הסידור של הטקסט לפני שהוא נכנס לטיוטה לא קורה בניסיון." : "",
          ]
    )
      .filter(Boolean)
      .join(" ");
    if (state === "sending") wait();
    if (key === drawn) return;
    drawn = key;
    saveOption.hidden = busy || !desk.store.lasting;
    level.hidden = state !== "on";
    fill(
      acts,
      state === "on"
        ? button("לסיים", "stop", () => void finish(), { class: "b main" })
        : state === "sending" && asked
          ? button("לבטל", "close", () => capture.cancel(), { class: "b" })
          : no
            ? no[1] && toSettings(desk, no[1])
            : [
                again && !busy && trialPlayback(desk.store, kept()!.samples, true),
                again &&
                  button(
                    kept()!.elapsed > REPLAY ? "להריץ שוב את הדקה האחרונה" : "שוב, באותה הקלטה",
                    "retry",
                    () => void send(),
                    {
                      class: "b main",
                      disabled: busy,
                    },
                  ),
                button(
                  again ? "הקלטה חדשה" : canStream() ? "ניסיון הכתבה חי" : "להקליט",
                  "record",
                  () => void start(),
                  {
                    class: again ? "b" : "b main",
                    disabled: busy,
                  },
                ),
              ],
    );
  };
  const tell = (more?: HTMLElement) => {
      waited = "";
      fill(
        out,
        more,
        results.map((result, i) => {
          const { way, heard, fixed } = result,
            { text, count, line } = marked(heard),
            first = writtenFirst(result),
            changed = fixed !== undefined && fixed.text !== heard.text;
          return [
            i === 1 ? h("h3", {}, "קודם, מאותה הקלטה") : undefined,
            h(
              "p",
              {},
              h(
                "strong",
                { dir: "auto" },
                changed ? fixed.text || NO_TEXT : heard.text ? text : NO_TEXT,
              ),
              !changed && line && h("small", {}, line),
              h("small", {}, way || "בלי כרטיסים"),
              h("small", {}, trialSummary(result)),
            ),
            first !== undefined &&
              h("p", {}, h("small", {}, "לפני התיקון ברקע"), h("span", { dir: "auto" }, first)),
            changed &&
              count > 0 &&
              h(
                "p",
                {},
                h("small", {}, "לפני התיקון"),
                h("span", { dir: "auto" }, text),
                h("small", {}, line),
              ),
            result.correctionNotice && h("p", { class: "said warn" }, result.correctionNotice),
            fixed && swaps(fixed),
            heard.perf && perfTable(heard.perf),
            i === 0 && state === "idle" ? approve(result) : undefined,
            i === 0 && desk.run && desk.shell.narrow.matches
              ? h(
                  "div",
                  { class: "actions" },
                  button("מה כל כרטיס עשה", "tidy", () => void desk.shell.close(), { class: "b" }),
                )
              : undefined,
          ];
        }),
      );
    },
    bad = (text: string) => {
      tell(h("p", { class: "said bad" }, text));
      if (!el.offsetParent) toast(text);
    },
    wait = () => {
      const { loading } = onDevice(desk.see) ?? {},
        text =
          typeof loading === "number"
            ? `המודלים יורדים למכשיר הזה, ${Math.round(loading * 100)}%. זה קורה פעם אחת לכל מודל.`
            : "ההקלטה עוברת בדרך. כרטיס כבד יכול לקחת דקה ויותר.";
      if (text === waited) return;
      tell(h("p", { class: "dim" }, text));
      waited = text;
    },
    to = (next: typeof state) => {
      state = next;
      desk.capture = next === "idle" ? undefined : capture;
      draw();
      if (desk.shell.desk === desk) desk.shell.tick();
    };

  const mute = () => {
    listening = undefined;
    monitor?.close();
    monitor = undefined;
  };
  const resting = () => (state === "opening" ? "ממתין למיקרופון" : "הניסיון בטיוטה");
  /** How long a card holds what it was given, once that is long enough to wonder about. */
  const held = (id: string) => {
    const since = working.get(id),
      seconds = since === undefined ? 0 : Math.floor((performance.now() - since) / 1000);
    return seconds < SLOW ? undefined : `עובד כבר ${seconds} שנ׳`;
  };
  /** Why a live way shows nothing yet. On a phone the status line is all there is to read. */
  const holdup = () => {
    if (!stream || !opened) return undefined;
    const [failed] = stream.flow.failed;
    if (failed && desk.board.node(failed)) return desk.title(failed) + " · השלב נכשל";
    const loading = onDevice(desk.see)?.loading;
    if (typeof loading === "number") return `המודלים יורדים למכשיר · ${Math.round(loading * 100)}%`;
    // The one that waits longest is the one that the others wait for.
    const [first] = [...working].toSorted((a, b) => a[1] - b[1]),
      slow = first && desk.board.node(first[0]) && held(first[0]);
    if (slow) return `${desk.title(first[0])} · ${slow}`;
    const waited = Math.floor((performance.now() - opened) / 1000);
    if (answered || waited < 2) return undefined;
    return waited < SLOW ? "מכין את התמלול" : `מכין את התמלול · ${waited} שנ׳`;
  };
  const capture = {
    get transcript() {
      const text = partial.textContent ?? "";
      return text.length > 90 ? `…${text.slice(-88)}` : text;
    },
    history: (id: string) => stream?.flow.inspect(id),
    tone(part: string | Wire) {
      if (part === "draft" && this.transcript) return "passed";
      const tone = stream?.flow.tone(part);
      if (tone) return tone;
      if (part === "mic" && length) return levelText === "שקט" ? "quiet" : "passed";
      if (typeof part === "string" && working.has(part)) return "waiting";
      return undefined;
    },
    active(part: string | Wire) {
      const tone = this.tone(part);
      if (tone) return tone === "passed";
      const at = recent.get(typeof part === "string" ? part : wireKey(part));
      if (at !== undefined && performance.now() - at < 600) return true;
      if (typeof part === "string" && working.has(part)) return true;
      if (state !== "on" || !length) return false;
      return typeof part === "string"
        ? part === "mic" || part === listening
        : part.from === "mic" && part.to === listening;
    },
    meter(id: string) {
      if (id === "draft" && this.transcript) return this.transcript;
      if (id === "mic") return state === "on" ? levelText : resting();
      if (id === listening) return outputLevel;
      const slow = held(id);
      return slow ? `${slow}. טעינה ראשונה של מודל יכולה לקחת דקה.` : stream?.flow.meter(id);
    },
    get bar(): Bar {
      const live = state === "on";
      return {
        go: live
          ? { label: stream ? "סיום הכתבה" : "עצירה וניסיון", icon: "stop", look: "stop" }
          : { label: state === "opening" ? "פותח מיקרופון" : "מעבד", icon: "mic", look: "off" },
        text:
          holdup() ??
          (live
            ? (stream?.flow.reason(!!this.transcript) ??
              (speed || (this.transcript ? "הטקסט הגיע לטיוטה" : levelText)))
            : resting()),
        time: clock(length / SR),
        second: "ביטול",
      };
    },
    finish: () => void finish(),
    cancel: () => {
      turn++;
      mute();
      stream?.controller.abort();
      stream = undefined;
      clearLive();
      asked?.abort();
      asked = undefined;
      const open = mic;
      mic = undefined;
      parts = [];
      const drop = recording;
      recording = undefined;
      if (drop)
        void drop
          .flush()
          .then(() => desk.store.remove(drop.id))
          .catch(() => toast("ניקוי ההרצה שבוטלה נכשל"));
      to("idle");
      tell();
      void open?.stop(false).catch(() => undefined);
    },
  };
  /** Begins a recording, and tells whether it could. */
  const start = () => {
    if (state !== "idle" || whyDeaf(desk) || !desk.server.active) return false;
    void record();
    return true;
  };
  const record = async () => {
    const mine = ++turn;
    parts = [];
    take = undefined;
    results = [];
    let buffered = 0;
    audible = false;
    recording = saveNext.checked && desk.store.lasting ? desk.store.track(freshId()) : undefined;
    saveNext.checked = false;
    length = 0;
    levelText = "ממתין לשמע";
    failedOutput = undefined;
    stays = isPrivate();
    destination = route();
    const plan = canStream() ? snapshot() : undefined;
    time.textContent = clock(0);
    desk.look(undefined);
    to("opening");
    tell();
    try {
      const open = await openMic(
        // The way that dictation itself listens.
        { echo: true, noise: false, gain: true },
        {
          hear(x) {
            if (mine !== turn) return;
            const chunk = plan ? x : x.subarray(0, Math.max(0, REPLAY * SR - length));
            if (chunk.length) {
              parts.push(chunk);
              recording?.append(chunk);
              audible ||= peak(chunk) >= SILENCE;
              stream?.feed(chunk);
              buffered += chunk.length;
              // Keep the full pre-roll until the stream opens, then a bounded tail.
              while (stream && buffered - parts[0]!.length >= REPLAY * SR)
                buffered -= parts.shift()!.length;
            }
            length += x.length;
            time.textContent = clock(length / SR);
            const power = rms(x);
            levelText = levelOf(power);
            bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(power) * 2).toFixed(2)})`;
            const output = desk.board.graph.wires.find(
              (w) => w.from === "mic" && desk.board.node(w.to)?.type === "listen",
            );
            if (!output) {
              failedOutput = undefined;
              mute();
            } else if (state === "on" && failedOutput !== output.to) {
              try {
                const volume = Number(desk.board.node(output.to)!.params.volume);
                monitor ??= new Monitor(volume);
                monitor.volume = volume;
                listening = output.to;
                outputLevel = !monitor.push({ x, t: length - x.length })
                  ? "ההשמעה מושהית"
                  : monitor.volume === 0
                    ? "מושתק"
                    : levelOf(power * monitor.volume);
              } catch {
                failedOutput = output.to;
                mute();
                toast("ההשמעה נכשלה. ההקלטה נמשכת.");
              }
            }
            if (!plan && length >= REPLAY * SR) void finish();
          },
          lost: (reason) => {
            if (mine !== turn) return;
            if (reason) toast(reason);
            capture.cancel();
          },
          silenced: (on) =>
            mine === turn &&
            on &&
            toast("אפליקציה אחרת תפסה את המיקרופון, ובינתיים נשמע כאן רק שקט."),
        },
      );
      // Nobody looks at it any more, such as after the phone asked for permission.
      if (mine !== turn) return void open.stop(false).catch(() => undefined);
      mic = open;
      if (plan) {
        if (destination !== route()) {
          capture.cancel();
          return bad("יעד ההכתבה השתנה. הניסיון נעצר.");
        }
        stream = openLive(plan);
        for (const chunk of parts) stream.feed(chunk);
      }
      to("on");
    } catch (e) {
      if (mine !== turn) return;
      capture.cancel();
      bad(e instanceof Error ? e.message : "זה לא הצליח");
    }
  };
  const finish = async () => {
    if (state !== "on") return;
    const open = mic,
      mine = turn;
    mic = undefined;
    mute();
    to("sending");
    // The last of the sound arrives while it closes.
    try {
      await open?.stop();
    } catch {
      if (mine === turn) {
        capture.cancel();
        bad("לא הצלחתי לסיים את ההקלטה.");
      }
      return;
    }
    if (mine !== turn) return;
    const full = recording;
    recording = undefined;
    if (full) {
      try {
        await full.flush();
        if (full.failed || mine !== turn) throw new Error("storage");
        const created = Date.now();
        await desk.store.save({
          id: full.id,
          source: "mic",
          created,
          samples: full.samples,
          name: "ניסיון הכתבה · " + new Date(created).toLocaleString("he-IL"),
          pipeline: "הכתבה",
        });
        toast("ההרצה המלאה נשמרה בהקלטות באולפן הקול");
      } catch {
        await desk.store.remove(full.id).catch(() => undefined);
        if (mine === turn) toast("שמירת ההרצה נכשלה");
      }
      if (mine !== turn) return;
    }
    turn += 1;
    const x = concat(parts).subarray(-REPLAY * SR);
    parts = [];
    to("idle");
    if (x.length < SHORTEST || !audible) {
      capture.cancel();
      return bad(x.length < SHORTEST ? "ההקלטה קצרה מדי." : "לא נשמע כלום. אולי המיקרופון מושתק.");
    }
    take = { samples: x, elapsed: length / SR, seconds: x.length / SR, stays };
    results = [];
    if (destination !== route()) {
      capture.cancel();
      return bad("יעד ההכתבה השתנה. הניסיון נעצר.");
    }
    await send();
  };
  const send = async () => {
    // What was heard live already went the way that was drawn when it began.
    const recorded = stream ? take : kept(),
      reason = stream ? undefined : whyDeaf(desk)?.[0];
    if (!recorded || state !== "idle" || reason) {
      if (state === "idle") {
        if (take && !recorded)
          bad("ההקלטה הזאת נשארת במכשיר, אז היא לא נשלחת למחשב. אפשר להקליט חדשה.");
        else if (reason) bad(reason);
        else tell();
      }
      return draw();
    }
    const live = stream,
      seconds = live ? recorded.elapsed : recorded.seconds,
      sound = live ? "" : base64(pcm16(recorded.samples)),
      { signal } = (asked = live?.controller ?? new AbortController()),
      { way, trial, checked, device, unfixed, steps } = live?.plan ?? snapshot(),
      show = (result: Result, first: boolean) => {
        results = [result, ...(first ? results : results.slice(1))].slice(0, 5);
        // Meanwhile the canvas may show another way than the one that this went.
        if (JSON.stringify(stepsNow()) === JSON.stringify(steps))
          desk.look(runOf(desk, seconds, result));
        tell();
      };
    desk.look(undefined);
    to("sending");
    let completed = false;
    try {
      const heard = await (live
        ? live.finish()
        : device!.route === "device"
          ? // The first time also downloads the models, and a phone is slower than a computer.
            desk.server.ask("voice.hear.device", { sound, steps }, { seconds: 1800, signal })
          : desk.server.ask(
              "voice.hear",
              { sound, steps },
              { env: device!.computer, seconds: 300, signal },
            ));
      if (signal.aborted) return;
      const late = answered ? Math.floor((answered - opened) / 1000) : 0;
      clearLive();
      to("fixing");
      live?.flow.finish(heard.cards.filter((c) => c.failed !== undefined).map((c) => c.id));
      const result = {
        microphone: recorded.samples,
        archive: trialArchive(desk.store, steps, recorded.samples, desk.shell.workerSource),
        ...(live && { flow: live.flow }),
        trial,
        way,
        heard,
        checked,
        seconds,
        live: !!live,
        ...(late >= SLOW && { late }),
        local: device?.route === "device",
      };
      const correct = !!heard.text && unfixed === undefined && canFix(desk);
      const correctionNotice = correct ? correctionLimit(heard.text) : undefined;
      show(correctionNotice ? { ...result, correctionNotice } : result, true);
      if (correct && !correctionNotice) {
        const fixed = await desk.server.ask("voice.try", { text: heard.text }, { signal });
        if (signal.aborted) return;
        show({ ...result, fixed }, false);
      }
      completed = true;
    } catch (e) {
      if (signal.aborted) return;
      // Folding the phone also starts the app's side over.
      else if (e instanceof Refusal && e.code === "unknown")
        bad("הניסיון נקטע. אפשר להעביר שוב את אותה הקלטה.");
      else bad(e instanceof Error ? e.message : "זה לא הצליח");
    } finally {
      if (asked?.signal === signal) {
        const cancelled = signal.aborted;
        live?.controller.abort();
        stream = undefined;
        clearLive();
        asked = undefined;
        to("idle");
        if (completed || cancelled) tell();
      }
    }
  };
  return {
    el,
    update: draw,
    start,
  };
}
