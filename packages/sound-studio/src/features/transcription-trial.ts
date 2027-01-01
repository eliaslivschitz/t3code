import { trialAudio } from "./trial-audio.ts";
import { filesOf } from "../chain.ts";
import { rms } from "../dsp.ts";
import type { Graph, Params } from "../board.ts";
import { button, clock, fill, h, megabytes } from "../dom.ts";
import { Engine } from "../engine.ts";
import { phone } from "../native.ts";
import type { Note } from "../pipe.ts";
import { line, type Tab } from "../pipe-panel.ts";
import { DEFS, type Graph as SoundGraph, type GraphNode } from "../registry.ts";
import type { See } from "../see.ts";
import { Store } from "../store.ts";
import { SR, type TextItem } from "../types.ts";

interface Output {
  readonly audio?: boolean;
  readonly key: string;
  readonly other: boolean;
  readonly params: Params;
}
interface Trial {
  readonly graph: SoundGraph;
  readonly source: string;
  readonly accept: string;
  readonly outputs: Output[];
  readonly summary: boolean;
  readonly bytes: number;
}

/** Run the actual local Sound engine, keeping the terminal transcript before any model summary. */
export function filePlan(graph: Graph, see: See): Trial | Note {
  const session = graph.nodes.find((n) => n.type === "assistant-session");
  if (session) {
    const input = graph.wires.filter((w) => w.to === session.id);
    const source = graph.nodes.find((n) => n.id === input[0]?.from);
    const kind = source && DEFS.get(source.type)?.outputs.find((p) => p.id === input[0]?.out)?.kind;
    if (input.length !== 1 || (kind !== "audio" && kind !== "text"))
      return { node: session.id, text: "צריך לחבר לאסיסטנט נתיב שמע או טקסט אחד." };
    // End the graph before the provider. No live session, microphone, credentials or reply.
    const nodes = graph.nodes
      .filter((n) => n.type !== "assistant-reply")
      .map((n) =>
        n.type === "mic"
          ? { ...n, type: "file-source", params: {} }
          : n.type === "assistant-session"
            ? { ...n, type: "transcript-out", params: {} }
            : n,
      );
    const plan = filePlan({ nodes, wires: graph.wires.filter((w) => w.from !== session.id) }, see);
    if ("text" in plan) return plan;
    return {
      ...plan,
      outputs: plan.outputs.map((o) => (o.other ? o : { ...o, audio: kind === "audio" })),
    };
  }
  const sources = graph.nodes.filter((n) => n.type === "file-source");
  const source = sources[0];
  if (!source || sources.length !== 1) return { text: "צריך מקור קובץ אחד לניסוי." };
  const outputs: Output[] = [];
  const nodes: GraphNode[] = [];
  const summaries = new Set(
    graph.nodes.filter((n) => n.type === "transcript-summary").map((n) => n.id),
  );
  for (const node of graph.nodes) {
    const { id, type, params } = node;
    const problem = (text: string) => ({ text, node: id });
    if (type === "transcript-out" || type === "other-voices") {
      let input = graph.wires.find((w) => w.to === id);
      if (input && summaries.has(input.from)) {
        const summary = input.from;
        input = graph.wires.find((w) => w.to === summary);
      }
      if (!input || summaries.has(input.from)) return problem("צריך לחבר תמלול לפלט.");
      outputs.push({ key: `${input.from}.${input.out}`, other: type === "other-voices", params });
      continue;
    }
    if (type === "transcript-summary") continue;
    const kind = type === "file-source" ? "clip" : type;
    const def = DEFS.get(kind);
    if (!def || def.tool || def.role === "sink" || (def.role === "source" && id !== source.id))
      return problem("הכרטיס הזה אינו זמין בניסוי מקומי על קובץ אחד.");
    for (const port of def.inputs)
      if (!graph.wires.some((w) => w.to === id && w.in === port.id && !summaries.has(w.from)))
        return problem(`חסר חיבור לכניסת ${port.label}.`);
    if (
      def.voice &&
      !(type === "diarize" && !params.who) &&
      !see.recorded.some((v) => v.id === params.who && (v.word ? "word" : "person") === def.voice)
    )
      return problem("צריך לבחור הקלטת זיהוי ששמורה במכשיר הזה.");
    nodes.push({ ...node, type: kind, params: params as GraphNode["params"], device: "cpu" });
  }
  if (!outputs.some((o) => !o.other)) return { text: "צריך לחבר פלט תמלול." };
  const ids = new Set(nodes.map((n) => n.id));
  const wires = graph.wires.filter((w) => ids.has(w.from) && ids.has(w.to));
  const used = new Set(
    nodes.filter((n) => outputs.some((o) => o.key.startsWith(n.id + "."))).map((n) => n.id),
  );
  for (const id of used) for (const w of wires) if (w.to === id) used.add(w.from);
  const loose = nodes.find((n) => !used.has(n.id));
  if (loose) return { node: loose.id, text: "אין חיבור מהכרטיס לפלט התמלול." };
  const files = new Map(nodes.flatMap((node) => [...filesOf(node)]));
  const bytes = [...files.values()].reduce((sum, file) => sum + file.bytes, 0);
  return {
    graph: { nodes, wires },
    source: source.id,
    outputs,
    summary: summaries.size > 0,
    bytes,
    accept:
      source.params.accept === "video"
        ? "video/*"
        : source.params.accept === "audio"
          ? "audio/*"
          : "audio/*,video/*",
  };
}

const stamp = (seconds: number) =>
  new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace(".", ",");
export function renderTranscript(items: readonly TextItem[], params: Params) {
  return items
    .map(({ t0, t1, text, speaker }, i) => {
      const said = speaker === undefined ? text : `דובר ${speaker + 1} · ${text}`;
      if (params.format === "srt") return `${i + 1}\n${stamp(t0)} --> ${stamp(t1)}\n${said}\n`;
      const time = params.timestamps === false ? "" : `[${clock(t0)}] `;
      return time + said;
    })
    .join(params.format === "markdown" ? "\n\n" : "\n");
}

export const FILE_TRIAL: Tab = {
  id: "try",
  title: "ניסוי עם קובץ",
  open(desk) {
    const info = h("div", { class: "story" });
    const status = h("p", { role: "status" });
    const output = h("div", { class: "story" });
    const picker = h("input", { type: "file", hidden: true });
    const choose = button("בחירת קובץ", "upload", () => picker.click(), { class: "b main" });
    const cancel = button("ביטול", "close", () => desk.look(undefined), { class: "b" });
    const el = h(
      "div",
      { class: "pipe-state" },
      info,
      picker,
      h("div", { class: "actions" }, choose, cancel),
      status,
      output,
    );
    let busy = false;
    const update = () => {
      const plan = filePlan(desk.board.graph, desk.see);
      choose.disabled = busy || "text" in plan;
      cancel.hidden = !busy;
      if ("text" in plan) return fill(info, line(desk, plan));
      picker.accept = plan.accept;
      fill(
        info,
        desk.board.graph.nodes.some((n) => n.type === "assistant-session") &&
          h(
            "small",
            {},
            "בדיקת הקלטה במקום מיקרופון עד הכניסה לאסיסטנט. אין חיבור לספק או הפעלה לשיחה הבאה.",
          ),
        h(
          "small",
          {},
          "רק הדקה הראשונה של קובץ שמע או וידאו נתמך. הקריאה שקטה ואורכת עד דקה. הקובץ לא נשלח ולא נשמר.",
        ),
        plan.bytes > 0 &&
          h("small", {}, `הפעלה ראשונה עשויה להוריד מודלים בגודל ${megabytes(plan.bytes)}.`),
        plan.summary && h("small", {}, "מוצג התמלול לפני סיכום. הניסוי לא מפעיל מודל סיכום."),
      );
    };
    const run = async (file: File, plan: Trial) => {
      // Let the previous trial clear its own result before taking over the controls.
      desk.look(undefined);
      let engine: Engine | undefined;
      let url: string | undefined;
      let stopped = false;
      const controller = new AbortController();
      const release = async () => {
        if (engine) {
          const last = engine;
          engine = undefined;
          await last.cancel();
          last.graph = { nodes: [], wires: [] };
          last.trim();
        }
        if (url) URL.revokeObjectURL(url);
      };
      const stop = () => {
        stopped = true;
        controller.abort();
        busy = false;
        fill(status);
        fill(output);
        void release();
        update();
      };
      busy = true;
      const path = new Set<string>();
      const says = new Map<string, readonly [string, "" | "failed" | "off"]>();
      desk.look({ title: "ניסוי מקומי", path, says, stop });
      status.textContent = "קורא את הקובץ…";
      const show = () => {
        if (!engine || stopped) return;
        const done = !engine.running;
        const loading = [...engine.loads].map(
          ([label, { got, total }]) => `${label} · ${Math.round((100 * got) / total)}%`,
        );
        let problem = engine.problem;
        if (engine.head) path.add(plan.source);
        says.set(plan.source, [clock(engine.head / SR, true), ""]);
        for (const state of engine.states.values()) {
          const failed = state.status === "failed" || state.status === "missing";
          if (failed) problem ||= state.message;
          if (state.heard || state.status === "done") path.add(state.id);
          says.set(state.id, [
            state.message ||
              (state.status === "load" ? "טוען" : state.status === "done" ? "הסתיים" : "מעבד"),
            failed ? "failed" : "",
          ]);
        }
        if (done) {
          busy = false;
          fill(
            output,
            plan.outputs.map(({ key, other, params, audio }) => {
              if (audio) {
                const track = engine!.track(key);
                const level = h("p", {}, "לא התקבל שמע.");
                if (track?.samples)
                  void track
                    .read(0, track.samples)
                    .then((samples) => {
                      if (stopped) return;
                      const power = rms(samples);
                      level.textContent =
                        power > 0
                          ? `${clock(samples.length / SR, true)} · ${Math.round(20 * Math.log10(power))} dBFS`
                          : "התקבל שקט בלבד.";
                    })
                    .catch(() => {
                      level.textContent = "קריאת השמע נכשלה.";
                    });
                return h("div", {}, h("strong", {}, "שמע בכניסה לאסיסטנט"), level);
              }
              const text = renderTranscript(engine!.results?.text(key) ?? [], params);
              return h(
                "div",
                {},
                h("strong", {}, other ? "קולות אחרים" : "תמלול"),
                text
                  ? h("textarea", { readonly: true, rows: 8, value: text, dir: "auto" })
                  : h("p", {}, "לא התקבל טקסט."),
              );
            }),
          );
        }
        status.textContent =
          problem || loading.join(" · ") || (done ? "הניסוי הסתיים" : "מעבד את השמע…");
        desk.refresh();
        if (done) void release();
      };
      try {
        const audio = await trialAudio(file, controller.signal, (seconds) => {
          status.textContent = `קורא את הקובץ · ${clock(seconds)} מתוך דקה לכל היותר`;
        });
        if (stopped) return;
        const store = Store.temporary();
        const track = store.track("input");
        track.append(audio);
        await track.flush();
        if (stopped) return;
        url = URL.createObjectURL(new Blob([desk.shell.workerSource], { type: "text/javascript" }));
        engine = new Engine({
          store,
          worker: url,
          native: undefined,
          // Only what needs no microphone or processor of the phone: TinyASR, as its own code.
          tinyasr: phone?.tinyasr,
          voice: (id) => desk.see.recorded.find((v) => v.id === id)?.x ?? new Float32Array(0),
          onChange: show,
          onEvent: () => {},
        });
        await engine.file(
          plan.graph,
          {
            id: "trial",
            name: "ניסוי",
            created: Date.now(),
            samples: track.samples,
            source: "file",
          },
          track,
          new Map([[plan.source, track]]),
        );
      } catch (error) {
        if (stopped) return;
        busy = false;
        status.textContent = error instanceof Error ? error.message : "קריאת הקובץ נכשלה";
        await release();
        update();
      }
    };
    picker.onchange = () => {
      const file = picker.files?.[0];
      picker.value = "";
      const plan = filePlan(desk.board.graph, desk.see);
      if (file && !busy && !("text" in plan)) void run(file, plan);
    };
    return { el, update };
  },
};
