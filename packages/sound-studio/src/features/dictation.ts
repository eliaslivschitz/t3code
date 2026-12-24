import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  defaults,
  kindOfStop,
  kitOf,
  wiresOf,
  type BoardNode,
  type Graph,
  type Params,
} from "../board.ts";
import { focusWay, personalVoice } from "../focus.ts";
import { button, h } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Pipe, PipeDesk, Values } from "../pipe.ts";
import { DEFS, downloadOf, GROUPS, KIT, VOICES } from "../registry.ts";
import type { See } from "../see.ts";
import { ALWAYS, cardsOn, DOUBTFUL, DRAFT, needsVoice, voiceKind } from "./dictation-cards.ts";
import {
  drawn,
  enter,
  entersOnce,
  lacking,
  lastRewrite,
  onTheWay,
  showEnter,
  stepProblems,
  stepsOf,
  stepWarnings,
  TIDY,
} from "./dictation-steps.ts";
import { canHear } from "./dictation-hear.ts";
import { record, TRY } from "./dictation-try.ts";
import { STEPS, voicesOf } from "./dictation-voices.ts";
import {
  CLEANUP,
  CORRECTION,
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

const ENGINE_PATHS = [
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
    bind("draft", "clean", CLEANUP),
    bind("draft", "model", MODEL),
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
  AFTER = ["draft", "check", "correct"];

/** Which cards there are decides the wires from the draft on. */
function arrange(graph: Graph) {
  const line = AFTER.filter((id) => graph.nodes.some((n) => n.id === id));
  graph.wires = [
    ...graph.wires.filter((w) => w.out !== DRAFT),
    ...line.slice(1).map((to, i) => ({ from: line[i]!, out: DRAFT, to, in: DRAFT })),
  ];
  showEnter(graph);
}
function draw(values: Values): Graph {
  const { nodes, wires, recognizes } = drawn(values),
    card = (id: string): BoardNode => ({
      id,
      type: id,
      x: 0,
      y: 0,
      params: {
        ...shownOn(BINDS, id, values),
        ...(id === "draft" ? { enter: entersOnce(values) ? "once" : "live" } : {}),
      },
    }),
    graph: Graph = {
      nodes: [
        card("mic"),
        ...(recognizes ? [card("engine")] : []),
        ...nodes,
        card("draft"),
        ...(values[THRESHOLD] === ALWAYS ? [] : [card("check")]),
        card("correct"),
      ],
      wires,
    };
  arrange(graph);
  return graph;
}
/** What a new card begins with: what is saved for it, or the first voice that it can listen for. */
function known({ type }: Pick<BoardNode, "type">, base: Values, see: See): Params {
  const kind = needsVoice(type) ? voiceKind(type) : undefined;
  return {
    ...Object.fromEntries(
      Object.entries(shownOn(BINDS, type, base)).filter(([, value]) => value !== null),
    ),
    ...(kind ? { who: voicesOf(see, kind)[0]?.[0] ?? "" } : {}),
  };
}

interface Made {
  readonly title: string;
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
      title: "הרגיל",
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
      title: "רק עברית",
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
      note: "קודם מורידים את הרעש, ורק אז מתמללים",
      way: ["mic > dpdfnet > engine > draft"],
    },
    {
      title: "רק הקול שלי",
      note: "מה שאחרים אומרים ליד המיקרופון לא נכנס. צריך קול שמור",
      way: ["mic > gate-audio > engine > draft", "mic > voiceprint > gate/gate-audio"],
    },
    {
      title: "רק כשמדברים",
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
      title: "בלי Hex",
      note: "מודל קטן לעברית שכותב תוך כדי דיבור, גם במחשב בלי כרטיס מסך",
      way: ["mic > zipformer > draft"],
    },
    {
      title: "המנוע המובנה",
      note: "הטקסט נכנס בבת אחת. מה שנבחר ל־Hex נשאר שמור",
      cards: { engine: { speechEngine: "builtin" } },
      way: USUAL,
    },
  ];
/** A ready-made canvas. What a person wrote and chose on the cards they have stays. */
function made({ cards = {}, way }: Made, { board: { graph, kit }, base = {}, see }: PipeEdit) {
  const verified = cards.voiceprint?.verify === true,
    who = verified ? personalVoice(voicesOf(see, "person")) : undefined,
    wires = wiresOf(way),
    stay = graph.nodes.filter((n) => n.type === "check" || kit.defs.get(n.type)!.fixed),
    ids = new Set([...stay.map((n) => n.id), ...wires.flatMap((w) => [w.from, w.to])]),
    next: Graph = {
      nodes: [...ids].map((id) => {
        const type = kindOfStop(id),
          like = graph.nodes.find((n) => n.id === id) ?? graph.nodes.find((n) => n.type === type);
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
            ...cards[id],
            ...(verified && needsVoice(type) ? { who: who ?? "" } : {}),
          },
        };
      }),
      wires: [...wires],
    };
  arrange(next);
  return next;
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
    { device, live, own } = wayOf(reading.values, see),
    say = (text: string) => h("p", { class: "dim small" }, text),
    act = (...buttons: (HTMLElement | undefined)[]) => h("div", { class: "actions" }, ...buttons);
  switch (node.type) {
    case "mic":
      return h(
        "div",
        {},
        device?.attach && !live
          ? say("במכשיר הזה, מודל ששומע קול מקבל את ההקלטה עצמה, בלי תמלול.")
          : undefined,
        act(toSettings(desk, "לבחור מי שומע")),
      );
    case "engine": {
      const { idle } = otherSays(reading.values, see),
        second = node.params.speechEngine === "hex" && node.params.hexOtherModelEnabled === true;
      if (device?.route === "device")
        return say(
          own
            ? "מה שנבחר כאן שייך למחשב. במכשיר הזה Zipformer לעברית עושה את זה, ואם צריך עוד שפות אפשר לשים במקום הכרטיס הזה תמלול אחר."
            : onDevice(see)
              ? "מה שנבחר כאן שייך למחשב. כדי שהמכשיר הזה יעבוד לפי הקנבס, שמים כאן כרטיס, למשל תמלול עברית חי."
              : "מה שנבחר כאן שייך למחשב. הקנבס עובד כשמחשב שומע, ולא כשהמכשיר הזה מתמלל בעצמו.",
        );
      return h(
        "div",
        {},
        second && idle ? say(`המודל השני: ${idle}.`) : undefined,
        reading.warnings.some((w) => w.node === node.id) ? act(toSettings(desk)) : undefined,
      );
    }
    case "draft": {
      const late = whyLate(reading.values, see);
      return late === undefined ? undefined : say(late);
    }
    case "check":
    case "correct":
      // The words of the system's recognition are not checked, and the card says so already.
      if (device?.route === "device" && !own) return undefined;
      return say(
        device?.route === "device"
          ? "המילים עוברות בדיקה ותיקון במחשב. הקול עצמו נשאר במכשיר הזה."
          : device?.corrects === "sound"
            ? "מה שמוכתב בטלפון נבדק ומתוקן במחשב שמקבל את הקול."
            : "הבדיקה והתיקון קורים במחשב של השיחה, גם כשהקול הולך למחשב אחר.",
      );
    default: {
      const failed = (onDevice(see) ?? see.get("voice.status"))?.failures.find(
        (f) => f.id === node.id && f.type === node.type && !f.downloading,
      );
      return h(
        "div",
        {},
        voiceKind(node.type)
          ? act(
              button(
                "לקולות השמורים",
                "person",
                () => {
                  void desk.shell.close();
                  void desk.shell.open("sound", VOICES);
                },
                { class: "b" },
              ),
            )
          : undefined,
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
  about:
    "הדרך של מה שאומרים, מהמיקרופון ועד הטיוטה של ההודעה. באמצע אפשר לשים כל כרטיס שמתאים: ניקוי, זיהוי, תנאי, תמלול אחר או ניסוח מחדש. מה שנשמר כאן עובד מכל המכשירים שלך. רק מה שקורה אחרי שהטקסט בטיוטה נדלק בכל מכשיר לעצמו.",
  settings: "voice",
  voices: true,
  sources: (_doc, server) => [
    { from: "settings", paths: [...ENGINE_PATHS, MODEL, THRESHOLD, WORDS, STEPS] },
    ...(server.has("voice.save") ? [{ from: "voice", paths: [CORRECTION, CLEANUP] } as const] : []),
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
  extra(def) {
    const sound = DEFS.get(def.type);
    return sound && downloadOf(sound);
  },
  toGraph: draw,
  fromGraph(graph, base, see) {
    const values: Record<string, Json> = {
      ...readFrom(BINDS, graph, base),
      [STEPS]: stepsOf(graph, draw(base), base, see),
    };
    // A canvas from another device can ask for what this one does not do.
    for (const path of [CORRECTION, CLEANUP]) if (base[path] === null) values[path] = null;
    if (!graph.nodes.some((n) => n.type === "check")) values[THRESHOLD] = ALWAYS;
    const words = values[WORDS] === base[WORDS] ? undefined : wordProblem(values[WORDS]!);
    return {
      values,
      problems: [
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
    if (key === "") node.params = { ...node.params, ...known(node, base ?? {}, see) };
    else if (node.type === "draft" && key === "enter") enter(graph, node);
    // One setting, on two cards.
    else if (key === "model" && AFTER.includes(node.type))
      for (const n of graph.nodes)
        if (AFTER.includes(n.type) && "model" in n.params)
          n.params = { ...n.params, model: node.params.model };
  },
  arrange,
  lacks: ({ type }, see) => lacking(type, see),
  code: "packages/sound-studio/src/steps.ts, apps/server/src/speech/steps",
  idle(node, desk) {
    const { device, elsewhere, stepsElsewhere, unfixed } = wayOf(desk.reading.values, desk.see);
    switch (node.type) {
      case "mic":
        return device?.route === "off" ? "כבוי במכשיר הזה" : undefined;
      case "draft":
        return undefined;
      case "check":
      case "correct":
        return unfixed;
      default:
        return onTheWay(desk.board.graph).has(node.id)
          ? node.type === "engine"
            ? elsewhere
            : stepsElsewhere
          : "לא מחובר לדרך, אז הוא לא עושה כלום";
    }
  },
  says(node, see, desk) {
    const { values } = desk.reading,
      { live, cleaned } = wayOf(values, see);
    switch (node.type) {
      case "mic":
        return routeSays(values, see);
      case "engine":
        return engineSays(values, see);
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
      case "check":
        return `כשהסיכוי לטעות ${String(node.params.strict)}% ומעלה`;
      case "correct":
        return undefined;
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
    MADE.filter((m) => !m.cards?.rewrite || lacking("rewrite", desk.see) === undefined).map(
      (m) => ({
        title: m.title,
        note: m.note,
        graph: () => made(m, desk),
      }),
    ),
  below,
  tabs: [TRY],
  main: { label: "להקליט ולנסות", icon: "mic", offered: canHear, run: record },
};
