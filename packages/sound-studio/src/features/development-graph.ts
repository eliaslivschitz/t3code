import type {
  AdaptiveDevelopmentAction,
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentStep,
} from "@t3tools/contracts/adaptiveDevelopment";
import { COLUMN, kitOf, ROW, tidy, wireProblem, type Graph, type NodeDef } from "../board.ts";
import type { Note } from "../pipe.ts";

export const actions = {
  plan: "תכנון",
  execute: "ביצוע",
  reassess: "הערכה מחדש",
  verify: "אימות",
} satisfies Record<AdaptiveDevelopmentAction, string>;
export const isAction = (value: unknown): value is AdaptiveDevelopmentAction =>
  typeof value === "string" && Object.hasOwn(actions, value);

const input = { id: "in", kind: "step", label: "כניסה", many: true } as const;
const next = { id: "next", kind: "step", label: "המשך", one: true } as const;
const nodes: readonly NodeDef[] = [
  {
    type: "start",
    group: "flow",
    title: "בחירת השיטה",
    icon: "play",
    hint: "מתי כדאי לבחור בשיטה הזאת",
    fixed: true,
    single: true,
    main: true,
    inputs: [],
    outputs: [next],
    fields: [
      {
        id: "description",
        type: "area",
        label: "מתי להשתמש",
        placeholder: "תיאור השיטה",
        value: "",
      },
    ],
  },
  {
    type: "step",
    group: "flow",
    title: "שלב פיתוח",
    icon: "edit",
    hint: "ממשיכים לשלב הבא או בוחרים במסלול התיקון כשצריך לשנות את התוכנית.",
    inputs: [{ ...input, takes: ["revision"] }],
    outputs: [
      next,
      {
        id: "revise",
        kind: "revision",
        label: "נדרש תיקון",
        aside: true,
        one: true,
        optional: true,
      },
    ],
    fields: [
      { id: "title", type: "text", label: "שם השלב", placeholder: "מה עושים כאן", value: "" },
      {
        id: "action",
        type: "select",
        label: "פעולה",
        options: Object.entries(actions),
        value: "execute",
      },
    ],
  },
  {
    type: "return",
    group: "flow",
    title: "חזרה לשלב",
    icon: "undo",
    hint: "מחברים את מסלול התיקון לכאן ובוחרים לאיזה שלב לחזור.",
    inputs: [{ ...input, kind: "revision", label: "תיקון" }],
    outputs: [],
    fields: [
      {
        type: "select",
        id: "target",
        label: "חזרה אל",
        value: "",
        options: ({ targets }) =>
          Array.isArray(targets)
            ? targets.filter(
                (pair): pair is [string, string] =>
                  Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string",
              )
            : [],
      },
    ],
  },
  {
    type: "finish",
    group: "flow",
    title: "סיום",
    icon: "check",
    hint: "המסלול הסתיים",
    fixed: true,
    single: true,
    inputs: [input],
    outputs: [],
    fields: [],
  },
];

export const developmentKit = kitOf({
  nodes,
  groups: [["flow", "שיטת הפיתוח"]],
  kinds: {
    step: { name: "שלב", color: "--audio" },
    revision: { name: "תיקון", color: "--gate" },
  },
});

const stepId = (id: string) => id.replace(/^step\//, "");
export function updateTargets(graph: Graph) {
  const targets = graph.nodes
    .filter((n) => n.type === "step")
    .map((n) => [n.id, String(n.params.title || stepId(n.id))]);
  for (const node of graph.nodes) if (node.type === "return") node.params.targets = targets;
}

export function developmentGraph(pipeline: AdaptiveDevelopmentPipeline): Graph {
  const graph: Graph = {
    nodes: [
      { id: "start", type: "start", x: 0, y: 0, params: { description: pipeline.description } },
    ],
    wires: [{ from: "start", out: "next", to: "step/" + pipeline.entry, in: "in" }],
  };
  for (const { id, title, action, next } of pipeline.steps) {
    const from = "step/" + id;
    graph.nodes.push({ id: from, type: "step", x: 0, y: 0, params: { title, action } });
    graph.wires.push({
      from,
      out: "next",
      to: next === null ? "finish" : "step/" + next,
      in: "in",
    });
  }
  graph.nodes.push({ id: "finish", type: "finish", x: 0, y: 0, params: {} });
  // Board layout requires a DAG. A return card represents a revision back to an earlier step.
  for (const { id, revise } of pipeline.steps) {
    if (revise === undefined) continue;
    const from = "step/" + id,
      target = "step/" + revise;
    const direct = { from, out: "revise", to: target, in: "in" };
    if (!wireProblem(developmentKit, graph, direct)) {
      graph.wires.push(direct);
      continue;
    }
    const to = "return/" + revise;
    if (!graph.nodes.some((n) => n.id === to))
      graph.nodes.push({ id: to, type: "return", x: COLUMN, y: 0, params: { target } });
    graph.wires.push({ from, out: "revise", to, in: "in" });
  }
  updateTargets(graph);
  tidy(
    graph,
    () => ROW,
    (id) => !id.startsWith("return/"),
  );
  return graph;
}

export function readDevelopmentGraph(graph: Graph, base: AdaptiveDevelopmentPipeline) {
  const problems: Note[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const destination = (node: string, out: "next" | "revise") => {
    const wires = graph.wires.filter((w) => w.from === node && w.out === out);
    if (!wires.length && out === "revise") return undefined;
    const target = byId.get(wires[0]?.to ?? "");
    if (target?.type === "finish" && out === "next" && node !== "start" && wires.length === 1)
      return null;
    const step =
      out === "revise" && target?.type === "return"
        ? byId.get(String(target.params.target))
        : target;
    if (step?.type === "step" && wires.length === 1) return stepId(step.id);
    problems.push({ node, text: out === "next" ? "צריך לחבר המשך אחד" : "צריך לבחור שלב לתיקון" });
    return undefined;
  };
  const description = String(byId.get("start")?.params.description ?? "").trim();
  if (!description) problems.push({ node: "start", text: "צריך לתאר מתי להשתמש בשיטה" });
  const entry = destination("start", "next");
  const steps: AdaptiveDevelopmentStep[] = [];
  for (const { id, type, params } of graph.nodes) {
    if (type === "return" && !graph.wires.some((w) => w.to === id))
      problems.push({ node: id, text: "צריך לחבר מסלול תיקון או להסיר את החזרה" });
    if (type !== "step") continue;
    const title = String(params.title ?? "").trim(),
      action = params.action;
    if (!title) problems.push({ node: id, text: "צריך לתת שם לשלב" });
    if (!isAction(action)) {
      problems.push({ node: id, text: "צריך לבחור פעולה מוכרת" });
      continue;
    }
    const next = destination(id, "next"),
      revise = destination(id, "revise");
    steps.push({
      id: stepId(id),
      title,
      action,
      next: next ?? null,
      ...(revise ? { revise } : {}),
    });
  }
  const pipeline: AdaptiveDevelopmentPipeline = {
    ...base,
    description,
    entry: entry ?? base.entry,
    steps,
  };
  const reachable = new Set([pipeline.entry]);
  for (const id of reachable) {
    const step = steps.find((s) => s.id === id);
    if (step?.next) reachable.add(step.next);
    if (step?.revise) reachable.add(step.revise);
  }
  for (const node of graph.nodes) {
    if (node.type === "step" && !reachable.has(stepId(node.id)))
      problems.push({ node: node.id, text: "אין מסלול שמגיע לשלב הזה" });
  }
  return { pipeline, problems };
}
