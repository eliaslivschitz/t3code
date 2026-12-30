import type {
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentStep,
} from "@t3tools/contracts/adaptiveDevelopment";
import type { StudioOps } from "@t3tools/client-runtime/studio/protocol";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import { button, fill, h, icon } from "../dom.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import type { TabView } from "../pipe-panel.ts";
import { actions } from "./development-graph.ts";

type Decision = StudioOps["development.decide"]["output"];
type Visit = { step: AdaptiveDevelopmentStep; result: Decision };
const labels = {
  next: "המשך",
  revise: "חזרה לתיקון",
  clarify: "חסר מידע",
  permission: "חסרה הרשאה",
  evidence: "נדרשת תוצאה לאימות",
} satisfies Record<Decision["choice"], string>;

function summary({ result }: Visit) {
  if (result.choice === "next" && !result.next) return "סיום";
  const target = result.next ? " · " + result.next.title : "";
  return labels[result.choice] + target;
}

const metrics = ({ model, engine, confidence, ms }: Decision) =>
  [
    engine,
    model,
    Math.round(ms) + " ms",
    "ביטחון המודל " + Math.round(confidence * 100) + "%",
  ].join(" · ");

export function developmentTrial(
  desk: PipeDesk,
  draft: () => AdaptiveDevelopmentPipeline | undefined,
): TabView {
  const { server, shell } = desk;
  const prompt = h("textarea", {
    id: "development-prompt",
    rows: 4,
    dir: "auto",
    maxlength: 8000,
    placeholder: "למשל, הוסף חיפוש לרשימה ובדוק מה קורה כשאין תוצאות",
  });
  const status = h("div", { role: "status", class: "said" }),
    log = h("div"),
    controls = h("div", { class: "actions" }),
    manual = h("div", { class: "actions" });
  const input = h(
    "div",
    { class: "field" },
    h("label", { for: prompt.id }, "מה תרצה לנסות?"),
    prompt,
    h(
      "small",
      {},
      "מנוע ההחלטות מקבל את הפרומפט ואת שלבי הטיוטה. הניסוי בודק את המסלול בלי להריץ כלים או לשנות קבצים.",
    ),
  );
  const edit = button(
    "עריכת הפרומפט",
    "edit",
    () => {
      input.hidden = false;
      edit.hidden = true;
      prompt.focus();
    },
    { class: "b quiet" },
  );
  const el = h("div", {}, input, controls, status, log, manual);
  let current: AdaptiveDevelopmentPipeline | undefined,
    env = server.env,
    doc = desk.doc;
  let controller: AbortController | undefined;
  let visits: Visit[] = [];
  const active = () => !!controller;
  const card = (id: string) =>
    desk.board.graph.nodes.find((n) => n.type === "step" && n.id.replace(/^step\//, "") === id)
      ?.id ?? "step/" + id;
  const unavailable = () =>
    !current
      ? (desk.reading.problems[0]?.text ?? "ממתינים לטעינת השיטה")
      : !server.has("development.decide")
        ? "כדי לנסות עם מודל צריך לעדכן את האפליקציה"
        : !server.here?.can.operate
          ? "אין הרשאה להפעיל מודל בחיבור הזה"
          : undefined;
  let lastReason: string | undefined;
  function buttons() {
    prompt.disabled = active();
    const reason = unavailable();
    lastReason = reason;
    edit.hidden = active() || !input.hidden;
    fill(
      controls,
      active()
        ? button(
            "עצירת הניסוי",
            "stop",
            () => {
              stop();
              desk.look(undefined);
            },
            { class: "b" },
          )
        : button(visits.length ? "הרצה נוספת" : "הרצה עם מודל", "play", () => void start(), {
            class: "b main",
            disabled: !!reason || !prompt.value.trim(),
          }),
      edit,
      reason && h("small", { class: "warn" }, reason),
    );
    fill(
      manual,
      !active() &&
        current &&
        button("מעבר ידני בין השלבים", "branch", () => void walk([]), { class: "b quiet" }),
    );
  }
  function stop() {
    if (!controller) return;
    controller.abort();
    controller = undefined;
    input.hidden = visits.length > 0;
    status.textContent = "הניסוי נעצר";
    buttons();
  }
  function drawLog() {
    fill(
      log,
      visits.length > 0 &&
        h(
          "details",
          {},
          h("summary", {}, "הפרומפט שנבדק"),
          h("p", { dir: "auto", style: "overflow-wrap:anywhere" }, prompt.value),
        ),
      visits.map((entry, i) =>
        h(
          "button",
          {
            type: "button",
            class: "item",
            onclick: () => {
              if (shell.narrow.matches) shell.toggleResults(false);
              shell.canvas.reveal(card(entry.step.id));
            },
          },
          h(
            "span",
            { class: "grow" },
            h(
              "strong",
              {},
              i + 1 + " · " + actions[entry.step.action] + " · ",
              h("bdi", {}, entry.step.title),
            ),
            h("small", { class: entry.result.choice === "next" ? "" : "warn" }, summary(entry)),
            h("small", {}, metrics(entry.result)),
          ),
          icon("next"),
        ),
      ),
    );
  }
  function paint(title: string, waiting?: AdaptiveDevelopmentStep, finished = false) {
    const path = new Set(["start"]);
    const says = new Map<string, readonly [string, "" | "slow" | "failed"]>();
    const taken = new Map<string, Set<string>>([["start", new Set(["next"])]]);
    for (const v of visits) {
      const id = card(v.step.id),
        choice = v.result.choice;
      path.add(id);
      says.set(id, [
        labels[choice] + " · " + Math.round(v.result.confidence * 100) + "%",
        choice === "next" ? "" : "slow",
      ]);
      if (choice === "next" || choice === "revise") {
        if (!taken.has(id)) taken.set(id, new Set());
        taken.get(id)!.add(choice);
        const target = desk.board.graph.wires.find((w) => w.from === id && w.out === choice)?.to;
        if (target && desk.board.node(target)?.type === "return") {
          path.add(target);
          says.set(target, ["חזרה לתיקון", "slow"]);
        }
      }
    }
    if (waiting) {
      const id = card(waiting.id);
      path.add(id);
      says.set(id, [active() ? "ממתין להחלטת המודל…" : "הניסוי נעצר", active() ? "" : "failed"]);
    }
    if (finished) {
      path.add("finish");
      says.set("finish", ["הניסוי הסתיים", ""]);
    }
    const run: Run = {
      title,
      path,
      says,
      took: (w) => taken.get(w.from)?.has(w.out) ?? false,
      details: () => desk.openTab("try"),
      above: (id) => {
        const rows = visits.filter((v) => card(v.step.id) === id);
        return rows.length
          ? h(
              "div",
              { class: "story" },
              rows.map((v) =>
                h("p", {}, h("strong", {}, summary(v)), h("small", {}, metrics(v.result))),
              ),
            )
          : undefined;
      },
      ...(active() ? { stop } : {}),
    };
    desk.look(run);
    if (waiting || finished) shell.canvas.reveal(waiting ? card(waiting.id) : "finish");
  }
  async function start() {
    const pipeline = current,
      goal = prompt.value.trim();
    if (!pipeline || !goal || active() || unavailable()) return;
    const target = env,
      task = new AbortController();
    visits = [];
    drawLog();
    controller = task;
    input.hidden = true;
    buttons();
    if (shell.narrow.matches) shell.toggleResults(false);
    const outcomes: ("next" | "revise")[] = [];
    let step = pipeline.steps.find((s) => s.id === pipeline.entry)!;
    let revisions = 0;
    try {
      for (;;) {
        status.textContent = "שלב " + (visits.length + 1) + " · " + step.title;
        paint("שלב " + (visits.length + 1) + " · " + actions[step.action] + " · פירוט", step);
        const result: Decision = await server.ask(
          "development.decide",
          { pipeline, prompt: goal, outcomes: [...outcomes] },
          { env: target, signal: task.signal },
        );
        if (task.signal.aborted || controller !== task) return;
        if (server.env !== target || desk.doc !== doc) {
          stop();
          return;
        }
        visits.push({ step, result });
        drawLog();
        const { choice, next } = result;
        const done = choice === "next" && !next;
        const blocked = choice !== "next" && choice !== "revise";
        const limit = choice === "revise" && ++revisions > 2;
        if (done || blocked || limit || !next) {
          controller = undefined;
          const label = done ? "הניסוי הסתיים" : limit ? "עצירה אחרי שלוש חזרות" : labels[choice];
          status.textContent = label + " · " + visits.length + " החלטות";
          buttons();
          paint(label + " · פירוט", undefined, done);
          return;
        }
        outcomes.push(choice);
        step = next;
      }
    } catch (error) {
      if (task.signal.aborted || controller !== task) return;
      controller = undefined;
      input.hidden = false;
      status.textContent = error instanceof Error ? error.message : "לא התקבלה תשובה מהמנוע";
      buttons();
      paint("הניסוי נכשל · פירוט", step);
    }
  }
  async function walk(outcomes: ("next" | "revise")[]) {
    const pipeline = current;
    if (!pipeline || active()) return;
    input.hidden = false;
    const task = new AbortController();
    controller = task;
    buttons();
    try {
      const step = await server.ask(
        "development.try",
        { pipeline, outcomes },
        { signal: task.signal },
      );
      if (task.signal.aborted) return;
      controller = undefined;
      visits = [];
      drawLog();
      buttons();
      const id = step ? card(step.id) : "finish";
      status.textContent = step ? "מעבר ידני · " + step.title : "המסלול הסתיים";
      desk.look({
        title: status.textContent,
        path: new Set([id]),
        says: new Map([[id, [step ? actions[step.action] : "סיום", ""]]]),
      });
      fill(
        manual,
        step &&
          outcomes.length < 256 && [
            button(
              step.next === null ? "סיום" : "המשך",
              "next",
              () => void walk([...outcomes, "next"]),
              { class: "b" },
            ),
            step.revise &&
              button("נדרש תיקון", "undo", () => void walk([...outcomes, "revise"]), {
                class: "b",
              }),
          ],
        button("מהתחלה", "retry", () => void walk([]), { class: "b quiet" }),
      );
    } catch (error) {
      if (task.signal.aborted) return;
      controller = undefined;
      status.textContent = error instanceof Error ? error.message : "הניסוי נכשל";
      buttons();
    }
  }
  function update() {
    const next = draft();
    if (doc === desk.doc && env === server.env && equalJson(current ?? null, next ?? null)) {
      if (lastReason !== unavailable()) buttons();
      return;
    }
    stop();
    if (doc !== desk.doc || env !== server.env) prompt.value = "";
    current = next;
    input.hidden = false;
    doc = desk.doc;
    env = server.env;
    visits = [];
    drawLog();
    status.textContent = "";
    buttons();
  }
  prompt.oninput = () => {
    if (visits.length || desk.run?.details) {
      visits = [];
      drawLog();
      desk.look(undefined);
    }
    status.textContent = "";
    buttons();
  };
  buttons();
  update();
  return { el, update };
}
