import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { deviceDictationSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { REHEARING_CARD as AGAIN } from "@t3tools/client-runtime/voice-input/rehearing";
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  defaults,
  freshId,
  kindOfStop,
  kitOf,
  ROW,
  wiresOf,
  type BoardNode,
  type Graph,
  type Params,
} from "../board.ts";
import { dualSpeakerWay, focusWay, npuDefaultWay, personalVoice } from "../focus.ts";
import { button, h } from "../dom.ts";
import { select } from "../fields.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Pipe, PipeDesk, Values } from "../pipe.ts";
import { DEFS, downloadOf, GROUPS, KIT } from "../registry.ts";
import type { See } from "../see.ts";
import { speakersOf } from "./speakers.ts";
import { ALWAYS, cardsOn, DOUBTFUL, DRAFT, needsVoice, voiceKind } from "./dictation-cards.ts";
import {
  attachCleanup,
  drawn,
  enter,
  entersOnce,
  lacking,
  lastRewrite,
  onTheWay,
  rehears,
  savedRehearing,
  showEnter,
  stepProblems,
  stepsOf,
  stepWarnings,
  TIDY,
  unheard,
} from "./dictation-steps.ts";
import { savedVoices } from "./dictation-archive.ts";
import { TRY, tryDictation } from "./dictation-try.ts";
import { STEPS, voicesOf } from "./dictation-voices.ts";
import { npuPanel } from "./npu-check.ts";
import { personAction } from "./person-voice.ts";
import {
  CLEANUP,
  CORRECTION,
  CUE,
  PROMPT,
  engineSays,
  MODEL,
  onDevice,
  otherSays,
  routeSays,
  THRESHOLD,
  toSettings,
  warningsOf,
  wayOf,
  whyLate,
} from "./dictation-way.ts";
import { linesOf, WORDS, wordProblem, wordsOf } from "./dictation-words.ts";

export const ENGINE_PATHS = [
    "speechEngine",
    "hexLive",
    "hexLanguage",
    "hexModel",
    "hexOtherModel",
    "hexOtherModelEnabled",
    "speechModelId",
    "speechAcceleration",
    "speechModelUnloadTimeout",
  ],
  BINDS = [
    ...ENGINE_PATHS.map((path) => bind("engine", path, path)),
    bind("engine", "words", WORDS, linesOf, wordsOf),
    bind("cleanup", "model", MODEL),
    // Fixing every phrase is having no card that checks, so there it has nothing to show.
    bind(
      "check",
      "strict",
      THRESHOLD,
      (saved) =>
        saved === ALWAYS ? null : Math.round(((saved as number | null) ?? DOUBTFUL) * 100),
      (shown) => Number(shown) / 100,
    ),
    bind("correct", "on", CORRECTION),
    bind("correct", "model", MODEL),
  ],
  AFTER = ["draft", AGAIN, "check", "correct"];

function cleanupFields(values: Values) {
  const prompt = values[PROMPT];
  if (!prompt || typeof prompt !== "object" || !("mode" in prompt)) return {};
  return { mode: prompt.mode, instructions: prompt.customInstructions, cue: values[CUE] ?? "" };
}

function arrange(graph: Graph, base: Values = {}) {
  // Older canvases kept cleanup on the draft card.
  const draft = graph.nodes.find((n) => n.type === "draft");
  if (draft && "clean" in draft.params) {
    const { clean, model, ...params } = draft.params;
    draft.params = params;
    if (clean === true && !graph.nodes.some((n) => n.type === "cleanup"))
      graph.nodes.push({
        id: "cleanup",
        type: "cleanup",
        x: draft.x,
        y: draft.y - ROW,
        params: { model },
      });
  }
  const cleanup = graph.nodes.find((n) => n.type === "cleanup");
  if (cleanup && !cleanup.params.mode)
    cleanup.params = { ...cleanup.params, ...cleanupFields(base) };

  const line = AFTER.filter((id) => graph.nodes.some((n) => n.id === id));
  graph.wires = [
    ...graph.wires.filter((w) => w.out !== DRAFT),
    ...line.slice(1).map((to, i) => ({ from: line[i]!, out: DRAFT, to, in: DRAFT })),
  ];
  if (cleanup) attachCleanup(graph);
  showEnter(graph);
}
function draw(values: Values, see: See): Graph {
  const { nodes, wires, recognizes } = drawn(values, see),
    again = savedRehearing(values),
    card = (id: string): BoardNode => ({
      id,
      type: id,
      x: 0,
      y: 0,
      params: {
        ...shownOn(BINDS, id, values),
        ...(id === "draft" ? { enter: entersOnce(values) ? "once" : "live" } : {}),
        ...(id === AGAIN ? again : {}),
      },
    }),
    graph: Graph = {
      nodes: [
        card("mic"),
        ...(recognizes ? [card("engine")] : []),
        ...nodes,
        ...(values[CLEANUP] === true ? [card("cleanup")] : []),
        card("draft"),
        ...(again ? [card(AGAIN)] : []),
        ...(values[THRESHOLD] === ALWAYS ? [] : [card("check")]),
        card("correct"),
      ],
      wires,
    };
  arrange(graph, values);
  return graph;
}
/** What a new card begins with: what is saved for it, or the first voice that it can listen for. */
function known({ type }: Pick<BoardNode, "type">, base: Values, see: See): Params {
  const kind = needsVoice(type) ? voiceKind(type) : undefined;
  return {
    ...Object.fromEntries(
      Object.entries(shownOn(BINDS, type, base)).filter(([, value]) => value !== null),
    ),
    ...(kind === "person"
      ? { who: personalVoice(voicesOf(see, kind)) ?? "" }
      : kind
        ? { who: voicesOf(see, kind)[0]?.[0] ?? "" }
        : {}),
  };
}

interface Made {
  readonly zipformerTitle?: string;
  readonly quickPick?: boolean | "computer";
  readonly title: string;
  readonly local?: true;
  /** A computer with Hex hears the words again. */
  readonly again?: true;
  readonly note: string;
  /** What differs from the usual on each card. */
  readonly cards?: Readonly<Record<string, Params>>;
  readonly way: readonly string[];
}
const USUAL = ["mic > engine > draft"],
  HEBREW = {
    speechEngine: "hex",
    hexLive: true,
    hexLanguage: "he",
    hexModel: "ivrit_whisper_large_v3_turbo",
    hexOtherModelEnabled: false,
  },
  MADE: readonly Made[] = [
    {
      title: "בלי Hex",
      zipformerTitle: "עברית חיה · Zipformer",
      quickPick: true,
      local: true,
      note: "כל מה שנשמע, ישר לטיוטה. בלי סינון או זיהוי דובר.",
      way: ["mic > zipformer > draft"],
    },
    {
      title: "עברית חיה ותיקון ברקע מ־Hex",
      quickPick: true,
      local: true,
      again: true,
      note: "המילים נכתבות מיד. Hex במחשב שומע שוב כל כמה משפטים ומתקן אותם בטיוטה. הקול נשלח למחשב שלך.",
      way: ["mic > zipformer > draft"],
    },
    ...(["none", "before", "after"] as const).map((noise): Made => ({
      title:
        noise === "none"
          ? "רק אני · בלי ניקוי"
          : noise === "before"
            ? "רק אני · ניקוי לפני הזיהוי"
            : "רק אני · ניקוי אחרי הזיהוי",
      quickPick: true,
      local: true,
      note:
        (noise === "none"
          ? "זיהוי מהשמע המקורי."
          : noise === "before"
            ? "מנקים רעש ואז מזהים את הקול שלך."
            : "מזהים את הקול שלך ואז מנקים את מה שעבר.") +
        " עברית חיה. למידה מקומית אחרי שליחה. בחירה במסלול משותף מסנכרנת את דגימת הקול לשרת בהגדרות.",
      cards: {
        voiceprint: { model: "spk-base", threshold: 0.45, span: 1.5, verify: true, learn: true },
        "gate-audio": { before: 0, invert: false },
        gtcrn: { strength: 1, adaptive: false },
      },
      way: [
        noise === "before"
          ? "mic > gtcrn > gate-audio > zipformer > draft"
          : noise === "after"
            ? "mic > gate-audio > gtcrn > zipformer > draft"
            : "mic > gate-audio > zipformer > draft",
        (noise === "before" ? "gtcrn" : "mic") + " > voiceprint > gate/gate-audio",
      ],
    })),
    {
      title: "רוח · עברית חיה",
      quickPick: true,
      local: true,
      note: "חיתוך תדרים נמוכים וניקוי רעש לפני התמלול. כולל גם דוברים אחרים.",
      cards: { highpass: { low: 150, high: 7800 }, gtcrn: { strength: 1, adaptive: false } },
      way: ["mic > highpass > gtcrn > zipformer > draft"],
    },
    {
      title: "רוח · זיהוי קול ברצף",
      quickPick: true,
      local: true,
      note: "זיהוי הקול השמור לאורך כמה שניות וחיתוך רעשי רוח לפני התמלול. מוסיף חצי שנייה ועלול להעביר חלק מדיבור סמוך. בחירה במסלול משותף מסנכרנת את דגימת הקול לשרת בהגדרות.",
      cards: {
        voiceprint: {
          model: "spk-base",
          threshold: 0.35,
          span: 3.5,
          verify: false,
          continuous: true,
          learn: false,
        },
        highpass: { low: 150, high: 7800 },
        "gate-audio": { before: 0, invert: false },
      },
      way: [
        "mic > highpass > gate-audio > zipformer > draft",
        "mic > voiceprint > gate/gate-audio",
      ],
    },
    (() => {
      const preset = npuDefaultWay();
      return {
        ...preset,
        local: true as const,
        note: "ניקוי רעש, אימות מול קול שמור ותמלול חי ב־Zipformer. לפני אישור, בדקו שהדיבור שלכם נכנס ודיבור ברקע נחסם.",
        way: [...preset.way, "zipformer > draft"],
      };
    })(),
    ...(["split-first", "transcribe-first"] as const).map((mode) => {
      const preset = dualSpeakerWay(mode);
      return {
        title: preset.title,
        local: true as const,
        note: preset.note,
        cards: preset.cards,
        way: [...preset.way, `${preset.finalNode} > draft`],
      };
    }),
    {
      title: "Hex · עברית ועוד שפות",
      quickPick: "computer",
      note: "עברית ועוד שפות, תוך כדי דיבור",
      cards: {
        engine: {
          ...HEBREW,
          hexLanguage: "auto",
          hexOtherModel: "whisper_large_v3_turbo",
          hexOtherModelEnabled: true,
        },
      },
      way: USUAL,
    },
    {
      title: "Hex · רק עברית",
      quickPick: "computer",
      note: "תוך כדי דיבור, עם מודל אחד ובלי לבדוק שפות אחרות",
      cards: { engine: HEBREW },
      way: USUAL,
    },
    ...[true, false].map((full) => {
      const preset = focusWay(full);
      return {
        ...preset,
        cards: {
          ...preset.cards,
          voiceprint: { ...preset.cards.voiceprint, learn: true },
          "voiceprint-2": { ...preset.cards["voiceprint-2"], learn: true },
        },
        note:
          preset.note + ". שמירה מסנכרנת דגימת קול להגדרות. גרסאות ישנות עלולות לדלג על שלב שנכשל",
        way: [...preset.way, "zipformer > draft"],
      };
    }),
    {
      title: "מקום רועש",
      quickPick: "computer",
      note: "קודם מורידים את הרעש, ורק אז מתמללים",
      way: ["mic > dpdfnet > engine > draft"],
    },
    {
      title: "רק הקול שלי",
      note: "אימות קול לפני מנוע ההכתבה הרגיל. נדרש קול שמור. אם אי אפשר לאמת, ההכתבה נעצרת.",
      // A previous canvas can leave an inverted gate or an unverified speaker check behind.
      cards: {
        voiceprint: { verify: true, learn: false, threshold: 0.45, span: 1.5 },
        "gate-audio": { before: 0, invert: false },
      },
      way: ["mic > gate-audio > engine > draft", "mic > voiceprint > gate/gate-audio"],
    },
    {
      title: "רק כשמדברים",
      zipformerTitle: "עברית חיה עם זיהוי דיבור",
      quickPick: true,
      note: "שקט ורעשים שבין המשפטים לא הופכים למילים",
      way: ["mic > gate-audio > engine > draft", "mic > vad > gate/gate-audio"],
    },
    {
      title: "מדברים עברית, נכנס אנגלית",
      note: "כל משפט מתורגם לפני שהוא נכנס לטיוטה",
      cards: { engine: HEBREW },
      way: ["mic > engine > translate > draft"],
    },
    {
      title: "קודם מנסחים",
      note: "כשמסיימים לדבר, מודל הופך את מה שנאמר לטקסט כתוב",
      cards: {
        rewrite: {
          ask: TIDY,
        },
      },
      way: ["mic > engine > rewrite > draft"],
    },
    {
      title: "עברית עם ניקוי רעשים",
      zipformerTitle: "עברית חיה עם ניקוי רעשים",
      quickPick: true,
      local: true,
      note: "DPDFNet מנקה את השמע לפני התמלול החי ב־Zipformer",
      way: ["mic > dpdfnet > zipformer > draft"],
    },
    {
      title: "תמלול מדויק בעברית",
      zipformerTitle: "אחרי הפסקה בדיבור · Whisper Turbo",
      quickPick: true,
      local: true,
      note: "Whisper Turbo של ivrit.ai · כותב אחרי הפסקה בדיבור ודורש יותר זיכרון",
      cards: { whisper: { lang: "he" } },
      way: ["mic > whisper > draft"],
    },
    {
      title: "מודל תמלול במחשב",
      quickPick: "computer",
      note: "הטקסט נכנס בבת אחת. מה שנבחר ל־Hex נשאר שמור",
      cards: { engine: { speechEngine: "builtin" } },
      way: USUAL,
    },
    {
      title: "עברית חיה · ניקוי רק כשיש רעש",
      quickPick: true,
      local: true,
      note: "כשהדיבור ברור הקול עובר כמו שהוא. כשיש רעש קבוע ליד הדיבור, מנקים חלק ממנו.",
      cards: {
        highpass: { low: 150, high: 7800 },
        gtcrn: { strength: 0.5, adaptive: false, when: "noisy", below: 8 },
      },
      way: ["mic > highpass > gtcrn > zipformer > draft"],
    },
    {
      title: "עברית חיה · TinyASR",
      quickPick: true,
      local: true,
      note: "לבדיקה: המודל החדש של טלגרם, עם פיסוק. הורדה ראשונה של כ־40MB.",
      way: ["mic > tinyasr > draft"],
    },
  ];
/** A ready-made canvas. What a person wrote and chose on the cards they have stays. */
function made(
  { again, cards = {}, way }: Made,
  { board: { graph, kit }, base = {}, see }: PipeEdit,
) {
  const verified = cards.voiceprint?.verify === true || cards.voiceprint?.continuous === true,
    who = personalVoice(voicesOf(see, "person")),
    wires = wiresOf(way),
    stay = graph.nodes.filter(
      (n) => n.type === "cleanup" || n.type === "check" || kit.defs.get(n.type)!.fixed,
    ),
    ids = new Set([
      ...stay.map((n) => n.id),
      ...wires.flatMap((w) => [w.from, w.to]),
      ...(again ? [AGAIN] : []),
    ]),
    next: Graph = {
      nodes: [...ids].map((id) => {
        const type = kindOfStop(id),
          like =
            graph.nodes.find((n) => n.id === id && n.type === type) ??
            graph.nodes.find((n) => n.type === type);
        return {
          id,
          type,
          x: 0,
          y: 0,
          params: {
            ...defaults(kit.defs.get(type)!),
            ...(like?.params ?? known({ type }, base, see)),
            // It says itself how the words enter, by the cards that it has.
            ...(type === "draft" ? { enter: "live" } : {}),
            // A preset must not inherit the continuous detector from an earlier choice.
            ...(type === "voiceprint" ? { continuous: false } : {}),
            ...(type === "gtcrn" || type === "dpdfnet" ? { when: "always" } : {}),
            ...cards[id],
            ...(needsVoice(type) && (verified || (!like?.params.who && who))
              ? { who: who ?? "" }
              : {}),
          },
        };
      }),
      wires: [...wires],
    };
  arrange(next, base);
  return next;
}

const recognizers = ["engine", "zipformer", "tinyasr", "whisper"];

/** Only a computer's recognition node has a reserved id. */
function switchRecognizer(desk: PipeEdit, id: string, type: string) {
  const { board, see } = desk,
    node = board.node(id),
    def = board.kit.defs.get(type);
  if (
    !node ||
    !def ||
    node.type === type ||
    !recognizers.includes(node.type) ||
    !recognizers.includes(type) ||
    (type === "engine" && (onDevice(see) || board.node("engine"))) ||
    (type !== "engine" && lacking(type, see))
  )
    return;
  const nextId = type === "engine" ? "engine" : node.type === "engine" ? freshId() : id;
  const params = type === "engine" ? shownOn(BINDS, type, desk.base ?? {}) : defaults(def);
  board.change((graph) => {
    graph.nodes = graph.nodes.map((n) => (n.id === id ? { ...n, type, id: nextId, params } : n));
    if (nextId !== id)
      graph.wires = graph.wires.map((w) => ({
        ...w,
        from: w.from === id ? nextId : w.from,
        to: w.to === id ? nextId : w.to,
      }));
  });
  return nextId;
}

function recognizerPicker(node: BoardNode, desk: PipeDesk) {
  if (!recognizers.includes(node.type)) return;
  const { board, see } = desk,
    device = see.get("voice.device"),
    local = onDevice(see);
  if (device?.route === "device" && !local)
    return h(
      "p",
      { class: "said warn" },
      "האפליקציה לא יכולה להריץ פייפליין מקומי. צריך לבחור מחשב בהגדרות הקול.",
    );
  const options = (
    [
      ["engine", "תמלול במחשב"],
      ["zipformer", "Zipformer · עברית חיה"],
      ["tinyasr", "TinyASR · עברית או אנגלית"],
      ["whisper", "Whisper Turbo · לפי שפה"],
    ] as const
  ).filter(
    ([type]) =>
      type === node.type ||
      (type === "engine" ? !local && !board.node("engine") : !lacking(type, see)),
  );
  if (options.length < 2) return;
  return h(
    "div",
    { class: "field" },
    h("label", { for: "dictation-recognizer" }, "מנוע התמלול בפייפליין"),
    select("dictation-recognizer", options, node.type, (type) => {
      const next = switchRecognizer(desk, node.id, type);
      if (next) desk.shell.show(next);
    }),
    h(
      "small",
      {},
      local
        ? "התמלול מתבצע במכשיר. בשימוש הראשון ייתכן שתידרש הורדת מודל. השמירה מעדכנת את הפייפליין המשותף."
        : "ההחלפה שומרת על החיבורים. בחירת המכשיר שמקבל את הקול נשארת בהגדרות.",
    ),
  );
}

/** The middle of a card between the microphone and the draft: what was chosen on it. */
function stepSays({ type, params }: BoardNode, see: See, { board }: PipeEdit) {
  const def = board.kit.defs.get(type)!,
    usual: Params = defaults(def),
    said = def.fields.flatMap((f) => {
      const text = f.when?.(params) === false ? "" : see.say(f, params);
      if (!text) return [];
      if (f.id === "who" || f.type === "area") return [text];
      if (JSON.stringify(params[f.id]) === JSON.stringify(usual[f.id])) return [];
      return [f.type === "range" ? `${f.label}: ${text}` : text];
    });
  return said.join(" · ") || def.hint;
}

/** What this device decided about a card, and the way to where that is changed. */
function below(node: BoardNode, desk: PipeDesk) {
  const { see, reading } = desk,
    { device, live } = wayOf(reading.values, see),
    say = (text: string) => h("p", { class: "dim small" }, text),
    act = (...buttons: (HTMLElement | undefined)[]) => h("div", { class: "actions" }, ...buttons);
  switch (node.type) {
    case "other-voices":
      return h(
        "div",
        { class: "story" },
        !desk.run && say("בסיום ניסיון הכתבה אפשר לבודד ולהשמיע קולות שדיברו יחד."),
        savedVoices(desk.store),
      );
    case "mic":
      return h(
        "div",
        { class: "story" },
        h(
          "div",
          { class: "node-result" },
          h("strong", {}, routeSays(reading.values, see)),
          device && !["unset", "off", "cloud"].includes(device.route)
            ? h(
                "small",
                {},
                live && !entersOnce(reading.values)
                  ? "התמלול מוצג תוך כדי דיבור"
                  : "התמלול מוצג בסיום הדיבור",
              )
            : undefined,
          ...desk.board.graph.wires
            .filter((w) => w.from === node.id)
            .map((w) => h("small", {}, "שמע אל ", h("bdi", {}, desk.title(w.to)))),
        ),
        device?.attach && !live
          ? say(
              "במכשיר הזה, מודל ששומע קול מקבל את ההקלטה. התמלול נשאר במכשיר כל עוד לא עורכים אותו.",
            )
          : undefined,
        act(toSettings(desk, "בחירת מיקרופון ויעד להכתבה")),
        act(button("ניסיון ושמירת שמע", "play", () => desk.openTab(TRY.id), { class: "b" })),
      );
    case "listen":
      return say(
        "להאזנה חיה מחברים למיקרופון ומשתמשים באוזניות. אחרי העצירה אפשר לפתוח צומת שמע ולהאזין לפלט שלו.",
      );
    case "engine": {
      const { idle } = otherSays(reading.values, see),
        second = node.params.speechEngine === "hex" && node.params.hexOtherModelEnabled === true;
      if (device?.route === "device") return act(toSettings(desk, "לבחור מחשב להכתבה"));
      return h(
        "div",
        {},
        second && idle ? say(`המודל השני: ${idle}.`) : undefined,
        reading.warnings.some((w) => w.node === node.id) ? act(toSettings(desk)) : undefined,
      );
    }
    case "draft": {
      const late = whyLate(reading.values, see);
      const rewrite = lastRewrite(desk.board.graph);
      return h(
        "div",
        { class: "story" },
        late ? say(late) : undefined,
        rewrite
          ? button("המודל וההוראות לניסוח מחדש", "edit", () => desk.shell.show(rewrite.id), {
              class: "b",
            })
          : undefined,
      );
    }
    case AGAIN:
      return device?.route === "device"
        ? say("הקול של הקטעים יוצא מהמכשיר הזה ונשלח למחשב שלך עם Hex.")
        : unheard(desk.board.graph, reading.values, see) === undefined
          ? say("הקול כבר נשמע במחשב הזה, ולא נשלח למקום נוסף.")
          : act(toSettings(desk));
    case "check":
    case "correct":
      return h(
        "div",
        { class: "story" },
        node.type === "correct"
          ? button("פלט התיקון ← חזרה לטיוטה", "text", () => desk.shell.show("draft"), {
              class: "b",
            })
          : undefined,
        say(
          device?.route === "device"
            ? rehears(desk.board.graph)
              ? "המילים עוברות בדיקה ותיקון במחשב."
              : "המילים עוברות בדיקה ותיקון במחשב. הקול עצמו נשאר במכשיר הזה."
            : device?.corrects === "sound"
              ? "מה שמוכתב בטלפון נבדק ומתוקן במחשב שמקבל את הקול."
              : "הבדיקה והתיקון קורים במחשב של השיחה, גם כשהקול הולך למחשב אחר.",
        ),
      );
    default: {
      const failed = (onDevice(see) ?? see.get("voice.status"))?.failures.find(
        (f) => f.id === node.id && f.type === node.type && !f.downloading,
      );
      return h(
        "div",
        {},
        voiceKind(node.type) === "person"
          ? act(personAction(desk.board, node, voicesOf(see, "person")))
          : undefined,
        node.type === "zipformer" ? npuPanel(() => desk.shell.again()) : undefined,
        failed && reading.warnings.some((w) => w.node === node.id)
          ? h("p", { class: "dim small detail", dir: "ltr" }, failed.message)
          : undefined,
      );
    }
  }
}

export const dictation: Pipe = {
  id: "dictation",
  title: "הכתבה",
  note: "מהמיקרופון ועד הטקסט בהודעה",
  icon: "mic",
  about: "מסלול ההכתבה משותף לכל המכשירים. ניקוי התמלול ותיקון הטיוטה מופעלים בכל מכשיר בנפרד.",
  settings: "voice",
  voices: true,
  speakers: speakersOf,
  feedback: { from: "correct", to: "draft", label: "החזרת תיקונים לטיוטה" },
  sources: (_doc, server) => [
    { from: "settings", paths: [...ENGINE_PATHS, MODEL, THRESHOLD, WORDS, STEPS] },
    ...(server.has("voice.preferences")
      ? [{ from: "voice.preferences", paths: [CORRECTION, CLEANUP, PROMPT, CUE] } as const]
      : server.has("voice.save")
        ? [{ from: "voice", paths: [CORRECTION, CLEANUP] } as const]
        : []),
  ],
  // What the sound goes through is what counts, so the canvas is about the computer that gets it.
  on: ({ see }) => see.get("voice.device")?.computer ?? undefined,
  topics: ["models", "voice.device", "voice.status", "magic.engine"],
  kit: (see) =>
    kitOf({
      groups: [
        ["ends", "ההכתבה"],
        ...GROUPS.filter(([id]) => id !== "source"),
        ["fix", "אחרי שהטקסט בטיוטה"],
      ],
      nodes: cardsOn(see),
      kinds: { ...KIT.kinds, [DRAFT]: { name: "טיוטה", color: "--text" } },
      between: KIT.between!,
      end: "draft",
    }),
  offers: (def, desk) =>
    def.type === "engine"
      ? !onDevice(desk.see)
      : def.type !== "cleanup" || typeof desk.base?.[CLEANUP] === "boolean",
  extra(def) {
    const sound = DEFS.get(def.type);
    return sound && downloadOf(sound);
  },
  toGraph: draw,
  restore(graph, see) {
    if (!onDevice(see) || !graph.nodes.some((n) => n.type === "engine")) return graph;
    // Legacy phone canvases used the reserved endpoint even when all recognition was local.
    const steps = deviceDictationSteps(graph as unknown as SpeechSteps);
    return { nodes: [...steps.nodes] as BoardNode[], wires: [...steps.wires] };
  },
  fromGraph(graph, base, see) {
    const values: Record<string, Json> = {
      ...readFrom(BINDS, graph, base),
      [STEPS]: stepsOf(graph, draw(base, see), base, see),
    };
    const cleanup = graph.nodes.find((n) => n.type === "cleanup");
    if (typeof base[CLEANUP] === "boolean") values[CLEANUP] = cleanup !== undefined;
    const issues = [];
    if (cleanup && base[PROMPT] && cleanup.params.mode) {
      const { mode, instructions, cue } = cleanup.params;
      values[PROMPT] = { mode: String(mode), customInstructions: String(instructions ?? "") };
      values[CUE] = String(cue ?? "");
      if (String(instructions ?? "").length > 10_000)
        issues.push({ node: "cleanup", text: "אפשר לכתוב עד 10,000 תווים בהוראות" });
      if (String(cue ?? "").length > 50)
        issues.push({ node: "cleanup", text: "אפשר לכתוב עד 50 תווים במילת התיקון" });
    }
    // A canvas from another device can ask for what this one does not do.
    for (const path of [CORRECTION, CLEANUP]) if (base[path] === null) values[path] = null;
    if (!graph.nodes.some((n) => n.type === "check")) values[THRESHOLD] = ALWAYS;
    const words = values[WORDS] === base[WORDS] ? undefined : wordProblem(values[WORDS]!);
    return {
      values,
      problems: [
        ...issues,
        ...stepProblems(graph, values, base, see),
        ...(words === undefined ? [] : [{ node: "engine", text: words }]),
      ],
      warnings: [
        ...stepWarnings(graph, values, base, see),
        ...warningsOf(values, see, onTheWay(graph).has("engine")),
      ],
    };
  },
  settle(graph, node, key, base, see) {
    if (key === "") {
      node.params = { ...node.params, ...known(node, base ?? {}, see) };
      if (node.type === "cleanup") {
        node.params = {
          ...node.params,
          model: graph.nodes.find((n) => n.type === "correct")?.params.model ?? null,
        };
      }
    } else if (node.type === "draft" && key === "enter") enter(graph, node);
    // One setting, on two cards.
    else if (key === "model" && (node.type === "cleanup" || node.type === "correct"))
      for (const n of graph.nodes)
        if (n.type === "cleanup" || n.type === "correct")
          n.params = { ...n.params, model: node.params.model };
  },
  arrange,
  name(node) {
    if (node.type === "engine" && node.params.speechEngine === "hex") return "Hex · תמלול במחשב";
    if (node.type === "zipformer") return "עברית חיה · Zipformer";
    if (node.type === "tinyasr") return "תמלול · TinyASR";
    if (node.type === "whisper") return "תמלול מדויק · Whisper Turbo";
    return undefined;
  },
  lacks: ({ type }, see) => (type === "listen" ? undefined : lacking(type, see)),
  code: "packages/sound-studio/src/steps.ts, apps/server/src/speech/steps",
  idle(node, desk) {
    const { device, elsewhere, stepsElsewhere, unfixed } = wayOf(desk.reading.values, desk.see);
    switch (node.type) {
      case "mic":
        return device?.route === "off" ? "כבוי במכשיר הזה" : undefined;
      case "cleanup":
        return typeof desk.base?.[CLEANUP] !== "boolean"
          ? "לא זמין במכשיר הזה"
          : wayOf(desk.reading.values, desk.see).live
            ? "רק כשהתמלול מתחיל בסוף ההקלטה"
            : undefined;
      case "draft":
        return undefined;
      case AGAIN:
        return stepsElsewhere ?? unheard(desk.board.graph, desk.reading.values, desk.see);
      case "check":
      case "correct":
        return unfixed;
      default:
        return onTheWay(desk.board.graph).has(node.id)
          ? node.type === "engine" && onDevice(desk.see)
            ? undefined
            : node.type === "engine"
              ? elsewhere
              : stepsElsewhere
          : "לא מחובר לדרך, אז הוא לא עושה כלום";
    }
  },
  says(node, see, desk) {
    const { values } = desk.reading,
      { live, cleaned } = wayOf(values, see);
    switch (node.type) {
      case "listen":
        return desk.board.graph.wires.some((w) => w.from === "mic" && w.to === node.id)
          ? "השמעה בניסיון בלבד · מומלץ לחבר אוזניות"
          : "לחבר ישירות למיקרופון או לעבור לאולפן הקול";
      case "other-voices":
        return "ארכיון קולות · בסוף הניסיון אפשר להאזין גם לחפיפות. הקטעים לא נכנסים לטיוטה.";
      case "mic":
        return routeSays(values, see);
      case "engine":
        return engineSays(values, see);
      case "cleanup":
        return node.params.mode === "custom" ? "לפי ההוראות שלי" : "פיסוק, מספרים ותיקונים בקול";
      case "draft":
        return live
          ? ({
              once: lastRewrite(desk.board.graph)
                ? "הכול בבת אחת, אחרי הניסוח"
                : "הכול בבת אחת, כשמסיימים לדבר",
              redo: "תוך כדי דיבור, ובסוף הניסוח מחליף הכול",
            }[String(node.params.enter)] ?? "מילה אחרי מילה, תוך כדי דיבור")
          : cleaned
            ? "בבת אחת, אחרי שמודל מסדר"
            : "בבת אחת, כשמסיימים לדבר";
      case AGAIN:
        return node.params.wait === 0
          ? "כל כמה משפטים, בלי להמתין בסוף"
          : `כל כמה משפטים, ובסוף ממתינים עד ${String(node.params.wait)} שנ׳`;
      case "check":
        return `סף החלטה · ${String(node.params.strict)}% ומעלה`;
      case "correct":
        return "תיקונים שאושרו חוזרים לטיוטה";
      default:
        return stepSays(node, see, desk);
    }
  },
  headline(values, see) {
    const { device, live } = wayOf(values, see);
    if (device?.route === "off") return "כבויה במכשיר הזה";
    return live && !entersOnce(values) ? "תוך כדי דיבור" : "אחרי שמסיימים";
  },
  presets: (desk) =>
    MADE.filter(
      (m) =>
        (!m.cards?.rewrite || lacking("rewrite", desk.see) === undefined) &&
        (!onDevice(desk.see) || m.quickPick !== "computer"),
    )
      .sort((a, b) => (onDevice(desk.see) ? Number(!!b.local) - Number(!!a.local) : 0))
      .map((m) => ({
        title: m.title,
        ...(onDevice(desk.see) && m.zipformerTitle ? { quickTitle: m.zipformerTitle } : {}),
        quickPick: m.quickPick === true || (m.quickPick === "computer" && !onDevice(desk.see)),
        note: m.note,
        graph: () =>
          made(
            onDevice(desk.see)
              ? { ...m, way: m.way.map((line) => line.replace(/\bengine\b/g, "zipformer")) }
              : m,
            desk,
          ),
      })),
  above: recognizerPicker,
  below,
  tabs: [TRY],
  main: {
    playWhileEditing: true,
    label: "ניסיון הכתבה",
    icon: "play",
    run: tryDictation,
  },
};
