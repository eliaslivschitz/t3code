import type {
  ADAPTIVE_DEVELOPMENT_PUBLICATIONS,
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentPublication,
} from "@t3tools/contracts/adaptiveDevelopment";
import type { STUDIO_CANVAS_MAX_LENGTH } from "@t3tools/contracts/studioCanvases";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import { freshId } from "../board.ts";
import { select } from "../fields.ts";
import { button, complain, fill, h, toast } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { Pipe, Values } from "../pipe.ts";
import type { Preset } from "../shell.ts";
import {
  actions,
  developmentGraph,
  developmentKit,
  isAction,
  readDevelopmentGraph,
  updateTargets,
} from "./development-graph.ts";

const DRAFTS = "development.drafts",
  TEMPLATE = "development.template";
const PUBLISHED: typeof ADAPTIVE_DEVELOPMENT_PUBLICATIONS = "development.published";
const MAX_LENGTH: typeof STUDIO_CANVAS_MAX_LENGTH = 64_000;
const drafts = (values: Values) => (values[DRAFTS] ?? []) as readonly AdaptiveDevelopmentPipeline[];
const publications = (values: Values) =>
  (values[PUBLISHED] ?? []) as readonly AdaptiveDevelopmentPublication[];
const template = (values: Values) => values[TEMPLATE] as AdaptiveDevelopmentPipeline;
const history = (values: Values, doc: string) =>
  publications(values).find((p) => p.id === doc)?.versions ??
  (doc === template(values)?.id ? [template(values)] : []);
function draft(values: Values, doc: string) {
  const original = template(values);
  return (
    history(values, doc).at(-1) ??
    drafts(values).find((p) => p.id === doc) ?? { ...original, id: doc || original.id }
  );
}

const launch: Tab = {
  id: "launch",
  title: "שיחה חדשה",
  open(desk) {
    const { server } = desk;
    const el = h("div"),
      goal = h("textarea", { rows: 4, dir: "auto", id: "development-goal" });
    let target = "",
      project = "",
      version = "",
      sending = false;
    const availability = h("small"),
      skill = h("small");
    let publicationsHere: { env: string; values: Values } | undefined;
    let unavailable = false;
    const watchTarget = () => {
      const env = server.env;
      publicationsHere = undefined;
      unavailable = false;
      update();
      if (!env) return () => {};
      const versions = server.watch(
        "canvases",
        { paths: [TEMPLATE, PUBLISHED] },
        (values) => {
          publicationsHere = { env, values };
          unavailable = false;
          update();
        },
        () => {
          publicationsHere = undefined;
          unavailable = true;
          update();
        },
        env,
      );
      let stop: (() => void) | undefined;
      const unknown = () => {
        availability.textContent = "לא אושרה זמינות תהליך הפיתוח בשרת";
      };
      unknown();
      const unknownSkill = () => {
        skill.textContent = "זמינות הסקיל בפרויקט לא אומתה";
      };
      unknownSkill();
      const skills = server.has("tools.skills")
        ? server.watch(
            "tools.skills",
            null,
            (names) => {
              skill.textContent = names.includes("adaptive-development")
                ? "הסקיל מופיע בספרייה. הזמינות תלויה בפרויקט ובסוכן."
                : "הסקיל לא מופיע בספרייה. ייתכן שהוא זמין מתוך הפרויקט.";
            },
            unknownSkill,
          )
        : undefined;
      const settings = server.watch(
        "settings",
        { paths: ["workflowsEnabled"] },
        (values) => {
          stop?.();
          if (values.workflowsEnabled === false) {
            availability.textContent =
              "Workflows כבוי. אפשר להפעיל אותו בלשונית Labs בהגדרות המחשב.";
            return;
          }
          unknown();
          stop = server.watch(
            "workflows",
            null,
            (items) => {
              availability.textContent = items.some((w) => w.name === "t3-adaptive-development")
                ? "תהליך הפיתוח זמין בשרת"
                : "תהליך הפיתוח לא מופיע בשרת";
            },
            unknown,
          );
        },
        unknown,
      );
      return () => {
        versions();
        publicationsHere = undefined;
        settings();
        skills?.();
        stop?.();
      };
    };
    const follow = () => {
      let stop = watchTarget();
      const off = server.onEnv((moved) => {
        if (!moved) return;
        stop();
        stop = watchTarget();
      });
      return () => {
        off();
        stop();
      };
    };
    const update = () => {
      const env = server.env,
        doc = desk.doc;
      const snapshot = publicationsHere;
      if (!env || snapshot?.env !== env)
        return fill(
          el,
          unavailable
            ? "לא ניתן לאמת גרסאות במחשב הזה. פתחו שוב את הלשונית כדי לנסות שנית."
            : "ממתינים לטעינת השיטה",
        );
      const published = history(snapshot.values, doc);
      if (!published.length) return fill(el, "כדי להתחיל שיחה בשיטה הזאת צריך לפרסם גרסה.");
      const key = JSON.stringify([env, doc]);
      if (target !== key) {
        target = key;
        version = project = "";
      }
      const projects = desk.see.projects();
      if (!projects.some(([id]) => id === project)) project = "";
      const chosen = version
        ? published.find((p) => String(p.version) === version)
        : published.at(-1);
      if (!chosen)
        return fill(
          el,
          "הגרסה שבחרת כבר אינה זמינה.",
          button("לבחירת גרסה אחרת", "retry", () => {
            version = "";
            update();
          }),
        );
      version = String(chosen.version);
      const focused = goal === document.activeElement;
      const instruction = `$adaptive-development · pipeline=${chosen.id} · version=${chosen.version}`;
      const start = button(
        "לשלוח בשיחה חדשה",
        "send",
        async () => {
          const text = goal.value.trim();
          if (
            !text ||
            !project ||
            sending ||
            target !== key ||
            snapshot !== publicationsHere ||
            server.env !== env ||
            desk.doc !== doc
          )
            return;
          sending = true;
          start.disabled = true;
          try {
            const result = await server.ask(
              "threads.start",
              {
                projectId: project,
                title: text.slice(0, 60),
                text: instruction + "\n" + text,
              },
              { env },
            );
            if (target === key && goal.value.trim() === text) goal.value = "";
            toast("השיחה נוצרה", {
              label: "לפתוח",
              run: () =>
                void server
                  .ask("app.open", { to: "thread", id: result.id }, { env })
                  .catch(complain),
            });
          } catch (error) {
            complain(error);
          } finally {
            sending = false;
            update();
          }
        },
        { class: "b main" },
      );
      const enable = () => {
        start.disabled =
          sending ||
          !goal.value.trim() ||
          !project ||
          !server.here?.can.operate ||
          !server.has("threads.start");
      };
      goal.oninput = enable;
      enable();
      fill(
        el,
        h(
          "div",
          { class: "field" },
          h("label", { for: "development-version" }, "גרסה שפורסמה"),
          select(
            "development-version",
            [...published].reverse().map((p) => [String(p.version), `גרסה ${p.version}`]),
            version,
            (v) => {
              version = v;
              update();
            },
          ),
          h("small", {}, chosen.description),
          availability,
          h(
            "div",
            { class: "row" },
            skill,
            server.has("app.open") &&
              button(
                "סקילים",
                "link",
                () =>
                  void server
                    .ask("app.open", { to: "settings", page: "skills" }, { env })
                    .catch(complain),
                { class: "b quiet small" },
              ),
          ),
          desk.dirty && h("p", { class: "said" }, "השינויים בטיוטה לא ייכללו בשיחה."),
          h("label", { for: "development-project" }, "פרויקט"),
          select("development-project", [["", "בחירת פרויקט"], ...projects], project, (v) => {
            project = v;
            enable();
          }),
          h("label", { for: goal.id }, "מטרת הפיתוח"),
          goal,
          h(
            "small",
            {},
            "השורה תבקש מסוכן ברירת המחדל להשתמש בסקיל. אפשר להעתיק אותה גם לשיחה קיימת.",
          ),
          h("code", { dir: "ltr", style: "overflow-wrap:anywhere" }, instruction),
          !server.here?.can.operate || !server.has("threads.start")
            ? h("p", {}, "אין אפשרות לפתוח שיחה בחיבור הזה.")
            : start,
        ),
      );
      if (focused) goal.focus({ preventScroll: true });
    };
    return { el, update, follow };
  },
};

const versions: Tab = {
  id: "versions",
  title: "גרסאות",
  open(desk) {
    const el = h("div");
    const update = () => {
      if (!desk.base) return;
      const current = history(desk.base, desk.doc).at(-1);
      fill(
        el,
        h("h3", {}, current ? `גרסה פעילה · ${current.version}` : "עוד לא פורסמה גרסה"),
        h(
          "p",
          {},
          "הבחירה טוענת את השלבים לעריכה ולניסוי. פרסום ישפיע על ריצות חדשות במחשב הנבחר. ריצה שהתחילה תמשיך בגרסה שלה.",
        ),
        desk.presets.map((p) =>
          h(
            "button",
            { type: "button", class: "item", onclick: () => desk.shell.load(p.graph()) },
            h("span", {}, h("strong", {}, p.title), h("small", {}, p.note)),
          ),
        ),
      );
    };
    update();
    return { el, update };
  },
};

const trial: Tab = {
  id: "try",
  title: "ניסוי",
  open(desk) {
    const el = h("div");
    let current: AdaptiveDevelopmentPipeline | undefined;
    let request = 0;
    const walk = async (outcomes: readonly ("next" | "revise")[]) => {
      if (!current) return;
      const token = ++request;
      try {
        const step = await desk.server.ask("development.try", { pipeline: current, outcomes });
        if (token !== request) return;
        const active = step ? "step/" + step.id : "finish";
        desk.look({
          title: step ? `ניסוי · ${step.title}` : "המסלול הסתיים",
          path: new Set([active]),
          says: new Map([[active, [step ? actions[step.action] : "סיום", ""]]]),
        });
        const again = button("מהתחלה", "undo", () => void walk([]));
        fill(
          el,
          h("p", {}, "ניסוי מקומי בלבד. הפעולות והכלים לא יופעלו."),
          step ? h("h3", {}, step.title) : h("h3", {}, "המסלול הסתיים"),
          step && h("p", {}, actions[step.action]),
          step &&
            outcomes.length < 256 && [
              button(
                step.next === null ? "סיום" : "המשך",
                "next",
                () => void walk([...outcomes, "next"]),
              ),
              step.revise && button("נדרש תיקון", "undo", () => void walk([...outcomes, "revise"])),
            ],
          outcomes.length > 0 && again,
        );
      } catch (error) {
        if (token === request) complain(error);
      }
    };
    const update = () => {
      const { values, problems } = desk.reading;
      const next = values[TEMPLATE] && !problems.length ? draft(values, desk.doc) : undefined;
      if (next && current && equalJson(next, current)) return;
      current = next;
      request++;
      fill(
        el,
        next
          ? [
              button("התחלת ניסוי מקומי", "play", () => void walk([])),
              button("שיחה חדשה עם השיטה", "chat", () => desk.panel.show(launch.id), {
                class: "b",
              }),
            ]
          : h("p", {}, problems[0]?.text ?? "ממתינים לטעינת השיטה"),
      );
    };
    update();
    return { el, update };
  },
};

export const development: Pipe = {
  id: "development",
  title: "שיטת הפיתוח",
  note: "ניסוי, פרסום ובחירת גרסה לשיחה חדשה",
  icon: "edit",
  about:
    "בוחרים פעולה לכל שלב ומחברים את ההמשך ואת מסלול התיקון. אפשר לנסות את הטיוטה, לפרסם גרסה ולבחור אותה בלשונית שיחה חדשה. להגדרות ההרצה פותחים את Labs במחשב הנבחר.",
  settings: "labs",
  sources: (_, server) =>
    server.has("development.try") && server.has("canvases")
      ? [{ from: "canvases", paths: [TEMPLATE, DRAFTS, PUBLISHED] }]
      : [],
  docs: {
    title: "שיטות פיתוח",
    list: (_, base) => {
      if (!base) return undefined;
      if (!base[TEMPLATE]) return null;
      const original = template(base);
      const ids = new Set([
        original.id,
        ...publications(base).map((p) => p.id),
        ...drafts(base).map((p) => p.id),
      ]);
      return [...ids].map((id) => {
        const p = draft(base, id);
        const status = history(base, id).length ? `גרסה ${p.version}` : "טרם פורסם";
        return {
          id,
          title: id === original.id ? "פיתוח אדפטיבי" : p.description,
          note: `${status} · ${p.steps.length} שלבים`,
        };
      });
    },
    first: (values) => template(values)?.id,
    newId: () => "development-" + freshId(),
    has: (values, id) =>
      template(values)?.id === id ||
      history(values, id).length > 0 ||
      drafts(values).some((p) => p.id === id),
    without: (values, id) => {
      if (id === template(values)?.id) return undefined;
      if (history(values, id).length)
        return { ...values, [PUBLISHED]: publications(values).filter((p) => p.id !== id) };
      if (drafts(values).some((p) => p.id === id))
        return { ...values, [DRAFTS]: drafts(values).filter((p) => p.id !== id) };
      return undefined;
    },
    final:
      "מחיקה מסירה את כל הגרסאות שפורסמו במחשב הזה. אם נשארה רק טיוטה, היא תימחק. אין אפשרות לבטל.",
    starts: [
      {
        title: "שיטה חדשה",
        note: "מתחילים מהשיטה האדפטיבית ונותנים לה תיאור משלה",
        graph: (_, values) => developmentGraph({ ...template(values), description: "" }),
      },
    ],
  },
  kit: () => developmentKit,
  arrange: updateTargets,
  name: (node) =>
    node.type === "step" && node.params.title ? String(node.params.title) : undefined,
  says: (node) =>
    node.type === "step" && isAction(node.params.action) ? actions[node.params.action] : undefined,
  toGraph: (values, _, doc) =>
    values[TEMPLATE] ? developmentGraph(draft(values, doc)) : { nodes: [], wires: [] },
  fromGraph(graph, base, _, doc) {
    if (!base[TEMPLATE]) return { values: base, problems: [], warnings: [] };
    const was = draft(base, doc);
    const { pipeline, problems } = readDevelopmentGraph(graph, was);
    const past = history(base, doc);
    const first =
      !past.length && graph.nodes.find((n) => n.id === "start")?.params.publish === true;
    if (!first && equalJson(pipeline, was) && development.docs!.has(base, doc))
      return { values: base, problems, warnings: [] };
    if (!Array.isArray(base[PUBLISHED])) {
      problems.push({ text: "כדי לפרסם גרסה צריך לעדכן את האפליקציה" });
      return { values: base, problems, warnings: [] };
    }
    const version = (past.at(-1)?.version ?? 0) + 1;
    const publication = { id: doc, versions: [...past, { ...pipeline, version }] };
    if (JSON.stringify(publication).length > MAX_LENGTH)
      problems.push({ text: "אין מקום לגרסה נוספת. אפשר להעתיק את השלבים לשיטה חדשה." });
    const all = publications(base);
    const values = {
      ...base,
      [PUBLISHED]: all.some((p) => p.id === doc)
        ? all.map((p) => (p.id === doc ? publication : p))
        : [...all, publication],
    };
    return { values, problems, warnings: [] };
  },
  presets({ base, doc }) {
    if (!base?.[TEMPLATE]) return [];
    const past = history(base, doc);
    const choices: Preset[] = [];
    if (!past.length)
      choices.push({
        operation: "restore",
        title: "הכנה לפרסום ראשון",
        note: "טעינת השיטה השמורה כגרסה ראשונה לאישור",
        graph() {
          const graph = developmentGraph(draft(base, doc));
          graph.nodes.find((n) => n.id === "start")!.params.publish = true;
          return graph;
        },
      });
    for (const p of past.slice(0, -1).reverse())
      choices.push({
        operation: "restore",
        title: `שחזור גרסה ${p.version}`,
        note: `${p.description} · ${p.steps.length} שלבים`,
        graph: () => developmentGraph(p),
      });
    const prior = drafts(base).find((p) => p.id === doc);
    if (prior && past.length)
      choices.push({
        operation: "restore",
        title: "טעינת הטיוטה השמורה",
        note: prior.description,
        graph: () => developmentGraph(prior),
      });
    if (doc !== template(base).id)
      choices.push({
        operation: "restore",
        title: "שחזור השיטה האדפטיבית",
        note: "חזרה לשלבים המקוריים בטיוטה",
        graph: () => developmentGraph(template(base)),
      });
    return choices;
  },
  headline: (_, see) => {
    const active = see.base && history(see.base, see.doc).at(-1);
    return active ? `גרסה פעילה · ${active.version}` : "טרם פורסם";
  },
  saveLabel: (edit) => {
    const p = history(edit.reading.values, edit.doc).at(-1);
    return p && edit.changes.some((c) => c.path === PUBLISHED)
      ? `פרסום גרסה ${p.version}`
      : undefined;
  },
  topics: ["projects"],
  tabs: [trial, versions, launch],
  main: { draft: true, label: "ניסוי מקומי", icon: "play", run: (desk) => desk.openTab(trial.id) },
};
