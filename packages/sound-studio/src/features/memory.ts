import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, optional, readFrom, shownOn } from "../bind.ts";
import { COLUMN, kitOf, type BoardNode, type Graph, type NodeDef, type Port } from "../board.ts";
import { button, complain, h } from "../dom.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import { HISTORY, isUsed, mayManage, modePath, SERVICES, some } from "./memory-runs.ts";

const POWER = "enableContinuityMemory",
  MODEL = "continuityMemoryExtractionModelSelection",
  /** Magic Composer runs when one of these is on. Read only here. */
  COMPOSER = ["magicComposer.enabled", "magicComposer.newThreadEnabled"];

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
  start = (def: Pick<NodeDef, "type" | "group" | "title" | "hint" | "icon" | "outputs" | "main">) =>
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
    hint: "מודל מוציא מההודעה העדפות, החלטות ודברים שכדאי לדעת, וגם מתקן או מבטל מה שכבר שמור. הוא מקבל את כל ההודעה ועד 40 מהדברים האחרונים ששמורים.",
    icon: "robot",
    inputs: [into("text", SAID, "ההודעה")],
    outputs: [out("fact", FACT, "מה לזכור")],
    fields: [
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
    hint: "הגרסה הזאת קובעת. מה שנאמר אחר כך מחליף את מה שנאמר קודם, ומה שביקשו לשכוח כבר לא חוזר. גם סוכנים יכולים לשמור כאן ולבטל.",
    icon: "computer",
    inputs: [into("find", ASK, "לחפש"), into("fact", FACT, "לשמור")],
    outputs: [out("found", FOUND, "מה שנמצא"), out("copy", FACT, "עותק")],
    fields: [],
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
    hint: "בכל הודעה שנשלחת למודל, גם של סוכן או של משימה מתוזמנת. לא בשיחה שיש בה אורח.",
    icon: "quote",
    outputs: [out("text", SAID, "ההודעה")],
  }),
  step({
    type: "search",
    group: "back",
    title: "מה מחפשים",
    hint: "תחילת ההודעה נשלחת גם להונצ'ו וללובו, כשהם פועלים. פקודה מחפשת לפי שם השיחה. אם משהו מהודעה קודמת עוד נשמר, מחכים לו עד שתי שניות.",
    icon: "search",
    inputs: [into("text", SAID, "ההודעה")],
    outputs: [out("find", ASK, "לחפש")],
    fields: [],
  }),
  step({
    type: "join",
    main: true,
    group: "back",
    title: "איחוד התשובות",
    hint: "מכל המקומות יחד. נכנס רק מעט, כדי לא להעמיס על השיחה.",
    icon: "merge",
    inputs: [into("found", FOUND, "מה שנמצא", { many: true })],
    outputs: [out("found", FOUND, "מה שנמצא")],
    fields: [],
  }),
  step({
    type: "into",
    main: true,
    group: "back",
    title: "נכנס לשיחה",
    hint: "נשלח יחד עם ההודעה למודל של השיחה, כך שלא צריך להסביר הכול מחדש.",
    icon: "send",
    inputs: [into("found", FOUND, "מה שנמצא")],
    outputs: [],
    fields: [],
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
    fields: [{ id: "on", type: "toggle", label: "להשתמש בזיכרון", value: true }],
  }),
];
const STARTS = ["message", "ask"];

const BINDS = [
  ...STARTS.map((id) => bind(id, "on", POWER, (saved) => saved === true)),
  bind("pick", "model", MODEL),
  ...SERVICES.map(([id]) => bind(id, "use", modePath(id))),
  optional("composer", "on", "magicComposer.useMemory", true),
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
    wire("join", "found", "into", "found"),
    wire("join", "found", "composer", "found"),
  ];

/** Where the words go that a service gets: a word for its card, and the whole of it. */
const PLACES = {
  inside: ["במחשב הזה", "לפי הכתובת שלו, השירות רץ במחשב הזה."],
  outside: ["מחוץ למחשב", "השירות לא רץ במחשב הזה, ומה שנשלח אליו יוצא מהמחשב."],
  program: [
    "תוכנה במחשב הזה",
    "השירות הוא תוכנה שרצה במחשב הזה. מכאן אי אפשר לדעת אם היא שולחת הלאה.",
  ],
} as const;
type ServiceId = (typeof SERVICES)[number][0];
const isService = (type: string): type is ServiceId => SERVICES.some(([id]) => id === type);

/** What is wrong with the model that picks. */
function modelTrouble(values: Values, see: See) {
  const chosen = (values[MODEL] ?? null) as unknown as Chosen | null,
    providers = see.get("models"),
    last = see.get("memory.state")?.events.find((e) => e.kind === "extract");
  if (last?.status === "error") return "בפעם האחרונה הבחירה נכשלה, ולא נשמר כלום";
  const provider = providers?.find((p) => p.id === chosen?.instanceId);
  // One that is reached by its own address is not in the list of providers, and may work well.
  if (!providers || (chosen && !provider)) return undefined;
  if (!providers.some((p) => p.ready && p.models.some((m) => m.answers)))
    return "לא נמצא במחשב הזה מודל שיכול לענות, אז לא יהיה מי שיבחר";
  return provider &&
    !(provider.ready && provider.models.find((m) => m.slug === chosen?.model)?.answers !== false)
    ? "המודל שנבחר לא זמין עכשיו, אז ההודעה נשלחת למודל אחר"
    : undefined;
}
function warningsOf(values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    state = see.get("memory.state"),
    asked = state?.events.find((e) => e.kind === "recall");
  if (values[POWER] !== true)
    out.push({ node: "message", text: "הזיכרון כבוי. לא נשמר כלום ולא חוזר כלום" });
  else {
    const trouble = modelTrouble(values, see);
    if (trouble) out.push({ node: "pick", text: trouble });
    for (const [node, name] of SERVICES) {
      if (values[modePath(node)] === null)
        out.push({ node, text: `${name} לא מוגדר במחשב הזה. מוסיפים אותו בעמוד של שרתי MCP` });
      if (!isUsed(values, node)) continue;
      if (asked?.failedBackends.includes(node))
        out.push({ node, text: `${name} לא ענה בחיפוש האחרון` });
      const failed = state?.copies[node].failed;
      if (failed)
        out.push({
          node,
          text: `${some(failed, "עדכון אחד לא הגיע", " עדכונים לא הגיעו")} ל${name}. במחשב הזה הכול שמור`,
        });
    }
  }
  if (mayManage(see) === false)
    for (const [node, name] of SERVICES)
      out.push({ node, text: `לחיבור הזה אין הרשאה לשנות את ${name}` });
  return out;
}

const PRESETS: readonly (readonly [
  title: string,
  note: string,
  on: boolean,
  copies: boolean | undefined,
])[] = [
  ["הכול פועל", "נשמר במחשב, עם עותק בשני השירותים", true, true],
  ["בלי הונצ'ו ובלי לובו", "נשמר רק כאן. גם סוכנים לא יקבלו את שני השירותים", true, false],
  ["הפסקה", "לא נשמר כלום ולא חוזר כלום. מה שכבר שמור נשאר", false, undefined],
];

export const memory: Pipe = {
  id: "memory",
  title: "זיכרון",
  note: "מה נזכר מהודעות, ומתי זה חוזר",
  icon: "memory",
  about:
    "T3 Code שומר דברים שכדאי לזכור מהודעות שלך, ומחזיר אותם לשיחות הבאות. לאן המילים נשלחות: כל הודעה שלך נשלחת גם למודל שבוחר מה לזכור. מה שנשמר, ותחילת כל הודעה, נשלחים להונצ'ו וללובו כשהם פועלים. מה שנמצא נשלח למודל של השיחה.",
  settings: "memory",
  sources: () => [
    { from: "settings", paths: [POWER, MODEL, "magicComposer.useMemory", ...COMPOSER] },
    { from: "memory", paths: SERVICES.map(([id]) => modePath(id)) },
  ],
  topics: ["envs", "models", "memory.places", "memory.state"],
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
    return { values, problems: [], warnings: warningsOf(values, see) };
  },
  settle(graph, node, key) {
    if (key !== "on" || !STARTS.includes(node.type)) return;
    for (const n of graph.nodes)
      if (STARTS.includes(n.type)) n.params = { ...n.params, on: node.params.on };
  },
  idle(node, desk) {
    const { values } = desk.reading;
    if (isService(node.type) && !isUsed(values, node.type))
      return values[modePath(node.type)] === null ? "לא מוגדר במחשב הזה" : "כבוי";
    // Agents may still use a service while the memory does not.
    if (values[POWER] !== true) return isService(node.type) ? "הזיכרון כבוי" : "כבוי";
    if (node.type === "composer")
      return COMPOSER.some((p) => values[p] === true) ? undefined : "כבוי בקנבס שלו";
    return undefined;
  },
  says(node, see, desk) {
    const { params, type } = node,
      { values } = desk.reading,
      state = see.get("memory.state");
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
        return "בודקים מה כבר ידוע";
      case "search":
        return "לפי המילים שבהודעה";
      case "join":
        return "מה שהכי קשור, בלי כפילויות";
      case "into":
        return "המודל קורא את זה לפני שהוא עונה";
      case "composer":
        return params.on === true ? "עוזר לבחור לאן לשלוח" : "בוחר בלי הזיכרון";
      case "honcho":
      case "lobu": {
        const mode = values[modePath(type)],
          place = see.get("memory.places")?.[type],
          { arrived, waiting } = state?.copies[type] ?? {};
        if (mode === null) return "אין כאן עותק";
        return [
          place ? PLACES[place][0] : "",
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
  presets: (desk: PipeDesk) =>
    PRESETS.map(([title, note, on, copies]) => ({
      title,
      note,
      graph: () => {
        const graph = structuredClone(desk.board.graph),
          change = (n: BoardNode, key: string, value: Json) => {
            n.params = { ...n.params, [key]: value };
          };
        for (const n of graph.nodes) {
          if (STARTS.includes(n.type)) change(n, "on", on);
          const { use } = n.params;
          if (copies === undefined || use === undefined || use === null) continue;
          if (copies !== (use !== "off")) change(n, "use", copies ? "on-demand" : "off");
        }
        return graph;
      },
    })),
  below(node, desk) {
    if (!isService(node.type)) return undefined;
    const place = desk.see.get("memory.places")?.[node.type];
    if (place) return h("p", { class: "dim small" }, PLACES[place][1]);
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
