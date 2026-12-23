import type { Json } from "@t3tools/client-runtime/studio/protocol";
import type { SPEECH_CORRECTION_THRESHOLDS } from "@t3tools/contracts";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  kitOf,
  ROW,
  type BoardNode,
  type Graph,
  type NodeDef,
  type Options,
  type Params,
  type Port,
} from "../board.ts";
import { button, count, h } from "../dom.ts";
import type { Pipe, PipeDesk } from "../pipe.ts";
import type { See } from "../see.ts";
import { canTry, TRY } from "./dictation-try.ts";
import {
  builtinSays,
  engineSays,
  hexModels,
  listedHexModels,
  hexName,
  LANGUAGES,
  MODEL,
  otherSays,
  routeSays,
  THRESHOLD,
  toSettings,
  warningsOf,
  wayOf,
} from "./dictation-way.ts";

const SOUND = "sound",
  WORDS = "words",
  ENGINE_PATHS = [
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
  PROJECT_WORDS = "speechProjectCustomWords";
/** Only the type can come from the contracts, so a number that changes there is an error here. */
const STRICT: typeof SPEECH_CORRECTION_THRESHOLDS = { always: 0, doubtful: 0.45, certain: 0.75 },
  STRICTNESS: Options = [
    [String(STRICT.always), "תמיד לתקן, בלי לבדוק"],
    [String(STRICT.doubtful), "בספק לתקן"],
    [String(STRICT.certain), "רק כשבטוח שיש טעות"],
  ];

const isHex = (p: Params) => p.speechEngine === "hex",
  isBuiltin = (p: Params) => p.speechEngine === "builtin";
const port = (kind: string): Port => ({
    id: kind,
    kind,
    label: kind === SOUND ? "הקול" : "המילים",
    fixed: true,
  }),
  step = (
    into: string | undefined,
    out: string | undefined,
    def: Omit<NodeDef, "inputs" | "outputs" | "fixed" | "single" | "main">,
  ): NodeDef => ({
    ...def,
    inputs: into ? [port(into)] : [],
    outputs: out ? [port(out)] : [],
    fixed: true,
    single: true,
    main: true,
  });

function nodesOf(see: See): readonly NodeDef[] {
  type Choices = readonly (readonly [string, string])[];
  const builtin = () => see.get("voice.status")?.builtin,
    /** While a list cannot be read, what is saved is offered too, because nothing says it is gone. */
    orSaved = (list: Choices, readable: boolean, saved: unknown, name: string): Choices =>
      readable || !saved || list.some(([id]) => id === saved)
        ? list
        : [...list, [String(saved), name]],
    hexChoices = (path: string) => (p: Readonly<Record<string, unknown>>) =>
      orSaved(
        hexModels(see).map((m) => [m.id, hexName(m.id)] as const),
        listedHexModels(see).length > 0,
        p[path],
        hexName(p[path]),
      );
  return [
    step(undefined, SOUND, {
      type: "mic",
      group: "voice",
      title: "המיקרופון",
      hint: "ההכתבה מתחילה בלחיצה על המיקרופון שבתיבת ההודעה. איזה מיקרופון מקליט נבחר בהגדרות של כל מכשיר.",
      icon: "mic",
      fields: [],
    }),
    step(SOUND, SOUND, {
      type: "route",
      group: "voice",
      title: "לאן הקול הולך",
      hint: "כל מכשיר בוחר לעצמו, כי הקול יוצא ממנו. כאן רואים מה נבחר במכשיר הזה. התמלול עובד לפי ההגדרות של המחשב שמקבל את הקול.",
      icon: "branch",
      fields: [],
    }),
    step(SOUND, WORDS, {
      type: "engine",
      group: "voice",
      title: "התמלול",
      hint: "כאן הקול הופך למילים, במחשב הזה.",
      icon: "wave",
      fields: [
        {
          id: "speechEngine",
          type: "select",
          label: "מי מתמלל",
          hint: "Hex יודע לכתוב תוך כדי דיבור ולעבור בין עברית לשפות אחרות. המנוע המובנה מתמלל הקלטה שלמה. מה שנבחר לכל אחד מהם נשאר שמור כשעוברים לשני.",
          options: [
            ["hex", "Hex"],
            ["builtin", "המנוע המובנה"],
          ],
          value: "builtin",
        },
        {
          id: "hexLive",
          type: "toggle",
          label: "המילים נכנסות תוך כדי דיבור",
          hint: "כשזה כבוי הטקסט נכנס בבת אחת כשמסיימים, ואז אין בדיקה ואין תיקון.",
          value: true,
          when: isHex,
        },
        {
          id: "hexLanguage",
          type: "select",
          label: "באיזו שפה מדברים",
          options: LANGUAGES,
          value: "auto",
          when: isHex,
        },
        {
          id: "hexModel",
          type: "select",
          label: "המודל הראשי",
          options: hexChoices("hexModel"),
          value: "ivrit_whisper_large_v3_turbo",
          when: isHex,
        },
        {
          id: "speechModelId",
          type: "select",
          label: "המודל",
          hint: "מודלים אחרים מורידים בעמוד ההגדרות.",
          options: (p) =>
            orSaved(
              (builtin()?.models ?? [])
                .filter((m) => m.state === "installed" || m.id === p.speechModelId)
                .map((m) => [m.id, m.state === "installed" ? m.name : builtinSays(m.id, see)]),
              builtin() != null,
              p.speechModelId,
              String(p.speechModelId),
            ),
          value: "",
          when: isBuiltin,
        },
        {
          id: "speechAcceleration",
          type: "select",
          label: "על מה הוא רץ",
          options: (p) =>
            orSaved(
              [
                ["auto", "בחירה אוטומטית"],
                ["cpu", "המעבד הרגיל"],
                ...(builtin()?.gpus ?? []).map((g) => [`gpu:${g.id}`, g.name] as const),
              ],
              builtin()?.supported === true,
              p.speechAcceleration,
              "כרטיס המסך שנבחר",
            ),
          value: "auto",
          when: isBuiltin,
        },
        {
          id: "speechModelUnloadTimeout",
          type: "select",
          label: "מתי לפנות את הזיכרון",
          hint: "אחרי זמן כזה בלי הכתבה המודל יוצא מהזיכרון, וההכתבה הבאה מתחילה לאט יותר.",
          options: [
            ["immediately", "מיד"],
            ["min_2", "אחרי 2 דקות"],
            ["min_5", "אחרי 5 דקות"],
            ["min_10", "אחרי 10 דקות"],
            ["min_15", "אחרי 15 דקות"],
            ["hour_1", "אחרי שעה"],
            ["never", "אף פעם"],
          ],
          value: "min_15",
          when: isBuiltin,
        },
      ],
    }),
    step(WORDS, WORDS, {
      type: "other",
      group: "voice",
      title: "שפה נוספת",
      hint: "מודל שני של Hex, למה שהמודל הראשי לא יודע. כך אפשר לעבור בין עברית לאנגלית באותה הכתבה.",
      icon: "chat",
      power: "hexOtherModelEnabled",
      fields: [
        {
          id: "hexOtherModelEnabled",
          type: "toggle",
          label: "להשתמש במודל שני",
          value: true,
        },
        {
          id: "hexOtherModel",
          type: "select",
          label: "המודל השני",
          options: hexChoices("hexOtherModel"),
          value: "whisper_large_v3_turbo",
        },
      ],
    }),
    step(WORDS, WORDS, {
      type: "clean",
      group: "text",
      title: "ניקוי הטקסט",
      hint: "מודל מסדר פיסוק ומספרים ומוריד מילות גמגום, לפני שהטקסט נכנס.",
      icon: "wand",
      fields: [
        {
          id: "model",
          type: "model",
          label: "המודל שמנקה",
          hint: "אותו מודל משמש גם את התיקון.",
          none: "המודל הכללי לטקסטים קצרים",
          answers: true,
          value: null,
        },
      ],
    }),
    step(WORDS, WORDS, {
      type: "draft",
      group: "text",
      title: "הטקסט נכנס לטיוטה",
      hint: "המילים נכנסות לתיבת ההודעה, במקום שבו עומד הסמן.",
      icon: "text",
      fields: [],
    }),
    step(WORDS, WORDS, {
      type: "check",
      group: "fix",
      title: "צריך תיקון?",
      hint: "אחרי כל קטע, מנוע ההחלטות מעריך אם יש בו טעות. קטע נקי נשאר כמו שהוא ולא הולך למודל. כשאין תשובה תוך שתי שניות וחצי, הקטע נשלח לתיקון.",
      icon: "shield",
      fields: [
        {
          id: "strict",
          type: "select",
          label: "מתי לתקן",
          hint: "ככל שצריך להיות יותר בטוח, פחות קטעים הולכים למודל ויותר טעויות נשארות.",
          options: ({ strict }) =>
            STRICTNESS.some(([v]) => v === strict)
              ? STRICTNESS
              : [
                  ...STRICTNESS,
                  [String(strict), `כשהסיכוי לטעות ${Math.round(Number(strict) * 100)}% ומעלה`],
                ],
          value: String(STRICT.doubtful),
        },
      ],
    }),
    step(WORDS, WORDS, {
      type: "correct",
      group: "fix",
      title: "התיקון",
      hint: "מודל מחליף מילים שהתמלול שמע לא נכון, עד שלוש פעמים בכל קטע. הוא מקבל גם את הטקסט שמסביב. קוד וכתובות נשארים כמו שהם.",
      icon: "edit",
      fields: [
        {
          id: "model",
          type: "model",
          label: "המודל שמתקן",
          hint: "אותו מודל משמש גם את ניקוי הטקסט.",
          none: "בחירה אוטומטית, קודם Haiku",
          answers: true,
          value: null,
        },
      ],
    }),
    step(WORDS, undefined, {
      type: "update",
      group: "fix",
      title: "עדכון הטיוטה",
      hint: "רק מילים שהוכתבו מתחלפות. אם הטיוטה השתנתה בינתיים, התיקון לא נכנס.",
      icon: "check",
      fields: [],
    }),
  ];
}
/** The way itself. The card for another language stands in it only next to Hex. */
const WAY = ["mic", "route", "engine", "other", "clean", "draft", "check", "correct", "update"];

/**
 * What the card for another language shows is kept on the card of the engine. So it stays in the
 * draft while that card is away, and `settle` brings back what was changed on it.
 */
const BINDS = [
  ...ENGINE_PATHS.map((path) => bind("engine", path, path)),
  bind("clean", "model", MODEL),
  bind("correct", "model", MODEL),
  bind(
    "check",
    "strict",
    THRESHOLD,
    (saved) => String(saved ?? STRICT.doubtful),
    (shown) => Number(shown),
  ),
];

function arrange(graph: Graph) {
  const engine = graph.nodes.find((n) => n.id === "engine");
  if (!engine) return;
  const hex = isHex(engine.params),
    { hexOtherModel, hexOtherModelEnabled } = engine.params,
    params = { hexOtherModel, hexOtherModelEnabled },
    other = graph.nodes.find((n) => n.id === "other"),
    move = (from: number, by: number) => {
      for (const n of graph.nodes) if (n.y > from) n.y += by;
    };
  if (other && !hex) {
    graph.nodes = graph.nodes.filter((n) => n !== other);
    move(other.y, -ROW);
  } else if (other) other.params = params;
  else if (hex) {
    move(engine.y, ROW);
    graph.nodes.push({ id: "other", type: "other", x: engine.x, y: engine.y + ROW, params });
  }
  const line = WAY.filter((id) => graph.nodes.some((n) => n.id === id));
  graph.wires = line.slice(1).map((to, i) => {
    const kind = i < 2 ? SOUND : WORDS;
    return { from: line[i]!, out: kind, to, in: kind };
  });
}

const PRESETS: readonly (readonly [
  title: string,
  note: string,
  params: Readonly<Record<string, Json>>,
])[] = [
  [
    "עברית ועוד שפות, תוך כדי דיבור",
    "Hex עם מודל לעברית, ומודל שני לכל שפה אחרת",
    {
      speechEngine: "hex",
      hexLive: true,
      hexLanguage: "auto",
      hexModel: "ivrit_whisper_large_v3_turbo",
      hexOtherModel: "whisper_large_v3_turbo",
      hexOtherModelEnabled: true,
    },
  ],
  [
    "רק עברית, תוך כדי דיבור",
    "Hex עם מודל אחד, בלי לבדוק שפות אחרות",
    {
      speechEngine: "hex",
      hexLive: true,
      hexLanguage: "he",
      hexModel: "ivrit_whisper_large_v3_turbo",
      hexOtherModelEnabled: false,
    },
  ],
  ["המנוע המובנה", "הטקסט נכנס בבת אחת. מה שנבחר ל־Hex נשאר שמור", { speechEngine: "builtin" }],
];

/** What this device decided about a card, and the way to where that is changed. */
function below(node: BoardNode, desk: PipeDesk) {
  const { see, server, reading } = desk,
    { device, name, away, live } = wayOf(reading.values, see),
    say = (text: string) => h("p", { class: "dim small" }, text),
    act = (...buttons: (HTMLElement | undefined)[]) => h("div", { class: "actions" }, ...buttons),
    other = away?.computer ?? "";
  switch (node.type) {
    case "mic":
      return device?.attach && !live
        ? say("במכשיר הזה, מודל ששומע קול מקבל את ההקלטה עצמה, בלי תמלול.")
        : undefined;
    case "route":
      return act(
        toSettings(desk, "לבחור בעמוד ההגדרות"),
        server.envs.some((e) => e.id === other)
          ? button(`להכתבה של ${name}`, "computer", () => server.choose(other), { class: "b" })
          : undefined,
      );
    case "engine": {
      const words = reading.values[PROJECT_WORDS],
        n = isBuiltin(node.params) && Array.isArray(words) ? words.length : 0;
      return n || reading.warnings.some((w) => w.node === node.id)
        ? h(
            "div",
            {},
            n
              ? say(
                  `${n === 1 ? "מילה אחת שמורה" : `${count(n)} מילים שמורות`} במילון של המחשב הזה. עורכים אותו בעמוד ההגדרות.`,
                )
              : undefined,
            act(toSettings(desk)),
          )
        : undefined;
    }
    case "clean":
      return device?.cleanup === false ? act(toSettings(desk)) : undefined;
    case "check":
    case "correct":
      return h(
        "div",
        {},
        say(
          device?.corrects === "sound"
            ? "מה שמוכתב בטלפון נבדק ומתוקן במחשב שמקבל את הקול."
            : "הבדיקה והתיקון קורים במחשב של השיחה, גם כשהקול הולך למחשב אחר.",
        ),
        device?.correction === false ? act(toSettings(desk)) : undefined,
      );
    default:
      return undefined;
  }
}

export const dictation: Pipe = {
  id: "dictation",
  title: "הכתבה",
  note: "מהמיקרופון ועד הטקסט בהודעה",
  icon: "mic",
  about:
    "הדרך של מה שאומרים, מהמיקרופון ועד הטיוטה של ההודעה. מה שמשנים כאן נשמר במחשב. לאן הקול הולך, ואם מותר לשלוח טקסט למודל, בוחרים בכל מכשיר בעמוד ההגדרות שלו, וכאן רק רואים.",
  settings: "voice",
  sources: () => [{ from: "settings", paths: [...ENGINE_PATHS, MODEL, THRESHOLD, PROJECT_WORDS] }],
  topics: ["envs", "models", "voice.device", "voice.status", "magic.engine"],
  kit: (see) =>
    kitOf({
      groups: [
        ["voice", "מהקול למילים"],
        ["text", "הטקסט"],
        ["fix", "התיקון"],
      ],
      nodes: nodesOf(see),
      kinds: {
        [SOUND]: { name: "קול", color: "--audio" },
        [WORDS]: { name: "מילים", color: "--text" },
      },
    }),
  toGraph(values) {
    const graph: Graph = {
      nodes: WAY.filter((id) => id !== "other").map((id) => ({
        id,
        type: id,
        x: 0,
        y: 0,
        params: shownOn(BINDS, id, values),
      })),
      wires: [],
    };
    arrange(graph);
    return graph;
  },
  fromGraph(graph, base, see) {
    const values = readFrom(BINDS, graph, base);
    return { values, problems: [], warnings: warningsOf(values, see) };
  },
  settle(graph, node, key) {
    const to = node.type === "other" ? ["engine"] : key === "model" ? ["clean", "correct"] : [];
    for (const n of graph.nodes)
      if (to.includes(n.id)) n.params = { ...n.params, [key]: node.params[key] };
  },
  arrange,
  idle(node, desk) {
    const { values } = desk.reading,
      { elsewhere, unfixed, uncleaned, device } = wayOf(values, desk.see);
    switch (node.type) {
      case "route":
        return device?.route === "off" ? "כבוי במכשיר הזה" : undefined;
      case "engine":
        return elsewhere;
      case "other":
        return elsewhere ?? otherSays(values, desk.see).idle;
      case "clean":
        return uncleaned;
      case "check":
        return unfixed ?? (values[THRESHOLD] === 0 ? "בלי בדיקה, כל קטע נשלח לתיקון" : undefined);
      case "correct":
      case "update":
        return unfixed;
      default:
        return undefined;
    }
  },
  says(node, see, desk) {
    const { values } = desk.reading,
      { live, device } = wayOf(values, see);
    switch (node.type) {
      case "mic":
        return device?.attach && !live ? "מודל ששומע קול מקבל את ההקלטה" : "בתיבת ההודעה";
      case "route":
        return routeSays(values, see, desk.server.has("voice.device"));
      case "engine":
        return engineSays(values, see);
      case "other":
        return otherSays(values, see).does;
      case "draft":
        return live ? "מילה אחרי מילה, תוך כדי דיבור" : "בבת אחת, כשמסיימים לדבר";
      case "update":
        return "המילים מתחלפות, ואפשר להחזיר";
      default:
        return undefined;
    }
  },
  headline(values, see) {
    const { device, live } = wayOf(values, see);
    if (device?.route === "off") return "כבויה במכשיר הזה";
    return live ? "תוך כדי דיבור" : "אחרי שמסיימים";
  },
  presets: (desk) =>
    PRESETS.map(([title, note, params]) => ({
      title,
      note,
      graph: () => {
        const graph = structuredClone(desk.board.graph);
        for (const n of graph.nodes) if (n.id === "engine") n.params = { ...n.params, ...params };
        return graph;
      },
    })),
  below,
  tabs: [TRY],
  main: {
    label: "לנסות תיקון",
    icon: "play",
    offered: canTry,
    run: (desk) => desk.openTab(TRY.id),
  },
};
