import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { PORTABLE } from "@t3tools/sound-studio/chain";
import { sameCanvas } from "../bind.ts";
import {
  clean,
  defaults,
  freshId,
  kindOfStop,
  kitOf,
  wiresOf,
  type BoardNode,
  type Field,
  type Graph,
  type NodeDef,
  type Params,
  type Port,
} from "../board.ts";
import { button, h } from "../dom.ts";
import type { Pipe, PipeDesk, Values } from "../pipe.ts";
import { DEFS, GROUPS, KIT, NODES, VOICES } from "../registry.ts";
import type { See } from "../see.ts";
import type { Preset } from "../shell.ts";
import { FILE_TRIAL } from "./transcription-trial.ts";
import { CHOICE, assistantState, currentAssistant, pipelineName } from "./assistant-choice.ts";
import { voicesOf } from "./dictation-voices.ts";
import { personalVoice } from "../focus.ts";
import { personAction } from "./person-voice.ts";
import { speakersOf } from "./speakers.ts";

interface StoredVoicePipeline {
  readonly id: string;
  readonly name: string;
  readonly isDefault?: boolean;
  readonly readonly?: boolean;
  readonly graph: Graph;
}

const AUDIO_OUT: Port = { id: "out", kind: "audio", label: "שמע" },
  TEXT_IN: Port = { id: "in", kind: "text", label: "טקסט" },
  TEXT_OUT: Port = { id: "out", kind: "text", label: "טקסט" };

function voiceSelectFields(def: NodeDef, see: See, live: boolean): readonly Field[] {
  if (live && def.type === "mic") return [];
  const fields = def.fields.map((f): Field => {
    if (f.type !== "voice") return f;
    const kind = DEFS.get(def.type)?.voice ?? "person";
    return {
      id: f.id,
      label: f.label,
      hint: "קול שמור מאולפן הקול.",
      type: "select",
      value: "",
      options: () => [
        ["", kind === "word" ? "לבחור מילת הפעלה" : "בלי קול שמור"],
        ...voicesOf(see, kind),
      ],
    };
  });
  if (live && def.type === "keyword")
    fields.push({
      id: "hold",
      type: "range",
      label: "משך ההאזנה אחרי המילה",
      min: 1,
      max: 30,
      step: 1,
      unit: "שנ׳",
      value: 10,
    });
  return fields;
}

function voiceKitNodes(
  see: See,
  extras: readonly NodeDef[],
  includeMic: boolean,
): readonly NodeDef[] {
  const base = NODES.filter((d) => includeMic || d.type !== "mic").map((d) => ({
    ...d,
    fields: voiceSelectFields(d, see, includeMic),
    ...(includeMic && d.type === "mic" ? { single: true as const } : {}),
  }));
  return [...base, ...extras];
}

function buildGraphFromWay(
  kit: ReturnType<typeof kitOf>,
  way: readonly string[],
  cards: Readonly<Record<string, Params>> = {},
  who?: string,
): Graph {
  const wires = wiresOf(way);
  const ids = new Set(wires.flatMap((w) => [w.from, w.to]));
  const nodes: BoardNode[] = [...ids].map((id) => {
    const type = kindOfStop(id);
    const def = kit.defs.get(type);
    const needsWho = DEFS.get(type)?.voice === "person";
    return {
      id,
      type,
      x: 0,
      y: 0,
      params: {
        ...(def ? defaults(def) : {}),
        ...(needsWho && who ? { who } : {}),
        ...cards[id],
      },
    };
  });
  return { nodes, wires: [...wires] };
}

function storedList(values: Values | undefined, path: string): readonly StoredVoicePipeline[] {
  const raw = values?.[path];
  if (!Array.isArray(raw)) return [];
  return (raw as unknown as readonly StoredVoicePipeline[]).filter(
    (c) =>
      typeof c?.id === "string" &&
      typeof c.name === "string" &&
      Array.isArray(c.graph?.nodes) &&
      Array.isArray(c.graph?.wires),
  );
}

function makeVoiceRolePipe(config: {
  readonly id: "assistant" | "transcription";
  readonly title: string;
  readonly note: string;
  readonly about: string;
  readonly icon: string;
  readonly path: string;
  readonly defaultId: string;
  readonly defaultTitle: string;
  readonly includeMic: boolean;
  readonly extraNodes: readonly NodeDef[];
  readonly extraGroups: readonly (readonly [string, string])[];
  readonly templates: readonly {
    readonly id: string;
    readonly title: string;
    readonly note: string;
    readonly way: readonly string[];
    readonly cards?: Readonly<Record<string, Params>>;
  }[];
  readonly settings: string;
}): Pipe {
  const makeKit = (see: See) =>
    kitOf({
      groups: [...GROUPS, ...config.extraGroups],
      nodes: voiceKitNodes(see, config.extraNodes, config.includeMic),
      kinds: KIT.kinds,
      between: KIT.between!,
    });

  const live = config.id === "assistant";
  const template = (see: See, t: (typeof config.templates)[number]): Graph => {
    const who = personalVoice(voicesOf(see, "person"));
    const graph = buildGraphFromWay(makeKit(see), t.way, t.cards, who);
    if (!live) {
      const file = graph.nodes.find((n) => n.type === "file-source")!;
      file.params = { ...file.params, title: t.title };
    } else {
      const session = graph.nodes.find((n) => n.type === "assistant-session")!;
      session.params = { ...session.params, title: t.title };
      const word = graph.nodes.find((n) => n.type === "keyword");
      const words = voicesOf(see, "word");
      if (word && words.length === 1) word.params = { ...word.params, who: words[0]![0] };
    }
    return graph;
  };
  const defaultGraph = (see: See) => template(see, config.templates[0]!);

  const resolveItems = (values: Values | undefined): readonly StoredVoicePipeline[] =>
    storedList(values, config.path);

  const first = (items: readonly StoredVoicePipeline[]) =>
    (!live && items.find((i) => i.isDefault)?.id) || config.defaultId;

  const loadGraph = (items: readonly StoredVoicePipeline[], see: See, doc: string) => {
    const saved = items.find((item) => item.id === doc);
    const graph = saved ? structuredClone(saved.graph) : defaultGraph(see);
    if (live) {
      // Older templates used the event port for a gate. Cleaning first would discard the wire.
      const keywords = new Set(graph.nodes.filter((n) => n.type === "keyword").map((n) => n.id));
      graph.wires = graph.wires.map((w) =>
        keywords.has(w.from) && w.out === "out" && w.in === "gate" ? { ...w, out: "on" } : w,
      );
    } else {
      const source = graph.nodes.find((n) => n.type === "file-source");
      if (source)
        source.params = {
          ...source.params,
          title: saved?.name ?? source.params.title ?? config.defaultTitle,
          isDefault: first(items) === doc,
        };
      // Repair earlier Zoom templates before the unknown input is discarded.
      const attribution = new Set(
        graph.nodes.filter((n) => n.type === "who-said").map((n) => n.id),
      );
      graph.wires = graph.wires.map((w) =>
        attribution.has(w.to) && w.in === "who" ? { ...w, in: "speakers" } : w,
      );
    }
    return clean(makeKit(see), graph);
  };

  const presetsOf = (see: See): readonly Preset[] => {
    return config.templates.map((t) => ({
      id: t.id,
      title: t.title,
      note: t.note,
      graph: () => {
        const graph = template(see, t);
        const source = graph.nodes.find((n) => n.type === "file-source");
        if (source)
          source.params = {
            ...source.params,
            isDefault: first(resolveItems(see.base)) === see.doc,
          };
        return graph;
      },
    }));
  };

  const customNodeTypes = new Set(config.extraNodes.map((n) => n.type));

  return {
    id: config.id,
    title: config.title,
    note: config.note,
    icon: config.icon,
    about: config.about,
    settings: config.settings,
    voices: true,
    speakers: speakersOf,
    sources: (_doc, server) =>
      server.has("canvases") ? [{ from: "canvases", paths: [config.path] }] : [],
    topics: live ? ["assistant.active", "voice.device"] : ["models", "voice.device"],
    offers: (def) =>
      !live ||
      // A call refuses the card that writes said punctuation: it holds each phrase back.
      (PORTABLE.includes(def.type) && def.type !== "punctuate") ||
      def.type === "mic" ||
      def.type === "other-voices" ||
      customNodeTypes.has(def.type),
    kit: makeKit,
    docs: {
      title: `פייפליינים של ${config.title}`,
      list: (see, base) => {
        if (!base) return undefined;
        const items = resolveItems(base);
        const preferred = first(items);
        const canvases = items.some((item) => item.id === config.defaultId)
          ? items
          : [
              { id: config.defaultId, name: config.defaultTitle, graph: defaultGraph(see) },
              ...items,
            ];
        return canvases.map(({ id, name, graph }) => {
          const state = live
            ? assistantState(see, id, name, graph, base)
            : preferred === id
              ? "ברירת מחדל"
              : undefined;
          return {
            id,
            title: name,
            note: `${state ? state + " · " : ""}${graph.nodes.length} צמתים`,
          };
        });
      },
      first: (values) => first(resolveItems(values)),
      newId: () => `${config.id}-${freshId()}`,
      has: (values, id) =>
        id === config.defaultId || resolveItems(values).some((item) => item.id === id),
      without: (values, id) => {
        if (id === config.defaultId) return undefined;
        const items = resolveItems(values);
        if (!items.some((item) => item.id === id)) return undefined;
        return {
          ...values,
          [config.path]: items.filter((item) => item.id !== id) as unknown as Json,
        };
      },
      starts: config.templates.map((t) => ({
        id: t.id,
        title: t.title,
        note: t.note,
        graph: (see) => template(see, t),
      })),
    },
    toGraph: (values, see, doc) => loadGraph(resolveItems(values), see, doc),
    fromGraph(graph, base, see, doc) {
      if (!doc) return { values: base, problems: [], warnings: [] };
      const items = resolveItems(base);
      const isSystemDefault = doc === config.defaultId;
      const problems = [];
      if (!graph.nodes.length) {
        problems.push({ text: "הקנבס ריק. כדאי להוסיף לפחות מקור אחד ופלט." });
      }
      const existing = items.find((item) => item.id === doc);
      if ((existing || isSystemDefault) && sameCanvas(graph, loadGraph(items, see, doc)))
        return { values: base, problems, warnings: [] };
      const sources = graph.nodes.filter((n) => n.type === "file-source");
      if (!live && sources.length !== 1) problems.push({ text: "לתמלול נחוץ מקור קובץ אחד." });
      const source = sources[0];
      const title = source?.params.title;
      const name =
        (live
          ? pipelineName(graph)
          : typeof title === "string"
            ? title.trim().slice(0, 100)
            : "") ||
        existing?.name ||
        config.title;
      const markDefault = !live && source?.params.isDefault === true;
      if (source && isSystemDefault && !markDefault && first(items) === doc)
        problems.push({
          node: source.id,
          text: "כדי להחליף את ברירת המחדל, בחרו פייפליין אחר וסמנו אותו כברירת המחדל.",
        });
      const nextItem: StoredVoicePipeline = {
        id: doc,
        name,
        ...(markDefault ? { isDefault: true } : {}),
        graph,
      };
      const updated = items.map((item) => {
        if (item.id === doc) return nextItem;
        return markDefault && item.isDefault ? { ...item, isDefault: false } : item;
      });
      if (!existing) updated.push(nextItem);
      return {
        values: { ...base, [config.path]: updated as unknown as Json },
        problems,
        warnings: [],
      };
    },
    lacks: (node) =>
      !live && node.type === "transcript-summary"
        ? "הניסוי המקומי מציג את התמלול לפני הסיכום. לא נשלח טקסט למודל סיכום."
        : undefined,
    says(node, see) {
      if (live && node.type === "mic") return currentAssistant(see);
      if (live && node.type === "other-voices") return "הדיבור בערוץ הזה לא נשלח לאסיסטנט";
      if (node.type === "other-voices") {
        return "קולות של דוברים אחרים מוצגים כאן בנפרד";
      }
      if (node.type === "assistant-session") {
        return node.params.wakeMode === "keyword"
          ? "מופעל רק אחרי מילת הפעלה"
          : "מאזין ושולח לשיחת האסיסטנט הקולי";
      }
      if (node.type === "transcript-summary") {
        return String(node.params.ask || "סיכום פגישה, החלטות ומשימות המשך");
      }
      if (node.type === "transcript-out") {
        return node.params.format === "srt"
          ? "פלט כתוביות עם חותמות זמן (SRT)"
          : node.params.format === "plain"
            ? "טקסט נקי"
            : "תמלול מסודר לפי דוברים";
      }
      return undefined;
    },
    below(node, desk: PipeDesk) {
      if (live && node.type === "assistant-session")
        return button(CHOICE.title, "robot", () => desk.openTab(CHOICE.id), { class: "b main" });
      if (DEFS.get(node.type)?.voice) {
        return h(
          "div",
          { class: "actions" },
          personAction(desk.board, node, voicesOf(desk.see, "person")),
          button(
            "לקולות השמורים",
            "person",
            () => {
              void desk.shell.close();
              void desk.shell.open("sound", VOICES);
            },
            { class: "b" },
          ),
        );
      }
      return undefined;
    },
    headline(values, see) {
      if (live) return currentAssistant(see);
      const items = resolveItems(values);
      const active = items.find((i) => i.id === first(items));
      return active ? `ברירת מחדל: ${active.name}` : `ברירת מחדל: ${config.defaultTitle}`;
    },
    presets: ({ see }) => presetsOf(see),
    tabs: live ? [CHOICE, FILE_TRIAL] : [FILE_TRIAL],
    main: {
      label: live ? CHOICE.title : FILE_TRIAL.title,
      icon: "play",
      playWhileEditing: true,
      run: (desk: PipeDesk) => desk.openTab(live ? CHOICE.id : FILE_TRIAL.id),
    },
  };
}

const ASSISTANT_EXTRA: readonly NodeDef[] = [
  {
    type: "assistant-session",
    single: true,
    group: "assistant",
    title: "אסיסטנט קולי",
    hint: "יעד השיחה הקולית החיה (Live Assistant) שמקבל את הדיבור הנקי והמסונן.",
    icon: "robot",
    inputs: [{ ...TEXT_IN, takes: ["audio"], label: "טקסט או שמע" }],
    outputs: [TEXT_OUT],
    fields: [
      { id: "title", type: "text", label: "שם הפייפליין", value: "", placeholder: "אסיסטנט קולי" },
      {
        id: "wakeMode",
        label: "מצב פתיחה",
        type: "select",
        value: "direct",
        options: [
          ["direct", "ישיר (בלחיצה או קול שלי)"],
          ["keyword", "אחרי מילת הפעלה"],
        ],
      },
      {
        id: "provider",
        label: "ספק השיחה",
        type: "select",
        value: "",
        options: [
          ["", "לפי הגדרות השיחה"],
          ["gemini", "Gemini Live"],
          ["openai", "ChatGPT Live"],
        ],
      },
      {
        id: "instructions",
        label: "הנחיה קבועה לאסיסטנט",
        type: "area",
        value: "",
        placeholder: "למשל: לענות קצר וחד בעברית, ולבדוק בטרדים לפני פעולה",
      },
    ],
  },
  {
    type: "assistant-reply",
    single: true,
    group: "out",
    title: "תגובת קול / טקסט",
    hint: "משמיע את תשובת האסיסטנט או שולח אותה כטקסט לשיחה.",
    icon: "volume",
    inputs: [TEXT_IN],
    outputs: [],
    fields: [
      {
        id: "speak",
        label: "השמעה בקול",
        type: "toggle",
        value: true,
      },
    ],
  },
];

const TRANSCRIPTION_EXTRA: readonly NodeDef[] = [
  {
    type: "file-source",
    single: true,
    group: "source",
    title: "קובץ שמע / וידאו / Zoom",
    hint: "קלט של הקלטת פגישה, קובץ מוקלט או שיחת טלפון לתמלול.",
    icon: "file",
    inputs: [],
    outputs: [AUDIO_OUT],
    fields: [
      { id: "title", type: "text", label: "שם הפייפליין", value: "", placeholder: "תמלול קובץ" },
      { id: "isDefault", type: "toggle", label: "ברירת מחדל לתמלול בסטודיו", value: false },
      {
        id: "accept",
        label: "סוגי קבצים",
        type: "select",
        value: "all",
        options: [
          ["all", "שמע או וידאו נתמכים במכשיר"],
          ["audio", "שמע בלבד"],
          ["video", "וידאו + חילוץ פס קול"],
        ],
      },
    ],
  },
  {
    type: "transcript-summary",
    group: "text",
    title: "סיכום פגישה / הקלטה",
    hint: "הגדרות לסיכום עתידי. בניסוי מקומי מוצג התמלול בלבד.",
    icon: "wand",
    inputs: [TEXT_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "ask",
        label: "מה להפיק מהתמלול",
        type: "area",
        value: "כותרות קצרות, עיקרי הדברים, החלטות ומשימות פתוחות בעברית.",
        placeholder: "הוראות סיכום",
      },
      {
        id: "model",
        label: "מודל לסיכום",
        type: "model",
        none: "המודל המהיר של השרת",
        value: null,
      },
    ],
  },
  {
    type: "transcript-out",
    group: "out",
    title: "פלט תמלול",
    hint: "פורמט התמלול שמופיע בתום הניסוי המקומי.",
    icon: "page",
    inputs: [TEXT_IN],
    outputs: [],
    fields: [
      {
        id: "format",
        label: "פורמט פלט",
        type: "select",
        value: "markdown",
        options: [
          ["markdown", "טקסט מסודר לפי דוברים (Markdown)"],
          ["srt", "כתוביות עם זמנים (SRT)"],
          ["plain", "טקסט נקי"],
        ],
      },
      {
        id: "timestamps",
        label: "לכלול חותמות זמן",
        type: "toggle",
        value: true,
      },
    ],
  },
];

export const assistant: Pipe = makeVoiceRolePipe({
  id: "assistant",
  title: "אסיסטנט קולי",
  note: "פייפליין המיקרופון והקול של האסיסטנט",
  about:
    "הגדרת הפייפליין שעובר מהמיקרופון אל האסיסטנט הקולי: ניקוי רעשים, סינון קול ב־NPU, מילת הפעלה והחזרת תשובה.",
  icon: "robot",
  path: "named.assistant",
  defaultId: "assistant-default-npu",
  defaultTitle: "אסיסטנט · סינון קול NPU",
  includeMic: true,
  extraNodes: ASSISTANT_EXTRA,
  extraGroups: [["assistant", "אסיסטנט קולי"]],
  settings: "voice",
  templates: [
    {
      id: "npu-voice",
      title: "אסיסטנט · סינון קול NPU",
      note: "מעביר לאסיסטנט רק את הקול שלך דרך GTCRN + טביעת קול NPU",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
        voiceprint: { model: "spk-base", threshold: 0.46, span: 1.5, verify: true },
        vad: { level: 0.45, hang: 0.2 },
        logic: { mode: "and" },
        "gate-audio": { before: 0, invert: false },
      },
      way: [
        "mic > gtcrn > gate-audio > zipformer > assistant-session > assistant-reply",
        "gtcrn > vad > a/logic",
        "gtcrn > voiceprint > b/logic",
        "logic > gate/gate-audio",
      ],
    },
    {
      id: "wake-word",
      title: "אסיסטנט · מילת הפעלה",
      note: "נפתח רק כשנאמרת מילת ההפעלה השמורה",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
        "gate-audio": { before: 0, invert: false },
        "assistant-session": { wakeMode: "keyword" },
      },
      way: [
        "mic > gtcrn > gate-audio > zipformer > assistant-session > assistant-reply",
        "gtcrn > keyword.on > gate/gate-audio",
      ],
    },
    {
      id: "open-others",
      title: "אסיסטנט · פתוח + קולות אחרים",
      note: "מעביר את התמלול של הקול שלך לאסיסטנט ומפריד קולות אחרים",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
        voiceprint: { model: "spk-base", threshold: 0.45, span: 1.5, verify: false },
        "gate-text": { before: 0.2, invert: false },
        "gate-text-2": { before: 0.2, invert: true },
      },
      way: [
        "mic > gtcrn > zipformer > gate-text > assistant-session > assistant-reply",
        "zipformer > gate-text-2 > other-voices",
        "gtcrn > voiceprint > gate/gate-text",
        "voiceprint > gate/gate-text-2",
      ],
    },
    {
      id: "denoise",
      title: "אסיסטנט · ניקוי רעשים בלבד",
      note: "ללא זיהוי דובר. השמע של כל הדוברים נשלח לספק אחרי ניקוי רעשים.",
      cards: { gtcrn: { adaptive: true, strength: 1 } },
      way: ["mic > gtcrn > assistant-session > assistant-reply"],
    },
  ],
});

export const transcription: Pipe = makeVoiceRolePipe({
  id: "transcription",
  title: "תמלול קבצים והקלטות",
  note: "ניסוי תמלול מקומי של הדקה הראשונה בקובץ שמע או וידאו",
  about:
    "הפייפליין לתמלול קבצים, הקלטות Zoom ושיחות. בכרטיס הקובץ בוחרים שם וברירת מחדל לפתיחת תמלול בסטודיו.",
  icon: "file",
  path: "named.transcription",
  defaultId: "transcription-default-zoom",
  defaultTitle: "תמלול Zoom ושיחות",
  includeMic: false,
  extraNodes: TRANSCRIPTION_EXTRA,
  extraGroups: [],
  settings: "voice",
  templates: [
    {
      id: "zoom",
      title: "תמלול Zoom ושיחות",
      note: "DPDFNet + הפרדת דוברים + Whisper Turbo + שיוך דובר + סיכום",
      cards: {
        whisper: { lang: "he" },
      },
      way: [
        "file-source > dpdfnet > whisper > who-said > transcript-summary > transcript-out",
        "dpdfnet > diarize > speakers/who-said",
      ],
    },
    {
      id: "fast-hebrew",
      title: "תמלול מהיר בעברית (Zipformer)",
      note: "ניקוי רעש קל ב־NPU ותמלול מהיר בעברית",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
      },
      way: ["file-source > gtcrn > zipformer > transcript-out"],
    },
    {
      id: "two-speakers",
      title: "תמלול דו־דוברי (אני + קולות אחרים)",
      note: "מפצל בין הדובר הראשי לשאר המשתתפים בהקלטה",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
        voiceprint: { model: "spk-base", threshold: 0.45, span: 1.5, verify: false },
        "gate-audio": { before: 0.25, invert: false },
        "gate-audio-2": { before: 0.25, invert: true },
        whisper: { lang: "he" },
        "whisper-2": { lang: "he" },
      },
      way: [
        "file-source > gtcrn > gate-audio > whisper > transcript-out",
        "gtcrn > gate-audio-2 > whisper-2 > other-voices",
        "gtcrn > voiceprint > gate/gate-audio",
        "voiceprint > gate/gate-audio-2",
      ],
    },
    {
      id: "tinyasr-hebrew",
      title: "תמלול בעברית (TinyASR)",
      note: "המודל החדש של טלגרם, עם פיסוק",
      way: ["file-source > tinyasr > transcript-out"],
    },
  ],
});
