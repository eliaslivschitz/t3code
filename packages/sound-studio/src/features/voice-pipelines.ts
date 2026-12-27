import type { Json } from "@t3tools/client-runtime/studio/protocol";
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
import { voicesOf } from "./dictation-voices.ts";
import { personalVoice } from "../focus.ts";
import { personAction } from "./person-voice.ts";

interface StoredVoicePipeline {
  readonly id: string;
  readonly name: string;
  readonly isDefault?: boolean;
  readonly readonly?: boolean;
  readonly graph: Graph;
}

const AUDIO_IN: Port = { id: "in", kind: "audio", label: "שמע" },
  AUDIO_OUT: Port = { id: "out", kind: "audio", label: "שמע" },
  TEXT_IN: Port = { id: "in", kind: "text", label: "טקסט" },
  TEXT_OUT: Port = { id: "out", kind: "text", label: "טקסט" };

function voiceSelectFields(def: NodeDef, see: See): readonly Field[] {
  return def.fields.map((f): Field => {
    if (f.type !== "voice") return f;
    const kind = DEFS.get(def.type)?.voice ?? "person";
    return {
      id: f.id,
      label: f.label,
      hint: "קול שמור מאולפן הקול.",
      type: "select",
      value: "",
      options: () => [["", "בלי קול שמור"], ...voicesOf(see, kind)],
    };
  });
}

function voiceKitNodes(
  see: See,
  extras: readonly NodeDef[],
  includeMic: boolean,
): readonly NodeDef[] {
  const base = NODES.filter((d) => includeMic || d.type !== "mic").map((d) => ({
    ...d,
    fields: voiceSelectFields(d, see),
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
  readonly defaultNote: string;
  readonly includeMic: boolean;
  readonly extraNodes: readonly NodeDef[];
  readonly extraGroups: readonly (readonly [string, string])[];
  readonly templates: readonly {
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

  const defaultGraph = (see: See): Graph => {
    const first = config.templates[0]!;
    const who = personalVoice(voicesOf(see, "person"));
    return buildGraphFromWay(makeKit(see), first.way, first.cards, who);
  };

  const resolveItems = (values: Values | undefined): readonly StoredVoicePipeline[] =>
    storedList(values, config.path);

  const hasCustomDefault = (items: readonly StoredVoicePipeline[]) =>
    items.some((item) => item.isDefault === true);

  const presetsOf = (see: See): readonly Preset[] => {
    const kit = makeKit(see);
    const who = personalVoice(voicesOf(see, "person"));
    return config.templates.map((t) => ({
      title: t.title,
      note: t.note,
      graph: () => buildGraphFromWay(kit, t.way, t.cards, who),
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
    sources: (_doc, server) =>
      server.has("canvases") ? [{ from: "canvases", paths: [config.path] }] : [],
    topics: ["models", "voice.device"],
    kit: makeKit,
    docs: {
      title: `פייפליינים של ${config.title}`,
      list: (_see, base) => {
        if (!base) return undefined;
        const items = resolveItems(base);
        const defaultBuiltIn = !hasCustomDefault(items);
        return [
          {
            id: config.defaultId,
            title: config.defaultTitle,
            note: `${defaultBuiltIn ? "ברירת מחדל · " : ""}תבנית מערכת לקריאה בלבד · ${config.defaultNote}`,
          },
          ...items.map((item) => ({
            id: item.id,
            title: item.name,
            note: `${item.isDefault ? "ברירת מחדל · " : ""}${item.graph.nodes.length} צמתים`,
          })),
        ];
      },
      first: (values) => {
        const items = resolveItems(values);
        return items.find((i) => i.isDefault)?.id ?? config.defaultId;
      },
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
        title: t.title,
        note: t.note,
        graph: (see) => {
          const who = personalVoice(voicesOf(see, "person"));
          return buildGraphFromWay(makeKit(see), t.way, t.cards, who);
        },
      })),
    },
    toGraph(values, see, doc) {
      if (!doc || doc === config.defaultId) return defaultGraph(see);
      const saved = resolveItems(values).find((item) => item.id === doc)?.graph;
      return saved ? clean(makeKit(see), structuredClone(saved)) : defaultGraph(see);
    },
    fromGraph(graph, base, _see, doc) {
      if (!doc) return { values: base, problems: [], warnings: [] };
      const items = resolveItems(base);
      const isSystemDefault = doc === config.defaultId;
      const problems = [];
      if (!graph.nodes.length) {
        problems.push({ text: "הקנבס ריק. כדאי להוסיף לפחות מקור אחד ופלט." });
      }
      const metaNode = graph.nodes.find((n) => n.type === "pipeline-meta");
      const targetId = isSystemDefault ? `${config.id}-${freshId()}` : doc;
      const existing = items.find((item) => item.id === doc);
      const name =
        typeof metaNode?.params.title === "string" && metaNode.params.title.trim()
          ? metaNode.params.title.trim()
          : (existing?.name ?? `${config.title} מותאם`);
      const markDefault = metaNode?.params.isDefault === true || existing?.isDefault === true;
      const nextItem: StoredVoicePipeline = {
        id: targetId,
        name,
        ...(markDefault ? { isDefault: true } : {}),
        graph,
      };
      const updated = (existing
        ? items.map((item) =>
            item.id === targetId ? nextItem : markDefault ? { ...item, isDefault: false } : item,
          )
        : [
            ...(markDefault ? items.map((item) => ({ ...item, isDefault: false })) : items),
            nextItem,
          ]) as unknown as Json;
      return {
        values: { ...base, [config.path]: updated },
        problems,
        warnings: [],
      };
    },
    lacks: (node) =>
      customNodeTypes.has(node.type)
        ? "שלב תכנון/ברירת מחדל. שמור וזמין גם לסוכנים דרך t3_studio"
        : undefined,
    says(node) {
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
          : "תמלול מסודר לפי דוברים (זמין לסוכנים)";
      }
      return undefined;
    },
    below(node, desk: PipeDesk) {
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
    headline(values) {
      const items = resolveItems(values);
      const active = items.find((i) => i.isDefault);
      return active ? `ברירת מחדל: ${active.name}` : `ברירת מחדל: ${config.defaultTitle}`;
    },
    presets: ({ see }) => presetsOf(see),
    tabs: [],
  };
}

const ASSISTANT_EXTRA: readonly NodeDef[] = [
  {
    type: "assistant-session",
    group: "assistant",
    title: "אסיסטנט קולי",
    hint: "יעד השיחה הקולית החיה (Live Assistant) שמקבל את הדיבור הנקי והמסונן.",
    icon: "robot",
    inputs: [TEXT_IN, AUDIO_IN],
    outputs: [TEXT_OUT],
    fields: [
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
        id: "model",
        label: "מודל אסיסטנט",
        type: "model",
        none: "ברירת המחדל של השיחה הקולית",
        value: null,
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
    group: "source",
    title: "קובץ שמע / וידאו / Zoom",
    hint: "קלט של הקלטת פגישה, קובץ מוקלט או שיחת טלפון לתמלול.",
    icon: "file",
    inputs: [],
    outputs: [AUDIO_OUT],
    fields: [
      {
        id: "accept",
        label: "סוגי קבצים",
        type: "select",
        value: "all",
        options: [
          ["all", "שמע ווידאו (m4a, mp3, wav, mp4, zoom)"],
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
    hint: "מייצר סיכום מובנה, החלטות ומשימות המשך מתוך התמלול.",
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
    title: "פלט תמלול (ברירת מחדל לסוכנים)",
    hint: "פלט התמלול הסופי שסוכן יכול להשתמש בו כשמבקשים ממנו לתמלל קובץ.",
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
  defaultNote: "ניקוי רעש וזיהוי הקול שלך ב־NPU לפני שיחה עם האסיסטנט",
  includeMic: true,
  extraNodes: ASSISTANT_EXTRA,
  extraGroups: [["assistant", "אסיסטנט קולי"]],
  settings: "voice",
  templates: [
    {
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
      title: "אסיסטנט · מילת הפעלה",
      note: "נפתח רק כשנאמרת מילת ההפעלה השמורה",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
        "gate-audio": { before: 0.2, invert: false },
        "assistant-session": { wakeMode: "keyword" },
      },
      way: [
        "mic > gtcrn > gate-audio > zipformer > assistant-session > assistant-reply",
        "gtcrn > keyword > gate/gate-audio",
      ],
    },
    {
      title: "אסיסטנט · פתוח + קולות אחרים",
      note: "מעביר את הקול שלך לאסיסטנט ומציג קולות אחרים בנפרד",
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
  ],
});

export const transcription: Pipe = makeVoiceRolePipe({
  id: "transcription",
  title: "תמלול קבצים והקלטות",
  note: "פייפליין ברירת המחדל לתמלול Zoom, שיחות והקלטות",
  about:
    "הפייפליין לתמלול קבצים, הקלטות Zoom ושיחות. הפייפליין שמסומן כברירת מחדל משמש גם סוכנים כשמבקשים מהם לתמלל הקלטה.",
  icon: "file",
  path: "named.transcription",
  defaultId: "transcription-default-zoom",
  defaultTitle: "תמלול Zoom ושיחות · ברירת מחדל",
  defaultNote: "ניקוי רעשים, הפרדת דוברים, Whisper Turbo וסיכום",
  includeMic: false,
  extraNodes: TRANSCRIPTION_EXTRA,
  extraGroups: [],
  settings: "voice",
  templates: [
    {
      title: "תמלול Zoom ושיחות · ברירת מחדל",
      note: "DPDFNet + הפרדת דוברים + Whisper Turbo + שיוך דובר + סיכום",
      cards: {
        whisper: { lang: "he" },
      },
      way: [
        "file-source > dpdfnet > whisper > who-said > transcript-summary > transcript-out",
        "dpdfnet > diarize > who/who-said",
      ],
    },
    {
      title: "תמלול מהיר בעברית (Zipformer)",
      note: "ניקוי רעש קל ב־NPU ותמלול מהיר בעברית",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
      },
      way: ["file-source > gtcrn > zipformer > transcript-out"],
    },
    {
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
  ],
});
