import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  kitOf,
  ROW,
  type BoardNode,
  type NodeDef,
  type Options,
  type Params,
  type Port,
} from "../board.ts";
import { button, complain, fill, h } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Tab } from "../pipe-panel.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";

const PROVIDER = "aloud.provider",
  COMPUTER = "aloud.environmentId",
  BACKGROUND = "aloud.backgroundPlayback",
  AUTO = "aloud.auto";
const TEXT = "text",
  SOUND = "sound",
  into = (kind: string, label: string): Port => ({ id: "in", kind, label, fixed: true }),
  out = (kind: string, label: string): Port => ({ id: "out", kind, label });
const CLOUDS: Readonly<Record<string, string>> = {
  xai: "Grok",
  openrouter: "OpenRouter",
  elevenlabs: "ElevenLabs",
};

/** Where the text goes: `off`, `system`, or a service and the computer that it goes through. */
const placeOf = (values: Values) => {
  const provider = String(values[PROVIDER] ?? "off");
  return provider === "off" || provider === "system"
    ? provider
    : `${provider}:${String(values[COMPUTER] ?? "")}`;
};
const partsOf = (place: unknown) => {
  const [provider = "", ...rest] = String(place).split(":");
  return { provider, computer: rest.join(":") };
};
const isThere = (see: See, computer: string) => see.computer(computer)?.state === "on";
function nameOf(place: unknown, see: See) {
  const { provider, computer } = partsOf(place);
  if (provider === "off") return "כבוי";
  if (provider === "system") return "הקול של המכשיר";
  const away = isThere(see, computer) ? "" : " שלא מחובר עכשיו";
  if (provider === "local") return `מודל במחשב${away}`;
  return `${CLOUDS[provider] ?? provider}${away && `, דרך מחשב${away}`}`;
}
const catalogOf = (place: unknown, see: See) => see.get("aloud.catalogs")?.[String(place)];
/** The model that reads. Without a choice it is the usual one of that place. */
const modelOf = ({ place, model }: Params, see: See) => {
  const catalog = catalogOf(place, see);
  return catalog?.models.find((m) => m.id === (model || catalog.defaultModel));
};
const voicesOf = (p: Params, see: See): Options =>
  p.place === "system" ? (see.get("aloud.voices") ?? []) : (modelOf(p, see)?.voices ?? []);

/** Which computer's models read is nobody's choice: the saved one, or one that has them ready. */
function localPlace(see: See, saved: unknown) {
  const all = Object.entries(see.get("aloud.catalogs") ?? {}).filter(
      ([place, { models }]) => partsOf(place).provider === "local" && models.length > 0,
    ),
    fit = ([place, { models }]: (typeof all)[number]) =>
      place === saved
        ? 4
        : 2 * Number(models.some((m) => m.ready)) + Number(partsOf(place).computer === see.home);
  return all.toSorted((a, b) => fit(b) - fit(a))[0]?.[0];
}
/** The text cannot start going to a cloud service from here, so only a saved one is a choice. */
const placesOf = (see: See, saved: unknown): Options => {
  const local = localPlace(see, saved),
    places = new Set(["off", "system", ...(local === undefined ? [] : [local]), String(saved)]);
  return [...places].map((place) => [place, nameOf(place, see)] as const);
};
const SPEEDS: Options = [
    ["0.75", "איטי, 0.75"],
    ["1", "רגיל"],
    ["1.25", "מהיר, 1.25"],
    ["1.5", "מהיר מאוד, 1.5"],
  ],
  speedOf = (speed: unknown) =>
    SPEEDS.find(([value]) => value === String(speed))?.[1] ?? `מהירות ${String(speed)}`;

const step = (def: Omit<NodeDef, "fixed" | "single" | "main" | "group">): NodeDef => ({
  ...def,
  group: "way",
  fixed: true,
  single: true,
  main: true,
});
const nodesOf = (see: See): readonly NodeDef[] => [
  step({
    type: "reply",
    title: "תשובה מוכנה",
    hint: "ליד כל תשובה יש כפתור שמקריא אותה. אפשר גם שתשובה תוקרא לבד כשהיא מוכנה, כל עוד השיחה שלה פתוחה על המסך. תשובה שהייתה מוכנה לפני שנפתחה השיחה לא מוקראת לבד, וגם לא בזמן הקלטה.",
    icon: "chat",
    inputs: [],
    outputs: [out(TEXT, "התשובה")],
    fields: [
      {
        id: "auto",
        type: "select",
        label: "מתי להקריא",
        value: "never",
        options: [
          ["never", "רק בלחיצה על הכפתור"],
          ["open", "לבד, כשתשובה מסתיימת בשיחה הפתוחה"],
        ],
      },
    ],
  }),
  step({
    type: "words",
    title: "מה מוקרא",
    hint: "סימני העיצוב יורדים והמילים נשארות. לחיצה על מילה באמצע ההקראה ממשיכה ממנה.",
    icon: "text",
    inputs: [into(TEXT, "התשובה")],
    outputs: [out(TEXT, "המילים")],
    fields: [
      {
        id: "skip",
        type: "toggle",
        label: "לדלג על קטעי קוד",
        hint: "שמות וקוד קצר בתוך משפט כן מוקראים.",
        value: true,
      },
      {
        id: "addresses",
        type: "toggle",
        label: "לדלג על כתובות של אתרים",
        hint: "קישור שיש לו שם עדיין מוקרא בשם שלו.",
        value: false,
      },
      {
        id: "lists",
        type: "toggle",
        label: "לקצר רשימות וטבלאות ארוכות",
        hint: "מוקראות רק חמש השורות הראשונות של כל אחת.",
        value: false,
      },
    ],
  }),
  step({
    type: "voice",
    title: "מי מקריא",
    hint: "הקול של המכשיר עצמו, מודל שהורד למחשב, או שירות בענן.",
    icon: "person",
    inputs: [into(TEXT, "המילים")],
    outputs: [out(SOUND, "הקול")],
    fields: [
      {
        id: "place",
        type: "select",
        label: "מי מקריא",
        value: "off",
        options: (p) => placesOf(see, p.saved),
      },
      {
        id: "model",
        type: "select",
        label: "המודל",
        hint: "מודלים אחרים מורידים בעמוד ההגדרות.",
        value: "",
        options: (p) => {
          const catalog = catalogOf(p.place, see),
            usual = catalog?.models.find((m) => m.id === catalog.defaultModel)?.name;
          return [
            ["", usual ? `הרגיל (${usual})` : "הרגיל"],
            ...(catalog?.models ?? [])
              .filter((m) => m.ready || m.id === p.model)
              .map((m) => [m.id, m.ready ? m.name : `${m.name} (עוד לא הורד)`] as const),
          ];
        },
        when: (p) => (catalogOf(p.place, see)?.models.length ?? 0) > 0,
      },
      {
        id: "voice",
        type: "select",
        label: "הקול",
        value: "",
        options: (p) => [["", "הקול הרגיל"], ...voicesOf(p, see)],
        when: (p) =>
          p.place !== "off" &&
          (Boolean(p.voice) ||
            (voicesOf(p, see).length > 0 && catalogOf(p.place, see)?.choosesVoice !== false)),
      },
    ],
  }),
  step({
    type: "play",
    title: "ההשמעה",
    hint: "אפשר להשהות, להמשיך ולשנות מהירות גם באמצע.",
    icon: "volume",
    inputs: [into(SOUND, "הקול")],
    outputs: [],
    fields: [
      {
        id: "speed",
        type: "select",
        label: "באיזו מהירות",
        value: "1",
        options: ({ speed }) =>
          SPEEDS.some(([value]) => value === speed)
            ? SPEEDS
            : [...SPEEDS, [String(speed), speedOf(speed)]],
      },
      {
        id: "background",
        type: "toggle",
        label: "להמשיך כשהמסך נעול או באפליקציה אחרת",
        value: true,
        when: (p) => p.background !== null,
      },
    ],
  }),
];
const WAY = ["reply", "words", "voice", "play"],
  WIRES = WAY.slice(1).map((to, i) => ({ from: WAY[i]!, out: "out", to, in: "in" })),
  BINDS = [
    bind("reply", "auto", AUTO, (saved) => saved ?? "never"),
    bind("words", "skip", "aloud.skipCodeBlocks", (saved) => saved !== false),
    bind("words", "addresses", "aloud.skipAddresses", (saved) => saved === true),
    bind("words", "lists", "aloud.shortenLists", (saved) => saved === true),
    bind("voice", "model", "aloud.model", (saved) => saved ?? ""),
    bind("voice", "voice", "aloud.voice", (saved) => saved ?? ""),
    bind(
      "play",
      "speed",
      "aloud.speed",
      (saved) => String(saved ?? 1),
      (shown) => Number(shown),
    ),
    bind("play", "background", BACKGROUND),
  ];

function warningsOf(values: Values, see: See): readonly Note[] {
  const place = placeOf(values),
    { provider, computer } = partsOf(place),
    catalog = catalogOf(place, see),
    note = (text: string): readonly Note[] => [{ node: "voice", text }];
  if (provider === "off" || provider === "system") return [];
  if (!isThere(see, computer)) return note("המחשב שמקריא לא מחובר, אז אין הקראה עכשיו");
  if (!catalog) return [];
  if (catalog.failed)
    return note(
      provider === "local"
        ? "המחשב לא ענה אילו מודלים יש בו"
        : "השירות לא ענה. את המפתח שלו בודקים בעמוד ההגדרות",
    );
  return modelOf({ place, model: values["aloud.model"] }, see)?.ready === false
    ? note("המודל עוד לא הורד. מורידים אותו בעמוד ההגדרות")
    : [];
}

const toSettings = ({ server }: PipeDesk) =>
  server.has("app.open")
    ? h(
        "div",
        { class: "actions" },
        button(
          "לעמוד ההגדרות",
          "tune",
          () => void server.ask("app.open", { to: "settings", page: "voice" }).catch(complain),
          { class: "b" },
        ),
      )
    : undefined;
function below({ type, params }: BoardNode, desk: PipeDesk) {
  if (type !== "voice") return undefined;
  const { provider } = partsOf(params.place);
  return h(
    "div",
    {},
    h(
      "p",
      { class: "dim small" },
      provider === "local"
        ? "הטקסט של התשובה נשלח למחשב שלך, והמודל שם הופך אותו לקול."
        : CLOUDS[provider]
          ? `הטקסט של כל תשובה שמשמיעים נשלח דרך המחשב שלך ל־${CLOUDS[provider]}, ומחויב לפי המפתח שלו.${desk.reading.values[AUTO] === "open" ? " כשתשובות מוקראות לבד זה קורה גם בלי לחיצה." : ""}`
          : "אפשר להקריא גם עם שירות בענן. בוחרים אותו ומאשרים בעמוד ההגדרות, כי הטקסט יוצא מהמכשיר.",
    ),
    toSettings(desk),
  );
}

const SAMPLE = "זאת דוגמה להקראה. כך יישמעו התשובות, במהירות ובקול שנבחרו.";
const TRY: Tab = {
  id: "try",
  title: "דוגמה",
  open: (desk) => {
    const { server } = desk,
      text = h("textarea", {
        id: "aloud-text",
        rows: 3,
        dir: "auto",
        maxLength: 2000,
        value: SAMPLE,
      }),
      note = h("p", { class: "dim small", role: "status" }),
      actions = h("div", { class: "actions" });
    let status = "idle",
      error: string | null = null;
    const off = () => placeOf(desk.reading.values) === "off",
      update = () => {
        const busy = status !== "idle" && status !== "error";
        fill(
          actions,
          busy
            ? button("לעצור", "stop", () => void server.ask("aloud.stop", null).catch(complain), {
                class: "b",
              })
            : button("להשמיע", "play", play, { class: "b main", disabled: off() }),
        );
        note.className = error ? "said bad" : "dim small";
        note.textContent = error
          ? `זה לא הצליח: ${error}`
          : status === "loading"
            ? "מכין את הקול"
            : off()
              ? "ההקראה כבויה. בוחרים מי מקריא בכרטיס שלו."
              : desk.changes.length
                ? "ההשמעה כאן היא לפי מה שמופיע על הקנבס, גם אם עוד לא נשמר."
                : "";
      },
      play = () => {
        const said = text.value.trim();
        if (!said) return text.focus();
        error = null;
        void server.ask("aloud.try", { text: said, values: desk.reading.values }).catch(complain);
      };
    return {
      el: h(
        "div",
        {},
        h(
          "div",
          { class: "field" },
          h(
            "div",
            { class: "row" },
            h("label", { for: "aloud-text", class: "grow" }, "מה להקריא"),
            button(
              "ברירת מחדל",
              "undo",
              () => {
                text.value = SAMPLE;
                text.focus();
              },
              { class: "b quiet small", "aria-label": "איפוס הטקסט להקראה לברירת מחדל" },
            ),
          ),
          text,
        ),
        actions,
        note,
      ),
      update,
      // The sample stops with this, so nothing goes on talking when nobody is here.
      follow: () =>
        server.watch("aloud.state", null, (state) => {
          ({ status, error } = state);
          update();
        }),
    };
  },
};

/** Ways to listen. Who reads stays as it is, because that also decides where the text goes. */
const WAYS: readonly {
  readonly title: string;
  readonly note: string;
  readonly cards: Readonly<Record<string, Params>>;
}[] = [
  {
    title: "בלי ידיים",
    note: "כל תשובה שמסתיימת בשיחה הפתוחה מוקראת לבד, בלי קוד, בלי כתובות ועם רשימות מקוצרות",
    cards: {
      reply: { auto: "open" },
      words: { skip: true, addresses: true, lists: true },
    },
  },
  {
    title: "רק העיקר, מהר",
    note: "מקריאים בלחיצה, במהירות 1.25, בלי קוד, בלי כתובות ועם רשימות מקוצרות",
    cards: {
      reply: { auto: "never" },
      words: { skip: true, addresses: true, lists: true },
      play: { speed: "1.25" },
    },
  },
  {
    title: "הכול, לאט",
    note: "מקריאים בלחיצה כל מה שכתוב, גם קוד וכתובות, במהירות 0.75",
    cards: {
      reply: { auto: "never" },
      words: { skip: false, addresses: false, lists: false },
      play: { speed: "0.75" },
    },
  },
];

export const aloud: Pipe = {
  id: "aloud",
  title: "הקראה",
  note: "איך תשובה הופכת לקול במכשיר הזה",
  icon: "volume",
  about:
    "הדרך של תשובה מהמסך ועד הקול: מה מוקרא, מי מקריא ובאיזו מהירות. ההגדרות האלה שייכות רק למכשיר הזה, ובכל מכשיר אפשר לבחור אחרת.",
  settings: "voice",
  code: "packages/client-runtime/src/readAloud.ts",
  sources: () => [{ from: "aloud", paths: [PROVIDER, COMPUTER, ...BINDS.map((b) => b.path)] }],
  topics: ["aloud.voices", "aloud.catalogs"],
  kit: (see) =>
    kitOf({
      groups: [["way", "הדרך של תשובה"]],
      nodes: nodesOf(see),
      kinds: {
        [TEXT]: { name: "טקסט", color: "--text" },
        [SOUND]: { name: "קול", color: "--audio" },
      },
    }),
  toGraph: (values) => ({
    nodes: WAY.map((id, i) => ({
      id,
      type: id,
      x: 0,
      y: i * ROW,
      params: {
        ...shownOn(BINDS, id, values),
        ...(id === "voice" ? { place: placeOf(values), saved: placeOf(values) } : {}),
      },
    })),
    wires: [...WIRES],
  }),
  fromGraph(graph, base, see) {
    const values: Record<string, Json> = readFrom(BINDS, graph, base),
      place = graph.nodes.find((n) => n.id === "voice")?.params.place ?? placeOf(base);
    if (place !== placeOf(base)) {
      const { provider, computer } = partsOf(place);
      values[PROVIDER] = provider;
      values[COMPUTER] = computer || null;
    }
    // Another app may keep a draft with a switch that this one does not have.
    if ((base[BACKGROUND] ?? null) === null) values[BACKGROUND] = null;
    return { values, problems: [], warnings: warningsOf(values, see) };
  },
  // A voice belongs to its model, and a model to its place.
  settle(_graph, node, key) {
    if (key === "place") node.params = { ...node.params, model: "", voice: "" };
    else if (key === "model") node.params = { ...node.params, voice: "" };
  },
  idle: (_node, { reading }) => (placeOf(reading.values) === "off" ? "כבוי במכשיר הזה" : undefined),
  says({ type, params }, see) {
    switch (type) {
      case "reply":
        return params.auto === "open"
          ? "לבד, כשתשובה מסתיימת בשיחה הפתוחה"
          : "רק כשלוחצים על כפתור ההקראה";
      case "words": {
        const without = [
          params.skip === true && "קטעי קוד",
          params.addresses === true && "כתובות",
          params.lists === true && "סוף של רשימות ארוכות",
        ].filter(Boolean);
        return without.length ? `הטקסט, בלי ${without.join(", בלי ")}` : "הכול, גם קטעי קוד";
      }
      case "voice": {
        const voice = voicesOf(params, see).find(([id]) => id === params.voice)?.[1];
        return [nameOf(params.place, see), modelOf(params, see)?.name, voice]
          .filter(Boolean)
          .join(" · ");
      }
      case "play":
        return [
          params.speed === "1" ? "במהירות רגילה" : `במהירות ${String(params.speed)}`,
          params.background === true
            ? "ממשיכה גם ברקע"
            : params.background === false
              ? "עוצרת כשיוצאים"
              : "",
        ]
          .filter(Boolean)
          .join(" · ");
      default:
        return undefined;
    }
  },
  headline: (values, see) => nameOf(placeOf(values), see),
  presets: (desk: PipeEdit) => [
    {
      operation: "restore",
      title: "מה ששמור עכשיו",
      note: "איך שזה עובד היום במכשיר הזה, בלי שינויים שעוד לא נשמרו",
      graph: () => (desk.base ? desk.toGraph(desk.base) : structuredClone(desk.board.graph)),
    },
    ...WAYS.map(({ title, note, cards }) => ({
      title,
      note,
      graph: () => {
        const graph = structuredClone(desk.board.graph);
        for (const n of graph.nodes) n.params = { ...n.params, ...cards[n.id] };
        return graph;
      },
    })),
  ],
  below,
  tabs: [TRY],
  main: {
    draft: true,
    label: "לשמוע דוגמה",
    icon: "play",
    offered: (desk) => placeOf(desk.reading.values) !== "off",
    run: (desk) => desk.openTab(TRY.id),
  },
};
