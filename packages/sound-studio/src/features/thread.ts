import { bind, readFrom, shownOn } from "../bind.ts";
import {
  COLUMN,
  kitOf,
  ROW,
  type BoardNode,
  type Graph,
  type NodeDef,
  type Params,
  type Port,
} from "../board.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import { button, complain, fill, h, icon as drawn } from "../dom.ts";
import { line, type Tab } from "../pipe-panel.ts";
import type { See } from "../see.ts";
import { RIGHTS } from "./tasks-cards.ts";
import {
  askBelow,
  askGroup,
  askIdle,
  askKind,
  askName,
  askNodes,
  ASKER_PATHS,
  askSays,
  drawAskers,
  LOG,
} from "./thread-decisions.ts";
import {
  ACT,
  ANSWER,
  arrangeRules,
  cardOf,
  DECISIONS,
  drawRules,
  emptyOn,
  FLOWS,
  hasTurns,
  isSlotName,
  MOMENTS,
  READY,
  readRules,
  RULE,
  ruleCards,
  ruleNodes,
  RULES,
  ruleSays,
  rulesIn,
  rulesStart,
  rulesWith,
  ruleWarnings,
  savedRuleIds,
  settleRules,
  SLOT,
  SLOT_CHARS,
  SLOTS,
  TURNS,
  withRule,
  type Moment,
  type Rule,
} from "./threads-rules.ts";

const CHAT = "chat",
  MEMORY = "memory",
  into: Port = { id: "in", kind: CHAT, label: "מה שקדם", fixed: true },
  out: Port = { id: "out", kind: CHAT, label: "ההמשך" },
  rules: Port = { id: "rules", kind: RULE, label: "כללים", optional: true };

const step = (
  def: Pick<NodeDef, "type" | "title" | "hint" | "icon" | "fields">,
  more: readonly Port[] = [],
): NodeDef => ({
  ...def,
  group: "way",
  inputs: def.type === "page" ? [] : [into],
  outputs: [...(def.type === CLOSED ? [] : [out]), ...more],
  fixed: true,
  single: true,
  main: true,
});
const CLOSED = cardOf("thread_settled"),
  STARTS = cardOf("turn_starting"),
  /** Opening a chat is over by the time that it has a canvas. */
  ON = MOMENTS.map(([moment]) => moment).filter((moment) => moment !== "thread_opened");
const moment = (on: Moment, title: string, hint: string, icon: string) =>
  step(
    {
      type: cardOf(on),
      title,
      hint,
      icon,
      fields:
        on === "thread_settled"
          ? [
              {
                id: "value",
                type: "toggle",
                label: "להיסגר לבד",
                hint: "מתי זה קורה נקבע בהגדרות הכלליות.",
                value: true,
                when: (p) => typeof p.value === "boolean",
              },
            ]
          : [],
    },
    on === "turn_starting"
      ? [rules, { id: MEMORY, kind: MEMORY, label: "זיכרון", optional: true }]
      : on === "run_settled"
        ? [rules, { id: "asks", kind: CHAT, label: "מנוע ההחלטות", optional: true }]
        : [rules],
  );
/** What the chat is set to. The name of each card is also the key of its path. */
const SETTINGS: readonly NodeDef[] = [
  step({
    type: "page",
    title: "כניסה לטרד",
    hint: "אפשר שהטרד ייפתח בעמוד שלו, ומשם עוברים להודעות.",
    icon: "page",
    fields: [{ id: "value", type: "toggle", label: "לפתוח קודם את עמוד הטרד", value: false }],
  }),
  step({
    type: "model",
    title: "מי עובד",
    hint: "המודל של ההודעות הבאות בטרד הזה. לספק אחר עוברים מתיבת הכתיבה של הטרד.",
    icon: "chat",
    fields: [{ id: "value", type: "model", label: "המודל", value: null, same: true }],
  }),
  step({
    type: "rights",
    title: "מה מותר לו",
    hint: "מתי הסוכן של הטרד הזה עוצר ושואל לפני שהוא עושה משהו.",
    icon: "person",
    fields: [
      {
        id: "value",
        type: "select",
        label: "הרשאות",
        value: "full-access",
        options: RIGHTS,
      },
    ],
  }),
  step({
    type: "map",
    title: "מפת הקוד",
    hint: "נותן לסוכן של הטרד הזה את Gortex, שמחפש בקוד לפי הקשרים שבו.",
    icon: "tidy",
    fields: [{ id: "value", type: "toggle", label: "לחבר את Gortex", value: false }],
  }),
];
const WAY: readonly NodeDef[] = [
  ...SETTINGS,
  moment(
    "turn_starting",
    "לפני כל תור",
    "ההודעה כבר כאן, והסוכן עוד לא התחיל. כאן קובעים מה הוא מקבל איתה, ואם הוא זוכר את מה שהיה קודם.",
    "undo",
  ),
  moment("run_waiting", "הסוכן מחכה לך", "הוא צריך אישור או תשובה כדי להמשיך.", "bell"),
  moment("limit_reached", "נגמרת המכסה", "הספק לא נותן להמשיך עד שהמכסה מתחדשת.", "pause"),
  moment("run_settled", "הסוכן מסיים", "התור נגמר, והתשובה בטרד.", "check"),
  moment("pull_request_merged", "ה־PR מוזג", "הקוד של הטרד הזה נכנס.", "branch"),
  moment("thread_settled", "הטרד נסגר", "הוא יורד מהרשימה, ואפשר לפתוח אותו שוב.", "check"),
];
const SLOT_CARD: NodeDef = {
  type: MEMORY,
  group: MEMORY,
  title: "זיכרון",
  hint: "טקסט שנשאר בטרד בין תור לתור, גם כשהסוכן מתחיל נקי. כלל של טקסט מכניס אותו להודעה עם {{memory.השם}}, וכלל אחר יכול לכתוב אותו מחדש.",
  icon: "page",
  inputs: [{ id: "in", kind: MEMORY, label: "הטרד", fixed: true }],
  outputs: [],
  fields: [
    { id: "name", type: "text", label: "שם", value: SLOT, placeholder: SLOT },
    { id: "text", type: "area", label: "מה כתוב בו", value: "", placeholder: "מה חשוב שיזכור" },
  ],
};
/** The cards that hold a setting of the chat, and the key of its path. */
const KEYS = [
    ...SETTINGS.map((def) => [def.type, def.type] as const),
    [CLOSED, "settles"] as const,
  ],
  bindsOf = (id: string) => KEYS.map(([card, key]) => bind(card, "value", `${key}:${id}`)),
  memoryOf = (id: string) => `${MEMORY}:${id}`;
type Slots = Readonly<Record<string, string>>;
const slotsIn = (values: Values, id: string) => (values[memoryOf(id)] ?? null) as Slots | null;

const isOwn = (id: string) => (rule: Rule) =>
    rule.scope.type === "thread" && rule.scope.threadId === id && ON.includes(rule.on as never),
  /** The rules of every chat, or of every chat of its project, that reach this one too. */
  general = (values: Values, see: See, id: string) => {
    const project = see.threads.get(id)?.projectId,
      names = see
        .get("projects.all")
        ?.find((p) => project !== undefined && (p.name === project || p.ids.includes(project)));
    return rulesIn(values).filter(
      ({ enabled, action, scope }) =>
        enabled &&
        action !== "off" &&
        (scope.type === "global" ||
          (scope.type === "project" &&
            (scope.projectId === project ||
              scope.projectId === names?.name ||
              names?.ids.includes(scope.projectId)))),
    );
  },
  momentOf = (type: string) =>
    MOMENTS.find(([on, card]) => card === type && ON.includes(on as never))?.[0],
  /** The names that the texts of a rule ask the memory for. */
  asked = (text: string) =>
    [...text.matchAll(/\{\{\s*memory\.([^{}]+?)\s*\}\}/g)].map((m) => m[1]!);

function memoryNotes(graph: Graph) {
  const problems: Note[] = [],
    warnings: Note[] = [],
    cards = graph.nodes.filter((n) => n.type === MEMORY),
    names = cards.map((n) => String(n.params.name).trim());
  cards.forEach(({ id: node, params }, i) => {
    const bad = (text: string) => problems.push({ node, text });
    if (!isSlotName(names[i]!)) bad("לזיכרון צריך שם קצר, עד 40 תווים, בלי סוגריים ומירכאות");
    else if (names.indexOf(names[i]!) < i) bad("כבר יש זיכרון בשם הזה");
    if (!String(params.text).trim())
      warnings.push({ node, text: "הזיכרון ריק, אז הוא לא נשמר עד שכותבים בו משהו" });
    if (String(params.text).length > SLOT_CHARS)
      bad(`הטקסט ארוך מדי. עד ${SLOT_CHARS.toLocaleString("he")} תווים`);
  });
  if (cards.length > SLOTS)
    problems.push({ node: cards[SLOTS]!.id, text: `אפשר עד ${SLOTS} זיכרונות בטרד` });
  const texts = graph.nodes.filter((n) => n.type === "text"),
    written = texts
      .filter((n) => n.params.to === "memory")
      .map((n) => String(n.params.slot).trim());
  for (const { id: node, params } of texts)
    for (const name of new Set(asked(String(params.template))))
      if (!names.includes(name) && !written.includes(name))
        warnings.push({ node, text: `אין זיכרון בשם ״${name}״, ושום כלל לא כותב אותו` });
  return { problems, warnings };
}

/** A reusable draft never carries model credentials or permission to act into a different chat. */
const behavior = ["page", "map", "settles"] as const;
type Behavior = Partial<Record<(typeof behavior)[number], boolean>>;
const choiceKey = "thread:behavior",
  cardWith = (key: string) => KEYS.find(([, path]) => path === key)![0];
export function threadBehavior(values: Values, id: string): Behavior {
  const selected: Behavior = {};
  for (const key of behavior) {
    const value = values[`${key}:${id}`];
    if (typeof value === "boolean") selected[key] = value;
  }
  return selected;
}
const PREVIEW: Tab = {
  id: "effective",
  title: "הגדרות בפועל",
  open(desk) {
    const el = h("div", { class: "pipe-state" });
    let choice: Behavior | null = null;
    const remember = async (next: Behavior | null) => {
      await desk.store.set(choiceKey, next);
      choice = next;
      update();
    };
    const apply = () =>
      desk.board.change((graph) => {
        for (const key of behavior) {
          const node = graph.nodes.find((n) => n.type === cardWith(key));
          const value = choice?.[key];
          if (node && typeof value === "boolean") node.params.value = value;
        }
      });
    const update = () => {
      if (!desk.base) return fill(el, h("small", {}, "ממתין להגדרות הטרד"));
      const saved = desk.toGraph(desk.base),
        current = threadBehavior(desk.reading.values, desk.doc);
      const label = (value: Params, type: string) => {
        const field = desk.board.def(type).fields[0]!;
        return field.type === "toggle"
          ? value.value === true
            ? "כן"
            : "לא"
          : desk.see.say(field, value) || "לא נבחר";
      };
      fill(
        el,
        h("h3", {}, "עכשיו ואחרי השמירה"),
        saved.nodes.map((n) => {
          if (!KEYS.some(([card]) => card === n.type) || n.params.value === null) return;
          const after = desk.board.node(n.id);
          if (!after) return;
          const a = label(n.params, n.id),
            b = label(after.params, n.id);
          return line(
            desk,
            { node: n.id, text: a === b ? a : `עכשיו ${a} · אחרי שמירה ${b}` },
            {
              title: desk.board.def(n.id).fields[0]!.label,
              look: n.id === "rights" && a !== b ? "warn" : "",
            },
          );
        }),
        h("h3", {}, "ברירות מחדל לשימוש חוזר במכשיר"),
        h("small", {}, "העתקה ידנית לטיוטה בלבד. המודל והרשאות הסוכן נשארים כפי שהיו."),
        choice &&
          behavior.map((key) =>
            typeof choice?.[key] === "boolean" && desk.board.node(cardWith(key))
              ? h(
                  "small",
                  {},
                  desk.board.def(cardWith(key)).fields[0]!.label +
                    " · " +
                    (choice[key] ? "כן" : "לא"),
                )
              : undefined,
          ),
        h(
          "div",
          { class: "actions" },
          button("לזכור את הבחירות", "check", () => void remember(current).catch(complain), {
            class: "b",
            disabled: !desk.store.lasting || !Object.keys(current).length,
          }),
          choice && button("להחיל בטיוטה", "undo", apply, { class: "b main" }),
          choice &&
            button("לשכוח", "trash", () => void remember(null).catch(complain), { class: "b" }),
        ),
      );
    };
    void desk.store
      .get<Behavior>(choiceKey)
      .then((value) => {
        choice = value ?? null;
        update();
      })
      .catch(complain);
    return { el, update };
  },
};

/** Only this chat's rules are drawn here, whatever a card was copied from. */
const forChat = (graph: Graph, id: string) => {
  for (const n of ruleCards(graph))
    if (n.params.where !== "thread" || n.params.thread !== id)
      n.params = { ...n.params, where: "thread", thread: id };
};
function addRule(desk: PipeDesk, ready: (typeof READY)[number]) {
  const { graph, card } = withRule(structuredClone(desk.board.graph), ready, desk.see, {
    type: "thread",
    threadId: desk.doc,
  });
  desk.shell.load(graph);
  desk.goTo(card);
}
/** What the ready rules say about other chats, which is not so for a rule of this one. */
const ELSEWHERE = /^בפרויקט אחד: |, בכל הפרויקטים/;
const isNew = (ready: (typeof READY)[number], see: See) =>
  [ready.rule(see)]
    .flat()
    .some(
      (rule) => rule.on === "turn_starting" || rule.action === "session" || rule.action === "text",
    );

export const thread: Pipe = {
  id: "thread",
  title: "הפייפליין של הטרד",
  note: "רק לטרד הזה",
  icon: "chat",
  about:
    "מה קורה בטרד הזה מהכניסה ועד הסגירה. על כל רגע אפשר לתלות כללים: מתי, באיזה תנאי ומה לעשות. מה שנקבע כאן שייך רק לטרד הזה, וכל שאר הטרדים וההגדרות הכלליות נשארים כמו שהם.",
  alone: true,
  settings: "hooks",
  sources: (id) =>
    id
      ? [
          { from: "thread", paths: [...bindsOf(id).map((b) => b.path), memoryOf(id)] },
          // `workflowsEnabled` is read only here: a rule that starts a workflow fails while it is off.
          {
            from: "settings",
            paths: [RULES, FLOWS, DECISIONS, TURNS, "workflowsEnabled", ...ASKER_PATHS],
          },
        ]
      : [],
  topics: ["models", "projects.all", "projects", "workflows", "magic.engine"],
  kit: (see) =>
    kitOf({
      groups: [
        ["rule", "כלל"],
        ["do", "מה הכלל עושה"],
        [MEMORY, "מה הטרד זוכר"],
        askGroup,
        ["way", "הטרד"],
      ],
      nodes: [...WAY, SLOT_CARD, ...askNodes(CHAT), ...ruleNodes(see, ON)],
      kinds: {
        [CHAT]: { name: "טרד", color: "--text" },
        [MEMORY]: { name: "זיכרון", color: "--speakers" },
        [RULE]: { name: "כלל", color: "--gate" },
        [ACT]: { name: "פעולה", color: "--audio" },
        [ANSWER]: { name: "תשובה", color: "--events" },
        ...askKind,
      },
    }),
  offers: ({ type }, { base, doc }) =>
    type === MEMORY
      ? base !== undefined && slotsIn(base, doc) !== null
      : type === "session" || type === "text"
        ? hasTurns(base)
        : true,
  toGraph(values, _see, id) {
    const binds = bindsOf(id),
      // A computer that does not have one of these says so with nothing.
      there = WAY.map((def) => def.type).filter((type) =>
        SETTINGS.some((def) => def.type === type)
          ? (values[`${type}:${id}`] ?? null) !== null
          : type !== STARTS || hasTurns(values),
      ),
      own = drawRules(
        rulesIn(values).filter((rule) => isOwn(id)(rule) && there.includes(cardOf(rule.on))),
      ),
      askers = drawAskers(),
      slots = there.includes(STARTS) ? Object.entries(slotsIn(values, id) ?? {}) : [];
    return {
      nodes: [
        ...there.map((type, i): BoardNode => ({
          id: type,
          type,
          x: 0,
          y: i * ROW,
          params: shownOn(binds, type, values),
        })),
        ...slots.map(([name, text]): BoardNode => ({
          id: `${MEMORY}:${name}`,
          type: MEMORY,
          x: -COLUMN,
          y: 0,
          params: { name, text },
        })),
        ...askers.nodes,
        ...own.nodes,
      ],
      wires: [
        ...there.slice(1).map((to, i) => ({ from: there[i]!, out: "out", to, in: "in" })),
        ...slots.map(([name]) => ({
          from: STARTS,
          out: MEMORY,
          to: `${MEMORY}:${name}`,
          in: "in",
        })),
        ...askers.wires,
        ...own.wires,
      ],
    };
  },
  fromGraph(graph, base, see, id) {
    const binds = bindsOf(id),
      values = readFrom(binds, graph, base),
      drawnOn = new Set(graph.nodes.map((n) => n.id));
    forChat(graph, id);
    const read = readRules(graph, base),
      notes = memoryNotes(graph),
      slots = slotsIn(base, id);
    Object.assign(
      values,
      rulesWith(base, read, (rule) => isOwn(id)(rule) && drawnOn.has(cardOf(rule.on))),
    );
    if (slots)
      values[memoryOf(id)] = Object.fromEntries(
        graph.nodes
          .filter((n) => n.type === MEMORY && String(n.params.text).trim())
          .map(({ params: { name, text } }) => [String(name).trim(), String(text)]),
      );
    return {
      values,
      problems: [
        ...read.problems,
        ...notes.problems,
        ...(graph.nodes.find((n) => n.id === "model")?.params.value === null
          ? [{ node: "model", text: "צריך לבחור מודל" }]
          : []),
      ],
      warnings: [...notes.warnings, ...ruleWarnings(graph, values, see)],
    };
  },
  settle(graph, node, key, base) {
    settleRules(graph, node, key, base ?? {});
    if (node.type === MEMORY && key === "" && graph.nodes.some((n) => n.id === STARTS))
      graph.wires = [
        ...graph.wires.filter((w) => w.to !== node.id),
        { from: STARTS, out: MEMORY, to: node.id, in: "in" },
      ];
  },
  arrange(graph, _base, id) {
    if (id) forChat(graph, id);
    arrangeRules(graph);
  },
  savedIds: (graph) =>
    new Map([
      ...savedRuleIds(graph),
      ...graph.nodes
        .filter((n) => n.type === MEMORY)
        .map((n) => [n.id, `${MEMORY}:${String(n.params.name).trim()}`] as const),
    ]),
  name: ({ id, type, params }) =>
    type === RULE
      ? String(params.name || "כלל בלי שם")
      : type === MEMORY
        ? `זיכרון: ${String(params.name)}`
        : askName({ id, type, params } as BoardNode),
  idle: (node, now) => askIdle(node, now.base ?? {}, now.see),
  says(node, see, desk) {
    const {
        type,
        params: { value, text },
      } = node,
      said = askSays(node, desk.base ?? {}) ?? ruleSays(node, see, desk, true),
      on = momentOf(type);
    if (said !== undefined) return said;
    if (on) {
      const own = ruleCards(desk.board.graph).filter(
          (n) =>
            n.params.on === true &&
            desk.board.graph.wires.some((w) => w.from === type && w.to === n.id),
        ).length,
        all = general(desk.reading.values, see, desk.doc).filter((rule) => rule.on === on).length,
        counted = [
          own && (own === 1 ? "כלל אחד של הטרד" : `${own} כללים של הטרד`),
          all && (all === 1 ? "כלל כללי אחד" : `${all} כללים כלליים`),
        ].filter(Boolean);
      return [
        typeof value === "boolean" && (value ? "לבד" : "רק כשסוגרים אותו"),
        counted.join(" · ") || (typeof value === "boolean" ? "" : "אין כללים"),
      ]
        .filter(Boolean)
        .join(" · ");
    }
    switch (type) {
      case "page":
        return value === true ? "נפתח בעמוד הטרד" : "נפתח בהודעות";
      case "map":
        return value === true ? "Gortex מחובר" : "בלי Gortex";
      case MEMORY:
        return String(text).trim().split("\n")[0]!.slice(0, 80) || "ריק";
      default:
        return undefined;
    }
  },
  below(node, desk) {
    const on = momentOf(node.type);
    if (!on) return askBelow(node, desk);
    const also = general(desk.reading.values, desk.see, desk.doc).filter((rule) => rule.on === on);
    return h(
      "div",
      {},
      also.length > 0 &&
        h("small", {}, `חלים כאן גם מההגדרות הכלליות: ${also.map((rule) => rule.name).join(", ")}`),
      h(
        "div",
        { class: "actions" },
        button("כלל חדש לרגע הזה", "plus", () => addRule(desk, emptyOn(on)), { class: "b" }),
      ),
    );
  },
  headline: (values, see) => {
    const n = rulesIn(values).filter(
      (rule) => isOwn(see.doc)(rule) && rule.enabled && rule.action !== "off",
    ).length;
    return n ? (n === 1 ? "כלל אחד" : `${n} כללים`) : "בלי כללים משלו";
  },
  tabs: [LOG, PREVIEW],
  main: {
    label: "כלל חדש",
    icon: "plus",
    run: (desk) =>
      desk.shell.sheet(
        "כלל חדש לטרד הזה",
        READY.filter((ready) => hasTurns(desk.base) || !isNew(ready, desk.see)).map((ready) =>
          h(
            "button",
            { type: "button", class: "item", onclick: () => addRule(desk, ready) },
            drawn("plus"),
            h(
              "span",
              { class: "grow" },
              h("strong", {}, ready.title),
              h("small", {}, ready.note.replace(ELSEWHERE, "")),
            ),
          ),
        ),
      ),
  },
  starts: rulesStart,
};
