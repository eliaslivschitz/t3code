import type { Json } from "@t3tools/client-runtime/studio/protocol";
import type { MagicComposerFlow } from "@t3tools/contracts/magicComposer";
import { bind, optional, readFrom, shownOn } from "../bind.ts";
import {
  COLUMN,
  kitOf,
  type BoardNode,
  type Field,
  type Graph,
  type NodeDef,
  type Params,
  type Port,
} from "../board.ts";
import { button, complain, h } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Note, Pipe, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import { HISTORY, isUsed, mayManage, memoryOf, modePath, SERVICES, some } from "./memory-runs.ts";

const POWER = "enableContinuityMemory",
  MODEL = "continuityMemoryExtractionModelSelection",
  /** Magic Composer runs when one of these is on. Read only here. */
  COMPOSER = ["magicComposer.enabled", "magicComposer.newThreadEnabled"],
  /** The way that the owner drew for it, if there is one. Read only here too. */
  DRAWN = "magicComposer.flow";
const usesMemory = ({ nodes, wires }: MagicComposerFlow) =>
  nodes.some(({ id, type }) => type === "memory" && wires.some(({ from }) => from === id));

const KINDS = [
    ["preference", "העדפות"],
    ["decision", "החלטות"],
    ["note", "דברים שכדאי לדעת"],
  ] as const,
  WHEN = [
    ["every", "בכל הודעה"],
    ["first", "רק בהודעה הראשונה של שיחה"],
    ["never", "אף פעם"],
  ] as const;
const SAID = "said",
  FACT = "fact",
  ASK = "ask",
  FOUND = "found";
const into = (id: string, kind: string, label: string, more: Partial<Port> = {}): Port => ({
    id,
    kind,
    label,
    fixed: true,
    ...more,
  }),
  out = (id: string, kind: string, label: string): Port => ({ id, kind, label });

const step = (def: Omit<NodeDef, "fixed" | "single">): NodeDef => ({
    ...def,
    fixed: true,
    single: true,
  }),
  /** One setting stands behind both starts, so both show it and move together. */
  start = ({
    more = [],
    ...def
  }: Pick<NodeDef, "type" | "group" | "title" | "hint" | "icon" | "outputs" | "main"> & {
    readonly more?: readonly Field[];
  }) =>
    step({
      ...def,
      inputs: [],
      power: "on",
      fields: [
        {
          id: "on",
          type: "toggle",
          label: "הזיכרון פועל",
          hint: "מתג אחד לכל הזיכרון. כשהוא כבוי לא נשמר כלום ולא חוזר כלום. מה שכבר שמור נשאר.",
          value: false,
        },
        ...more,
      ],
    }),
  service = (def: Pick<NodeDef, "type" | "title" | "hint" | "main">) =>
    step({
      ...def,
      group: "keep",
      icon: "copy",
      inputs: [into("find", ASK, "לחפש"), into("copy", FACT, "עותק")],
      outputs: [out("found", FOUND, "מה שנמצא")],
      fields: [
        {
          id: "use",
          type: "select",
          label: "מתי להשתמש בו",
          hint: 'הבחירה משותפת: היא קובעת גם מתי סוכנים מקבלים את השירות ככלי. לזיכרון עצמו אין הבדל בין "תמיד" לבין "רק כשצריך". כשהשירות כבוי, עותקים חדשים מחכים כאן עד שיופעל.',
          value: "off",
          options: [
            ["always", "תמיד"],
            ["on-demand", "רק כשצריך"],
            ["off", "כבוי"],
          ],
          when: (p) => p.use !== null,
        },
      ],
    });

const NODES: readonly NodeDef[] = [
  start({
    type: "message",
    main: true,
    group: "remember",
    title: "הודעה שלך",
    hint: "רק מה שנכתב או הוכתב באפליקציה. לא הודעות של סוכנים, של אורחים ושל משימות מתוזמנות, לא פקודות, ולא הודעה ארוכה מאוד (בערך 4,000 אותיות).",
    icon: "chat",
    outputs: [out("text", SAID, "ההודעה")],
  }),
  step({
    type: "pick",
    main: true,
    group: "remember",
    title: "מה שווה לזכור",
    hint: "מודל מוציא מההודעה מה שכדאי לזכור, וגם מתקן או מבטל מה שכבר שמור. הוא מקבל את כל ההודעה ועד 40 מהדברים האחרונים ששמורים.",
    icon: "robot",
    inputs: [into("text", SAID, "ההודעה")],
    outputs: [out("fact", FACT, "מה לזכור")],
    power: "on",
    fields: [
      {
        id: "on",
        type: "toggle",
        label: "לבחור לבד מכל הודעה",
        hint: "כשזה כבוי ההודעות לא נשלחות למודל שבוחר, ונשמר רק מה שסוכנים שומרים.",
        value: true,
      },
      {
        id: "kinds",
        type: "many",
        label: "מה לשמור",
        hint: "תיקון או ביטול של דבר שכבר שמור עובד תמיד.",
        options: KINDS,
        value: KINDS.map(([kind]) => kind),
      },
      {
        id: "never",
        type: "area",
        label: "מה לא לשמור אף פעם",
        hint: "נמסר למודל שבוחר, במילים האלה. סוכנים ששומרים בעצמם לא רואים את זה.",
        value: "",
        placeholder: "שום דבר על כסף או על בריאות",
      },
      {
        id: "model",
        type: "model",
        label: "המודל שבוחר",
        hint: "בלי בחירה, נבחר מודל פשוט מהספק שנשארה בו הכי הרבה מכסה. אם מודל נכשל, אותו דבר נשלח לעד שני מודלים אחרים, גם של ספקים אחרים.",
        none: "בחירה אוטומטית",
        answers: true,
        value: null,
      },
    ],
  }),
  step({
    type: "kept",
    main: true,
    group: "keep",
    title: "נשמר כאן במחשב",
    hint: "הגרסה הזאת קובעת. מה שנאמר אחר כך מחליף את מה שנאמר קודם, ומה שביקשו לשכוח כבר לא חוזר.",
    icon: "computer",
    inputs: [into("find", ASK, "לחפש"), into("fact", FACT, "לשמור")],
    outputs: [out("found", FOUND, "מה שנמצא"), out("copy", FACT, "עותק")],
    fields: [
      {
        id: "agents",
        type: "toggle",
        label: "גם סוכנים יכולים לשמור ולבטל",
        hint: "כשזה כבוי, סוכן שמנסה לשמור מקבל סירוב ומספר מה רצה לשמור.",
        value: true,
      },
    ],
  }),
  service({
    type: "honcho",
    main: true,
    title: "עותק בהונצ'ו",
    hint: "מקבל כל דבר שנשמר, ובכל חיפוש גם את תחילת ההודעה. מה שביקשו לשכוח לא חוזר משם, אבל העותק עצמו נשאר.",
  }),
  service({
    type: "lobu",
    title: "עותק בלובו",
    hint: "מקבל כל דבר שנשמר, ובכל חיפוש גם את תחילת ההודעה. תיקון מחליף שם את הגרסה הקודמת.",
  }),
  start({
    type: "ask",
    group: "back",
    title: "לפני כל תשובה",
    hint: "גם בהודעה של סוכן או של משימה מתוזמנת. לא בשיחה שיש בה אורח.",
    icon: "quote",
    outputs: [out("text", SAID, "ההודעה")],
    more: [
      {
        id: "when",
        type: "select",
        label: "מתי מחפשים",
        hint: "אם מחפשים רק בתחילת השיחה, מה שנשמר אחר כך לא מגיע אליה, ובשיחה ארוכה מאוד גם מה שנמצא יכול להישכח.",
        options: WHEN,
        value: "every",
      },
    ],
  }),
  step({
    type: "search",
    group: "back",
    title: "מה מחפשים",
    hint: "תחילת ההודעה נשלחת גם להונצ'ו וללובו, כשהם פועלים. פקודה מחפשת לפי שם השיחה.",
    icon: "search",
    inputs: [into("text", SAID, "ההודעה")],
    outputs: [out("find", ASK, "לחפש")],
    fields: [
      {
        id: "services",
        type: "range",
        label: "כמה זמן לחכות להונצ'ו וללובו",
        hint: "ההודעה יוצאת אחרי שהם עונים, או אחרי הזמן הזה. מה שנשמר כאן במחשב נמצא מיד.",
        min: 0.5,
        max: 15,
        step: 0.5,
        unit: "שניות",
        value: 4.5,
      },
      {
        id: "saving",
        type: "range",
        label: "כמה זמן לחכות למה שעוד נשמר",
        hint: "כשנשלחת הודעה מיד אחרי הודעה אחרת, והמודל שבוחר עוד לא סיים איתה.",
        min: 0.5,
        max: 15,
        step: 0.5,
        unit: "שניות",
        value: 2,
      },
    ],
  }),
  step({
    type: "join",
    main: true,
    group: "back",
    title: "נכנס לשיחה",
    hint: "מה שנמצא בכל המקומות מתאחד בלי כפילויות, ונשלח יחד עם ההודעה למודל של השיחה. העדפות נכנסות ראשונות, והכול יחד הוא לא יותר מכמה שורות.",
    icon: "merge",
    inputs: [into("found", FOUND, "מה שנמצא", { many: true })],
    outputs: [out("found", FOUND, "מה שנמצא")],
    fields: [
      {
        id: "most",
        type: "number",
        label: "כמה דברים, לכל היותר",
        unset: "כמה שנכנס",
        min: 1,
        max: 20,
        value: 5,
      },
    ],
  }),
  step({
    type: "composer",
    group: "back",
    title: "Magic Composer",
    hint: "אותו חיפוש רץ גם כשבוחרים לאן לשלוח הודעה. זה אותו מתג שבקנבס של Magic Composer.",
    icon: "wand",
    inputs: [into("found", FOUND, "מה שנמצא")],
    outputs: [],
    power: "on",
    fields: [
      {
        id: "on",
        type: "toggle",
        label: "להשתמש בזיכרון",
        value: true,
        when: ({ way }) => way === null,
      },
    ],
  }),
];
const STARTS = ["message", "ask"];

const KIND_IDS = KINDS.map(([kind]) => kind),
  CHOICES: readonly (readonly [node: string, field: string, name: string, usual: Json])[] = [
    ["pick", "on", "fromMessages", true],
    ["pick", "kinds", "kinds", KIND_IDS],
    ["pick", "never", "never", ""],
    ["kept", "agents", "agentsMayWrite", true],
    ["ask", "when", "recall", "every"],
    ["search", "services", "waitForServicesSeconds", 4.5],
    ["search", "saving", "waitForSavingSeconds", 2],
    ["join", "most", "maxItems", null],
  ],
  FROM_MESSAGES = "continuityMemory.fromMessages",
  RECALL = "continuityMemory.recall";

const BINDS = [
  ...STARTS.map((id) => bind(id, "on", POWER, (saved) => saved === true)),
  bind("pick", "model", MODEL),
  ...CHOICES.map(([node, field, name, usual]) =>
    bind(node, field, `continuityMemory.${name}`, (saved) => saved ?? usual),
  ),
  ...SERVICES.map(([id]) => bind(id, "use", modePath(id))),
  optional("composer", "on", "magicComposer.useMemory", true),
  // A way that the owner drew has a card of its own for the memory, and this switch has no say in it.
  bind(
    "composer",
    "way",
    DRAWN,
    (saved) => (saved === null ? null : usesMemory(saved as unknown as MagicComposerFlow)),
    (_, saved) => saved,
  ),
];

/** Where a card stands before the first tidying: it only decides who is left of whom. */
const COLUMNS: Readonly<Record<string, number>> = {
  ask: -1,
  search: -1,
  lobu: -1,
  composer: -1,
};
const wire = (from: string, port: string, to: string, input: string) => ({
    from,
    out: port,
    to,
    in: input,
  }),
  WIRES = [
    wire("message", "text", "pick", "text"),
    wire("pick", "fact", "kept", "fact"),
    wire("ask", "text", "search", "text"),
    wire("search", "find", "kept", "find"),
    wire("kept", "found", "join", "found"),
    ...SERVICES.flatMap(([id]) => [
      wire("kept", "copy", id, "copy"),
      wire("search", "find", id, "find"),
      wire(id, "found", "join", "found"),
    ]),
    wire("join", "found", "composer", "found"),
  ];

/** Where the words go that a service gets: a word for its card, and the whole of it. */
const PLACES = {
  inside: (at: string) => [at, `לפי הכתובת שלו, השירות רץ ${at}.`],
  outside: () => ["מחוץ למחשב", "השירות רץ במקום אחר, ומה שנשלח אליו יוצא מהמחשב."],
  program: (at: string) => [
    `תוכנה ${at}`,
    `השירות הוא תוכנה שרצה ${at}. מכאן אי אפשר לדעת אם היא שולחת הלאה.`,
  ],
} as const;
type ServiceId = (typeof SERVICES)[number][0];
const isService = (type: string): type is ServiceId => SERVICES.some(([id]) => id === type);

/** What is wrong with the model that picks. */
function modelTrouble(values: Values, see: See) {
  const chosen = (values[MODEL] ?? null) as unknown as Chosen | null,
    providers = see.get("models"),
    last = memoryOf(see)?.events.find((e) => e.kind === "extract");
  if (last?.status === "error") return "בפעם האחרונה הבחירה נכשלה, ולא נשמר כלום";
  const provider = providers?.find((p) => p.id === chosen?.instanceId);
  // One that is reached by its own address is not in the list of providers, and may work well.
  if (!providers || (chosen && !provider)) return undefined;
  if (!providers.some((p) => p.ready && p.models.some((m) => m.answers)))
    return `לא נמצא ${see.at} מודל שיכול לענות, אז לא יהיה מי שיבחר`;
  return provider &&
    !(provider.ready && provider.models.find((m) => m.slug === chosen?.model)?.answers !== false)
    ? "המודל שנבחר לא זמין עכשיו, אז ההודעה נשלחת למודל אחר"
    : undefined;
}
function warningsOf(values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    state = memoryOf(see),
    asked = state?.events.find((e) => e.kind === "recall");
  if (values[POWER] !== true)
    out.push({ node: "message", text: "הזיכרון כבוי. לא נשמר כלום ולא חוזר כלום" });
  else {
    const trouble = values[FROM_MESSAGES] === false ? undefined : modelTrouble(values, see);
    if (trouble) out.push({ node: "pick", text: trouble });
    if (values[FROM_MESSAGES] === false && values["continuityMemory.agentsMayWrite"] === false)
      out.push({ node: "kept", text: "אין מי שישמור, אז לא ייכנס לכאן שום דבר חדש" });
    for (const [node, name] of SERVICES) {
      if (values[modePath(node)] === null)
        out.push({ node, text: `${name} לא מוגדר ${see.at}. מוסיפים אותו בעמוד של שרתי MCP` });
      if (!isUsed(values, node)) continue;
      if (asked?.failedBackends.includes(node))
        out.push({ node, text: `${name} לא ענה בחיפוש האחרון` });
      const failed = state?.copies[node].failed;
      if (failed)
        out.push({
          node,
          text: `${some(failed, "עדכון אחד לא הגיע", " עדכונים לא הגיעו")} ל${name}. הזיכרון עצמו שמור`,
        });
    }
  }
  if (mayManage(see) === false)
    for (const [node, name] of SERVICES)
      out.push({ node, text: `לחיבור הזה אין הרשאה לשנות את ${name}` });
  return out;
}

interface Way {
  readonly title: string;
  readonly note: string;
  readonly on: boolean;
  /** Whether both services keep a copy. Without it, they stay as they are. */
  readonly copies?: boolean;
  readonly cards: Readonly<Record<string, Params>>;
}
const USUAL: Way["cards"] = {
    pick: { on: true, kinds: KIND_IDS },
    kept: { agents: true },
    ask: { when: "every" },
    search: { services: 4.5, saving: 2 },
    join: { most: null },
  },
  WAYS: readonly Way[] = [
    {
      title: "הכול פועל",
      note: "נשמר מכל הודעה, עם עותק בשני השירותים, וחוזר בכל הודעה",
      on: true,
      copies: true,
      cards: USUAL,
    },
    {
      title: "בלי הונצ'ו ובלי לובו",
      note: "נשמר רק כאן. גם סוכנים לא יקבלו את שני השירותים",
      on: true,
      copies: false,
      cards: USUAL,
    },
    {
      title: "רק כשמבקשים",
      note: "ההודעות לא נשלחות למודל שבוחר. נשמר רק מה שסוכן שומר",
      on: true,
      cards: { ...USUAL, pick: { on: false, kinds: KIND_IDS } },
    },
    {
      title: "קל ומהיר",
      note: "חוזר רק בתחילת שיחה, עד חמישה דברים, כמעט בלי לחכות",
      on: true,
      cards: {
        ...USUAL,
        ask: { when: "first" },
        search: { services: 1, saving: 0.5 },
        join: { most: 5 },
      },
    },
    {
      title: "הפסקה",
      note: "לא נשמר כלום ולא חוזר כלום. מה שכבר שמור נשאר",
      on: false,
      cards: {},
    },
  ];

export const memory: Pipe = {
  id: "memory",
  title: "זיכרון",
  note: "מה נזכר מהודעות, ומתי זה חוזר",
  icon: "memory",
  about:
    "T3 Code שומר דברים שכדאי לזכור מהודעות שלך, ומחזיר אותם לשיחות הבאות. לאן המילים נשלחות: כל הודעה שלך נשלחת גם למודל שבוחר מה לזכור, אלא אם הוא כבוי. מה שנשמר, ותחילת כל הודעה, נשלחים להונצ'ו וללובו כשהם פועלים. מה שנמצא נשלח למודל של השיחה.",
  settings: "memory",
  code: "apps/server/src/continuityMemory",
  sources: () => [
    {
      from: "settings",
      paths: [
        POWER,
        MODEL,
        "magicComposer.useMemory",
        DRAWN,
        ...CHOICES.map(([, , name]) => `continuityMemory.${name}`),
        ...COMPOSER,
      ],
    },
    { from: "memory", paths: SERVICES.map(([id]) => modePath(id)) },
  ],
  topics: ["models", "memory.places"],
  each: ["memory.state"],
  kit: () =>
    kitOf({
      groups: [
        ["remember", "איך משהו נשמר"],
        ["keep", "איפה זה שמור"],
        ["back", "איך זה חוזר"],
      ],
      nodes: NODES,
      kinds: {
        [SAID]: { name: "הודעה", color: "--text" },
        [FACT]: { name: "מה שנשמר", color: "--speakers" },
        [ASK]: { name: "חיפוש", color: "--gate" },
        [FOUND]: { name: "מה שנמצא", color: "--audio" },
      },
    }),
  toGraph: (values): Graph => ({
    nodes: NODES.map(({ type }) => ({
      id: type,
      type,
      x: (COLUMNS[type] ?? 0) * COLUMN,
      y: 0,
      params: shownOn(BINDS, type, values),
    })),
    wires: [...WIRES],
  }),
  fromGraph(graph, base, see) {
    const values = readFrom(BINDS, graph, base);
    // A canvas that was kept on another computer may switch a service that this one does not have.
    for (const [id] of SERVICES)
      if ((base[modePath(id)] ?? null) === null) values[modePath(id)] = null;
    return {
      values,
      problems:
        String(values["continuityMemory.never"] ?? "").length > 500
          ? [{ node: "pick", text: "מה שלא לשמור ארוך מדי. עד 500 תווים" }]
          : [],
      warnings: warningsOf(values, see),
    };
  },
  settle(graph, node, key) {
    if (key !== "on" || !STARTS.includes(node.type)) return;
    for (const n of graph.nodes)
      if (STARTS.includes(n.type)) n.params = { ...n.params, on: node.params.on };
  },
  idle(node, desk) {
    const { values } = desk.reading;
    if (isService(node.type) && !isUsed(values, node.type))
      return values[modePath(node.type)] === null ? `לא מוגדר ${desk.see.at}` : "כבוי";
    // Agents may still use a service while the memory does not.
    if (values[POWER] !== true) return isService(node.type) ? "הזיכרון כבוי" : "כבוי";
    const composer = COMPOSER.some((p) => values[p] === true);
    if (node.type === "composer") return composer ? undefined : "כבוי בקנבס שלו";
    if (["search", "join"].includes(node.type) && values[RECALL] === "never" && !composer)
      return "לא מחפשים";
    return undefined;
  },
  says(node, see, desk) {
    const { params, type } = node,
      { values } = desk.reading,
      state = memoryOf(see);
    switch (type) {
      case "message":
        return "נקראת ברקע, אחרי השליחה";
      case "pick": {
        const name = params.model && see.model(params.model as unknown as Chosen);
        if (desk.reading.warnings.some((w) => w.node === type))
          return name ? `נבחר: ${name}` : "בחירה אוטומטית";
        return `ההודעה נשלחת ${name ? `אל ${name}` : "למודל שנבחר אוטומטית"}`;
      }
      case "kept":
        return state ? some(state.facts, "דבר אחד שמור", " דברים שמורים") : "החדש מחליף את הישן";
      case "ask":
        return params.when === "never"
          ? "לא מחפשים לפני תשובה"
          : `מחפשים ${WHEN.find(([when]) => when === params.when)?.[1]}`;
      case "search":
        return `לפי המילים שבהודעה, עד ${params.services === 1 ? "שנייה אחת" : `${params.services} שניות`}`;
      case "join":
        return params.most === null
          ? "מה שהכי קשור, בלי כפילויות"
          : params.most === 1
            ? "רק הדבר שהכי קשור"
            : `עד ${params.most} דברים, מה שהכי קשור`;
      case "composer":
        return (params.way ?? params.on) === true ? "עוזר לבחור לאן לשלוח" : "בוחר בלי הזיכרון";
      case "honcho":
      case "lobu": {
        const mode = values[modePath(type)],
          place = see.get("memory.places")?.[type],
          { arrived, waiting } = state?.copies[type] ?? {};
        if (mode === null) return "אין כאן עותק";
        return [
          place ? PLACES[place](see.at)[0]! : "",
          waiting
            ? some(waiting, "עדכון אחד מחכה", " עדכונים מחכים")
            : arrived
              ? some(arrived, "עדכון אחד הגיע", " עדכונים הגיעו")
              : "",
          mode === "off"
            ? "כבוי גם לסוכנים"
            : mode === "always"
              ? "לסוכנים: תמיד"
              : "לסוכנים: רק כשצריך",
        ]
          .filter(Boolean)
          .join(" · ");
      }
      default:
        return undefined;
    }
  },
  headline: (values) => (values[POWER] === true ? "פועל" : "כבוי"),
  presets: (desk: PipeEdit) =>
    WAYS.map(({ title, note, on, copies, cards }) => ({
      title,
      note,
      graph: () => {
        const graph = structuredClone(desk.board.graph),
          change = (n: BoardNode, key: string, value: Json) => {
            n.params = { ...n.params, [key]: value };
          };
        for (const n of graph.nodes) {
          n.params = { ...n.params, ...cards[n.type] };
          if (STARTS.includes(n.type)) change(n, "on", on);
          const { use } = n.params;
          if (copies === undefined || use === undefined || use === null) continue;
          if (copies !== (use !== "off")) change(n, "use", copies ? "on-demand" : "off");
        }
        return graph;
      },
    })),
  below(node, desk) {
    if (node.type === "composer" && node.params.way !== null)
      return h(
        "div",
        {},
        h(
          "p",
          { class: "dim small" },
          "הדרך של Magic Composer מצויירת, ושם מוסיפים או מוחקים את הזיכרון.",
        ),
        h(
          "div",
          { class: "actions" },
          button("לקנבס של Magic Composer", "wand", () => void desk.shell.open("magic", "memory"), {
            class: "b",
          }),
        ),
      );
    if (!isService(node.type)) return undefined;
    const place = desk.see.get("memory.places")?.[node.type];
    if (place) return h("p", { class: "dim small" }, PLACES[place](desk.see.at)[1]!);
    return desk.reading.values[modePath(node.type)] === null && desk.server.has("app.open")
      ? h(
          "div",
          { class: "actions" },
          button(
            "לעמוד של שרתי MCP",
            "link",
            () => void desk.server.ask("app.open", { to: "settings", page: "mcp" }).catch(complain),
            { class: "b" },
          ),
        )
      : undefined;
  },
  tabs: [HISTORY],
  main: { label: "מה קרה", icon: "turn", run: (desk) => desk.openTab(HISTORY.id) },
};
