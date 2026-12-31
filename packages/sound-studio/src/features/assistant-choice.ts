import { assistantSnapshotKey } from "@t3tools/client-runtime/studio/changes";
import type { AssistantPipeline, Json } from "@t3tools/client-runtime/studio/protocol";
import { PORTABLE } from "@t3tools/sound-studio/chain";
import { sameCanvas } from "../bind.ts";
import { wiresOf, type Graph } from "../board.ts";
import { button, complain, fill, h, toast } from "../dom.ts";
import { line, type Tab } from "../pipe-panel.ts";
import type { Note, Values } from "../pipe.ts";
import { DEFS } from "../registry.ts";
import type { See } from "../see.ts";
import { shapeForAssistant } from "../steps.ts";
import { voicesFor, voicesOf } from "./dictation-voices.ts";

export const pipelineName = (graph: Graph) => {
  const title = graph.nodes.find((n) => n.type === "assistant-session")?.params.title;
  return typeof title === "string" ? title.trim().slice(0, 100) : "";
};

/** Resolve recordings only when activating on this device. Shared canvases keep references only. */
export function assistantChoice(
  graph: Graph,
  base: Values,
  see: See,
  id: string,
  name: string,
): AssistantPipeline | Note {
  const one = (type: string) => {
    const found = graph.nodes.filter((n) => n.type === type);
    return found.length === 1 ? found[0] : undefined;
  };
  const session = one("assistant-session"),
    reply = one("assistant-reply"),
    mic = one("mic");
  if (!mic || !session || !reply) return { text: "צריך מיקרופון אחד, אסיסטנט אחד ותגובה אחת." };
  if (!graph.wires.some((w) => w.from === session.id && w.to === reply.id))
    return { node: session.id, text: "צריך לחבר את האסיסטנט לתגובה." };
  const inputs = graph.wires.filter((w) => w.to === session.id);
  const input = inputs[0];
  const source = graph.nodes.find((n) => n.id === input?.from);
  const mode = source && DEFS.get(source.type)?.outputs.find((p) => p.id === input?.out)?.kind;
  if (inputs.length !== 1 || (mode !== "audio" && mode !== "text"))
    return { node: session.id, text: "צריך לחבר לאסיסטנט נתיב שמע או טקסט אחד." };
  const { wakeMode, provider, instructions } = session.params;
  if (wakeMode === "keyword" && !graph.nodes.some((n) => n.type === "keyword"))
    return { node: session.id, text: "צריך לחבר מילת הפעלה לתנאי המעבר או לבחור פתיחה ישירה." };
  const ids: string[] = [];
  for (const { id: node, type, params } of graph.nodes) {
    if (
      type === "punctuate" ||
      (!["mic", "assistant-session", "assistant-reply", "other-voices"].includes(type) &&
        !PORTABLE.includes(type))
    )
      return { node, text: "השלב הזה לא זמין בשיחה חיה במכשיר. צריך להחליף אותו או להסיר אותו." };
    const kind = DEFS.get(type)?.voice;
    if (!kind || (type === "diarize" && !params.who)) continue;
    const who = voicesOf(see, kind).find(([key]) => key === params.who)?.[0];
    if (!who)
      return {
        node,
        text:
          kind === "word" ? "צריך לבחור הקלטה של מילת הפעלה." : "צריך לבחור קול שמור לזיהוי הדובר.",
      };
    ids.push(who);
  }
  const nodes = graph.nodes
    .filter((n) => n !== mic && n !== session && n !== reply)
    .map((n) => ({ id: n.id, type: n.type, params: n.params as Record<string, Json> }));
  const wires = graph.wires
    .filter((w) => w.from !== session.id)
    .map((w) => ({
      ...w,
      from: w.from === mic.id ? "mic" : w.from,
      to: w.to === session.id ? (mode === "text" ? "draft" : "engine") : w.to,
    }));
  if (mode === "audio") wires.push(...wiresOf(["engine > draft"]));
  const steps = { nodes, wires, voices: voicesFor(ids, base, see) };
  const [problem] = shapeForAssistant(steps, mode).problems;
  if (problem) return { node: problem.id, text: problem.message };
  return {
    id,
    name,
    mode,
    steps,
    speak: reply.params.speak !== false,
    instructions: typeof instructions === "string" ? instructions.trim() : "",
    ...(provider === "openai" || provider === "gemini" ? { provider } : {}),
  };
}

const APPLIED = "נבחר לשיחות במכשיר";
/** An active choice is a local copy. Only the user can replace it for future calls. */
export function assistantState(see: See, id: string, name: string, graph: Graph, base: Values) {
  const active = see.get("assistant.active");
  if (!active?.id || active.id !== id) return undefined;
  if (!active.snapshot) return "הגרסה הפעילה אינה ניתנת לאימות";
  const now = assistantChoice(graph, base, see, id, name);
  if ("text" in now || active.name !== name || active.snapshot !== assistantSnapshotKey(now))
    return "נדרשת הפעלה מחדש";
  return APPLIED;
}

export function currentAssistant(see: See) {
  const active = see.get("assistant.active");
  if (active === undefined) return "בודק איזה פייפליין פעיל במכשיר…";
  if (active && !active.id) return "הבחירה השמורה פגומה. צריך לבחור מחדש או לחזור לשיחה ישירה.";
  return active ? `פעיל במכשיר הזה · ${active.name}` : "שיחה ישירה בלי פייפליין";
}

export const CHOICE: Tab = {
  id: "assistant",
  title: "פייפליין לשיחה",
  open(desk) {
    const summary = h("div", { class: "pipe-summary" });
    const el = h("div", { class: "pipe-state" }, summary);
    let busy = false;
    const select = async (choice: AssistantPipeline | null) => {
      if (busy) return;
      busy = true;
      update();
      try {
        await desk.server.ask("assistant.select", choice, { env: null });
        toast(
          choice ? `בשיחה הבאה · ${choice.name}` : "השיחה הבאה תהיה ישירה בלי סינון של הסטודיו",
        );
      } catch (error) {
        complain(error);
      } finally {
        busy = false;
        update();
      }
    };
    const update = () => {
      if (!desk.server.has("assistant.select"))
        return fill(summary, "כדי לבחור פייפליין לשיחה צריך לעדכן את האפליקציה.");
      const active = desk.see.get("assistant.active");
      const { graph } = desk.board;
      const saved = desk.saved.find((item) => sameCanvas(item.graph, graph));
      const name = saved?.name || pipelineName(graph) || desk.docTitle || "אסיסטנט קולי";
      const choice =
        desk.base && desk.doc
          ? assistantChoice(graph, desk.base, desk.see, saved?.id ?? desk.doc, name)
          : null;
      const disabled = busy || active === undefined;
      const option = (id: string, title: string, next: Graph, note?: string) => {
        const state = assistantState(desk.see, id, title, next, desk.base ?? {});
        const chosen = state === APPLIED;
        return h(
          "button",
          {
            type: "button",
            class: `item${chosen ? " on" : ""}`,
            disabled,
            onclick: () => {
              const candidate = assistantChoice(next, desk.base ?? {}, desk.see, id, title);
              if ("text" in candidate) return toast(candidate.text);
              void select(candidate);
            },
          },
          h(
            "span",
            { class: "grow" },
            h("strong", {}, chosen ? "✓ " + title : title),
            !chosen && state && h("small", { class: "warn" }, state),
            note && h("small", {}, note),
          ),
        );
      };
      const templates = desk.pipe.docs!.starts;
      const current = assistantState(desk.see, saved?.id ?? desk.doc, name, graph, desk.base ?? {});
      fill(
        summary,
        h("h3", {}, currentAssistant(desk.see)),
        h(
          "p",
          { class: "dim small" },
          "הבחירה נשמרת במכשיר הזה לשיחות הבאות. אחרי עריכה צריך להפעיל מחדש כדי לעדכן את הבחירה.",
        ),
        choice && h("h3", {}, `בקנבס · ${name}`),
        current && h("small", { class: current === APPLIED ? "dim" : "warn" }, current),
        choice &&
          ("text" in choice
            ? line(desk, choice, { look: "warn" })
            : [
                h(
                  "p",
                  {},
                  choice.mode === "text"
                    ? "לספק השיחה יישלח התמלול המקומי בלבד."
                    : "לספק השיחה יישלח השמע שיוצא מהפייפליין.",
                ),
                h(
                  "div",
                  { class: "actions" },
                  button("להפעיל מהשיחה הבאה", "check", () => void select(choice), {
                    class: "b main",
                    disabled,
                  }),
                ),
              ]),
        desk.saved.length > 0 && h("h3", {}, "בחירה מהשמורים"),
        desk.saved.map((item) => option(item.id, item.name, item.graph)),
        h("h3", {}, "בחירת תבנית לשיחה"),
        templates.map((item) =>
          option(
            "template:" + item.title,
            item.title,
            item.graph(desk.see, desk.base ?? {}, false),
            item.note,
          ),
        ),
        h(
          "div",
          { class: "actions" },
          button("פתיחה לעריכה", "boards", () => desk.shell.boards(), {
            class: "b",
            disabled: busy,
          }),
          active &&
            button("שמע ישיר בלי סינון הסטודיו", "mic", () => void select(null), {
              class: "b",
              disabled,
            }),
        ),
      );
    };
    return { el, update };
  },
};
