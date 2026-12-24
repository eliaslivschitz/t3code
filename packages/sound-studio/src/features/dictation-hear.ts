import type { StudioOps } from "@t3tools/client-runtime/studio/protocol";
import type { SPEECH_STEPS_TRY_SECONDS, SpeechStepCard, SpeechSteps } from "@t3tools/contracts";
import { openMic, type Mic } from "../audio.ts";
import type { NodeDef } from "../board.ts";
import { button, clock, fill, h, toast } from "../dom.ts";
import { concat, peak, rms } from "../dsp.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { Refusal } from "../server.ts";
import { pcm16 } from "../store.ts";
import { SR } from "../types.ts";
import { base64 } from "../voice-code.ts";
import { DRAFT } from "./dictation-cards.ts";
import { canFix, checksFirst, fixedOn, swaps, type Tried } from "./dictation-fix.ts";
import { lacking, onTheWay, running } from "./dictation-steps.ts";
import { STEPS } from "./dictation-voices.ts";
import { onDevice, toSettings, wayOf } from "./dictation-way.ts";

const LONGEST: typeof SPEECH_STEPS_TRY_SECONDS = 60,
  /** Fewer samples than this hold no word. */
  SHORTEST = SR / 2,
  SILENCE = 0.002;

type Heard = StudioOps["voice.hear"]["output"];
interface Result {
  /** The cards that it went through, by name. */
  readonly way: string;
  readonly heard: Heard;
  /** What the check and the correction made of the text, once they answered. */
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
    choose = "לבחור מי שומע";
  switch (device?.route) {
    case "off":
      return ["ההכתבה כבויה במכשיר הזה, אז אין מי שישמע הקלטה.", choose];
    case "unset":
      return ["עוד לא נבחר מי שומע את ההכתבות שלך, אז אין לאן לשלוח הקלטה.", choose];
    case "device":
      if (!onDevice(see))
        return ["הקול של ההכתבה נשאר במכשיר הזה, והדרך שכאן קורית רק כשמחשב שומע.", choose];
      if (!server.has("voice.hear.device")) return old;
      if (!wayOf(reading.values, see).own)
        return [
          "כשיש כאן רק התמלול הרגיל, המכשיר מתמלל בעצמו ואי אפשר להעביר לו הקלטה. מוסיפים כרטיס, למשל תמלול עברית חי, ואז אפשר לנסות מכאן.",
        ];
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
export const canHear = (desk: PipeDesk) => whyDeaf(desk) === undefined;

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
  return names.join(" · ");
}

const NO_TEXT = "לא יצא טקסט",
  short = (text: string) => (text.length > 90 ? `${text.slice(0, 88).trimEnd()}…` : text);
/** What a card did with the recording, in a few words. */
function did({ text, share, labels }: SpeechStepCard, { outputs }: NodeDef) {
  const gives = (kind: string) => outputs.some((p) => p.kind === kind);
  if (text !== undefined || gives("text")) return text || NO_TEXT;
  if (share !== undefined) return `כן ב־${Math.round(share * 100)}% מהזמן`;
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
function runOf({ board, see }: PipeDesk, seconds: number, result: Result): Run {
  const { heard, fixed, checked } = result,
    after = fixed && fixedOn(fixed, checked),
    path = new Set(["mic", "draft", ...(after?.path ?? [])]),
    says = new Map<string, readonly [string, "" | "failed" | "slow" | "off"]>([
      ["mic", [`הקלטה של ${clock(seconds)}`, ""]],
      ["draft", [short(heard.text) || NO_TEXT, ""]],
      ...(after?.says ?? []),
    ]),
    // What T3 Code cannot do yet already says so by itself.
    cards = heard.cards.filter(({ id }) => {
      const node = board.node(id);
      return node && lacking(node.type, see) === undefined;
    });
  for (const card of cards) {
    if (card.failed === undefined) path.add(card.id);
    says.set(
      card.id,
      card.failed === undefined
        ? [short(did(card, board.def(card.id))), ""]
        : [why(card.failed), "failed"],
    );
  }
  return {
    title: `ניסיון: הקלטה של ${clock(seconds)}`,
    path,
    says,
    above: (id) => {
      const card = cards.find((c) => c.id === id),
        text = id === "draft" ? heard.text : card?.text;
      if (!text && card?.failed === undefined) return undefined;
      return h(
        "div",
        { class: "story" },
        text
          ? h("p", {}, h("small", {}, "מה שיצא מכאן בניסיון"), h("span", { dir: "auto" }, text))
          : undefined,
        card?.failed === undefined
          ? undefined
          : h("p", { class: "dim small detail", dir: "ltr" }, card.failed),
      );
    },
  };
}

/** A recording goes through the way that is drawn now, and can go through another one again. */
export function recording(desk: PipeDesk) {
  let state: "idle" | "opening" | "on" | "sending" | "fixing" = "idle",
    /** Counts the recordings, so that a microphone that opens late cannot join another one. */
    turn = 0,
    mic: Mic | undefined,
    parts: Float32Array[] = [],
    length = 0,
    /** Whether the recording that is made now was promised to stay on this device. */
    stays = false,
    take: { readonly sound: string; readonly seconds: number; readonly stays: boolean } | undefined,
    asked: AbortController | undefined,
    results: readonly Result[] = [],
    drawn = "",
    waited = "";
  const bar = h("i"),
    time = h("span", { class: "num" }),
    level = h("div", { class: "row", hidden: true }, time, h("div", { class: "meter" }, bar)),
    note = h("p", { class: "dim small" }),
    acts = h("div", { class: "actions" }),
    out = h("div", { class: "story", role: "status" }),
    el = h("div", {}, note, level, acts, out);

  const here = () => desk.see.get("voice.device")?.route === "device",
    /** The recording that can go through the way again, wherever that is now. */
    kept = () => (take?.stays && !here() ? undefined : take);
  const draw = () => {
    const no = whyDeaf(desk),
      busy = state !== "idle",
      { cleaned, device, unfixed } = wayOf(desk.reading.values, desk.see),
      { graph } = desk.board,
      way = onTheWay(graph),
      again = kept() !== undefined,
      key = JSON.stringify([state, again, no]);
    note.textContent = (
      no && state !== "on"
        ? [no[0]]
        : [
            "מדברים עד דקה, וההקלטה עוברת בדרך שמצוירת כאן עכשיו, גם אם היא עוד לא שמורה. אחר כך אפשר לשנות משהו ולהעביר שוב את אותה הקלטה.",
            desk.changes.some((c) => c.path !== STEPS)
              ? `מה שהשתנה ${here() ? "" : "בתמלול הרגיל, "}בבדיקה או בתיקון נכנס לניסיון רק אחרי שמירה.`
              : "",
            !here()
              ? ""
              : graph.nodes.some((n) => n.type === "rewrite" && way.has(n.id)) ||
                  (unfixed === undefined && canFix(desk))
                ? "הקול לא יוצא מהמכשיר הזה, רק הטקסט נשלח למודל."
                : "הקול לא יוצא מהמכשיר הזה.",
            device?.route === "cloud"
              ? "בהכתבה עצמה מתמלל שירות בענן, ובניסיון התמלול הרגיל במקומו."
              : "",
            cleaned ? "הסידור של הטקסט לפני שהוא נכנס לטיוטה לא קורה בניסיון." : "",
          ]
    )
      .filter(Boolean)
      .join(" ");
    if (state === "sending") wait();
    if (key === drawn) return;
    drawn = key;
    level.hidden = state !== "on";
    fill(
      acts,
      state === "on"
        ? button("לסיים", "stop", () => void finish(), { class: "b main" })
        : state === "sending" && asked
          ? button("לבטל", "close", () => asked?.abort(), { class: "b" })
          : no
            ? no[1] && toSettings(desk, no[1])
            : [
                again &&
                  button("שוב, באותה הקלטה", "retry", () => void send(), {
                    class: "b main",
                    disabled: busy,
                  }),
                button(again ? "הקלטה חדשה" : "להקליט", "record", () => void start(), {
                  class: again ? "b" : "b main",
                  disabled: busy,
                }),
              ],
    );
  };
  const tell = (more?: HTMLElement) => {
      waited = "";
      fill(
        out,
        more,
        results.map(({ way, heard, fixed }, i) => [
          i === 1 ? h("h3", {}, "קודם, מאותה הקלטה") : undefined,
          h(
            "p",
            {},
            h("strong", { dir: "auto" }, (fixed ?? heard).text || NO_TEXT),
            h("small", {}, `${way || "בלי כרטיסים"} · לקח ${(heard.ms / 1000).toFixed(1)} שניות`),
          ),
          fixed && swaps(fixed),
          i === 0 && desk.run && desk.shell.narrow.matches
            ? h(
                "div",
                { class: "actions" },
                button("מה כל כרטיס עשה", "tidy", () => void desk.shell.close(), { class: "b" }),
              )
            : undefined,
        ]),
      );
    },
    bad = (text: string) => tell(h("p", { class: "said bad" }, text)),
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
      draw();
    };

  const start = async () => {
    if (state !== "idle" || whyDeaf(desk)) return;
    const mine = ++turn;
    parts = [];
    length = 0;
    stays = here();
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
            parts.push(x);
            length += x.length;
            time.textContent = clock(length / SR);
            bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(rms(x)) * 2).toFixed(2)})`;
            if (length >= LONGEST * SR) void finish();
          },
          lost: (reason) => {
            if (reason) toast(reason);
            void finish();
          },
          silenced: (on) =>
            on && toast("אפליקציה אחרת תפסה את המיקרופון, ובינתיים נשמע כאן רק שקט."),
        },
      );
      // Nobody looks at it any more, such as after the phone asked for permission.
      if (mine !== turn) return void open.stop();
      mic = open;
      to("on");
    } catch (e) {
      if (mine !== turn) return;
      to("idle");
      bad(e instanceof Error ? e.message : "זה לא הצליח");
    }
  };
  const finish = async () => {
    if (state !== "on") return;
    const open = mic;
    mic = undefined;
    to("sending");
    // The last of the sound arrives while it closes.
    await open?.stop();
    turn += 1;
    const x = concat(parts).subarray(0, LONGEST * SR);
    parts = [];
    to("idle");
    if (x.length < SHORTEST) return bad("ההקלטה קצרה מדי.");
    if (peak(x) < SILENCE) return bad("לא נשמע כלום. אולי המיקרופון מושתק.");
    take = { sound: base64(pcm16(x)), seconds: x.length / SR, stays };
    results = [];
    await send();
  };
  const send = async () => {
    const recorded = kept();
    if (!recorded || state !== "idle" || whyDeaf(desk)) {
      if (state === "idle") {
        if (take && !recorded)
          bad("ההקלטה הזאת נשארת במכשיר, אז היא לא נשלחת למחשב. אפשר להקליט חדשה.");
        else tell();
      }
      return draw();
    }
    const { seconds, sound } = recorded,
      { signal } = (asked = new AbortController()),
      way = wayName(desk),
      checked = checksFirst(desk),
      { device, unfixed } = wayOf(desk.reading.values, desk.see),
      stepsNow = () => (desk.reading.values[STEPS] ?? null) as unknown as SpeechSteps | null,
      steps = stepsNow(),
      show = (result: Result, first: boolean) => {
        results = [result, ...(first ? results : results.slice(1))].slice(0, 5);
        // Meanwhile the canvas may show another way than the one that this went.
        if (JSON.stringify(stepsNow()) === JSON.stringify(steps))
          desk.look(runOf(desk, seconds, result));
        tell();
      };
    desk.look(undefined);
    to("sending");
    try {
      const heard = await (device!.route === "device"
        ? // The first time also downloads the models, and a phone is slower than a computer.
          desk.server.ask("voice.hear.device", { sound, steps: steps! }, { seconds: 1800, signal })
        : desk.server.ask(
            "voice.hear",
            { sound, steps },
            { env: device!.computer, seconds: 300, signal },
          ));
      to("fixing");
      show({ way, heard, checked }, true);
      if (heard.text && unfixed === undefined && canFix(desk)) {
        const fixed = await desk.server.ask("voice.try", { text: heard.text });
        show({ way, heard, checked, fixed }, false);
      }
    } catch (e) {
      if (signal.aborted) tell();
      // Folding the phone also starts the app's side over.
      else if (e instanceof Refusal && e.code === "unknown")
        bad("הניסיון נקטע. אפשר להעביר שוב את אותה הקלטה.");
      else bad(e instanceof Error ? e.message : "זה לא הצליח");
    } finally {
      asked = undefined;
      to("idle");
    }
  };
  return {
    el,
    update: draw,
    start: () => void start(),
    /** Whoever closes this does not expect to be heard any longer. */
    leave: () => {
      if (state === "on") return void finish();
      if (state !== "opening") return;
      turn += 1;
      to("idle");
    },
  };
}
