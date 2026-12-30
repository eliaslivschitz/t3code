import type { StudioToolAction } from "@t3tools/client-runtime/studio/protocol";
import { differences } from "./differences.ts";
import { button, complain, fill, h, icon } from "./dom.ts";
import type { Note, PipeDesk } from "./pipe.ts";
import type { Panel } from "./shell.ts";
import type { Source } from "./pipe-edit.ts";

const SOURCE: Record<Source["from"], string> = {
  settings: "הגדרות",
  phone: "מכשיר",
  tasks: "משימות",
  memory: "זיכרון",
  tools: "כלים",
  canvases: "קנבסים",
  actions: "פעולות",
  aloud: "הקראה",
  voice: "קול",
  "voice.preferences": "העדפות קול",
  thread: "שיחה",
  "magic.rules": "כללי כתיבה",
};

export interface TabView {
  /** Kept while other tabs are open, so what was typed or found there stays. */
  readonly el: HTMLElement;
  /** The canvas changed, or what the app told about it. */
  update?(): void;
  /** Runs while the tab is on screen. Answers how to stop. */
  follow?(): () => void;
}
/** One tab next to the canvas of a pipeline, such as trying it out or its last runs. */
export interface Tab {
  readonly id: string;
  readonly title: string;
  open(desk: PipeDesk): TabView;
}

/** A line of a list that can lead to a card. */
export const line = (
  desk: PipeDesk,
  { text, node }: Note,
  { title, look = "" }: { title?: string; look?: string } = {},
) => {
  const body = h(
      "span",
      { class: "grow" },
      title ? h("strong", {}, title) : undefined,
      h("small", { class: look }, text),
    ),
    to = node !== undefined && desk.board.node(node) ? node : undefined;
  return to === undefined
    ? h("div", { class: "item" }, body)
    : h(
        "button",
        { type: "button", class: "item", onclick: () => desk.goTo(to) },
        body,
        icon("next"),
      );
};

/** A local rehearsal. No settings, tasks, recordings or project commands leave the page. */
const CHECK: Tab = {
  id: "verify",
  title: "בדיקות",
  open(desk) {
    const result = h("div", { class: "story", role: "status" }),
      live = h("div", { class: "story" }),
      controls = h("div", { class: "actions draft-actions" }),
      summary = h("div", { class: "pipe-summary" }, result, live),
      el = h("div", { class: "pipe-state" }, summary, controls);
    let tested: typeof desk.reading | undefined;
    const test = () => {
      tested = desk.reading;
      summary.scrollTop = 0;
      try {
        const { missing, problems, changed } = desk.testSave();
        fill(
          result,
          h("h3", {}, "תוצאת הבדיקה"),
          !missing &&
            !problems.length &&
            !changed.length &&
            h("p", { class: "panel-ok" }, "הבדיקה עברה. הטיוטה נפתחה מחדש ללא שינוי."),
          missing > 0 &&
            h("p", { class: "bad" }, `כרטיסים או חיבורים שלא עברו את הבדיקה · ${missing}`),
          changed.map((path) =>
            h("small", { class: "warn" }, "הערך משתנה בפתיחה מחדש · ", h("bdi", {}, path)),
          ),
          problems.map((n) => line(desk, n, { look: "bad" })),
        );
      } catch (e) {
        fill(
          result,
          h("p", { class: "bad" }, e instanceof Error ? e.message : "לא ניתן לפתוח את הטיוטה"),
        );
      }
    };
    return {
      el,
      update() {
        const { base, board, reading, sourcesNow, run, saveAction } = desk;
        if (tested !== reading) result.replaceChildren();
        fill(
          live,
          h("h3", {}, "עדכון אחרון ממקורות הנתונים"),
          !sourcesNow.size && h("small", {}, "אין מקור מחובר לקנבס הזה"),
          [...sourcesNow].map(([s, status]) =>
            line(
              desk,
              {
                text:
                  status.error ??
                  (status.at
                    ? new Date(status.at).toLocaleTimeString("he-IL")
                    : s.late
                      ? "ממתין · אופציונלי"
                      : "ממתין לנתונים"),
              },
              { title: SOURCE[s.from], look: status.error ? "bad" : "" },
            ),
          ),
          saveAction.blocked && h("small", { class: "warn" }, saveAction.blocked),
          run && h("strong", {}, run.title),
          base &&
            h(
              "h3",
              {},
              `${board.graph.nodes.length} כרטיסים · ${board.graph.wires.length} חיבורים`,
            ),
          reading.problems.map((n) => line(desk, n, { look: "bad" })),
          board.graph.nodes.map((node) => {
            const info =
              desk.capture?.meter(node.id) ??
              run?.says.get(node.id)?.[0] ??
              desk.still(node.id) ??
              desk.lacks(node);
            return info
              ? line(desk, { node: node.id, text: info }, { title: desk.nameOf(node) })
              : undefined;
          }),
        );
        const blocked =
          desk.waits ??
          (desk.capture
            ? "אפשר לבדוק אחרי שההקלטה תסתיים"
            : reading.problems.length
              ? "צריך לתקן את הבעיות לפני הבדיקה"
              : !board.graph.nodes.length
                ? "צריך להוסיף כרטיס לבדיקה"
                : undefined);
        fill(
          controls,
          h(
            "small",
            { class: "test-hint" },
            blocked ?? "הדמיה של שמירה ופתיחה מחדש, בלי לשמור או להפעיל פעולות.",
          ),
          base &&
            button("בדיקת טיוטה", "check", test, {
              class: "b main",
              disabled: blocked !== undefined,
            }),
        );
      },
    };
  },
};

/** How the pipeline stands: what is wrong, what is worth knowing, and what saving would change. */
const STATE: Tab = {
  id: "state",
  title: "שינויים",
  open: (desk) => {
    const summary = h("div", { class: "pipe-summary" }),
      actions = h("div", { class: "actions draft-actions" }),
      el = h("div", { class: "pipe-state" }, summary, actions),
      list = (title: string, notes: readonly Note[], look: string) =>
        notes.length
          ? [
              h("h3", {}, title),
              notes.map((n) => {
                const name = n.node !== undefined && desk.board.node(n.node) ? n.node : undefined;
                return line(desk, n, {
                  look,
                  ...(name === undefined ? {} : { title: desk.face.title(name) }),
                });
              }),
            ]
          : undefined;
    return {
      el,
      update: () => {
        const { base, changes, reading, pipe, server } = desk,
          save = desk.dirty && !desk.capture ? desk.saveAction : undefined,
          changed =
            base && changes.length && !reading.problems.length
              ? differences(desk, base, reading.values)
              : [];
        fill(
          summary,
          h(
            "div",
            { class: "save-status", role: "status" },
            icon(desk.dirty ? "edit" : base ? "check" : "cloud"),
            h(
              "span",
              { class: "grow" },
              h(
                "strong",
                {},
                save?.saving
                  ? "שומר שינויים…"
                  : reading.problems.length
                    ? "צריך לתקן לפני שמירה"
                    : desk.dirty
                      ? "יש שינויים שלא נשמרו"
                      : (desk.waits ?? "אין שינויים לשמירה"),
              ),
              h("small", {}, desk.docTitle ?? pipe.title),
            ),
          ),
          list("מה צריך לתקן", reading.problems, "bad"),
          save?.blocked && !reading.problems.length && h("small", { class: "warn" }, save.blocked),
          changed.length
            ? [
                h("h3", {}, "מה ישתנה אחרי השמירה"),
                h(
                  "div",
                  { class: "changes" },
                  changed.map((d) =>
                    line(desk, d, {
                      title: d.title,
                      look: d.added !== undefined ? "added" : d.removed ? "removed" : "",
                    }),
                  ),
                ),
              ]
            : undefined,
          list("כדאי לדעת", reading.warnings, "warn"),
          h(
            "details",
            { class: "panel-about" },
            h("summary", {}, "על הקנבס"),
            h("p", { class: "dim small about" }, pipe.about),
          ),
          desk.canSetStart &&
            button(
              desk.startHere ? "בפתיחה הבאה לחזור לקנבס האחרון" : "לפתוח את הקנבס הזה כברירת מחדל",
              "boards",
              () => void desk.toggleStart().catch(complain),
              { class: "b quiet" },
            ),
          pipe.settings !== undefined && server.has("app.open")
            ? h(
                "div",
                { class: "actions" },
                button(
                  "לעמוד ההגדרות",
                  "tune",
                  () =>
                    void server
                      .ask("app.open", { to: "settings", page: pipe.settings! })
                      .catch(complain),
                  { class: "b" },
                ),
              )
            : undefined,
        );
        fill(
          actions,
          save && [
            !reading.problems.length &&
              button(
                save.saving ? "שומר" : save.label,
                "check",
                () => void desk.save().catch(complain),
                {
                  class: "b main",
                  disabled: !save.ready,
                },
              ),
            button("לבטל שינויים", "undo", () => desk.discard(), {
              class: "b",
              disabled: save.saving,
            }),
          ],
        );
      },
    };
  },
};

export class PipePanel implements Panel {
  readonly title: string;
  readonly shortcut: boolean;
  private readonly desk: PipeDesk;
  private readonly tabs: readonly Tab[];
  private readonly views = new Map<string, TabView>();
  private open: string;
  private head: HTMLElement | undefined;
  private pane: HTMLElement | undefined;
  private stop: (() => void) | undefined;

  constructor(desk: PipeDesk) {
    this.desk = desk;
    this.shortcut = !desk.pipe.monitor;
    this.title = desk.pipe.tabs.some((t) => t.id === "runs") ? "מצב והרצות" : "כלי הקנבס";
    // Both are about settings, and a canvas that is only followed has none.
    this.tabs = desk.pipe.monitor ? desk.pipe.tabs : [STATE, ...desk.pipe.tabs, CHECK];
    this.open = this.tabs[0]!.id;
  }
  get titles() {
    return this.tabs.map((t) => t.title).join(" · ");
  }
  tabsMeta(): readonly StudioToolAction[] {
    // Shared tabs live together on the canvas. Keep direct shortcuts for feature-specific tools.
    return this.desk.pipe.tabs
      .filter((t) => !this.shortcut || t.id !== "runs")
      .map((t) => ({
        id: t.id,
        title: t.title,
        icon: "time",
      }));
  }
  mount(head: HTMLElement, pane: HTMLElement) {
    this.head = head;
    head.classList.add("pipe-tabs");
    head.setAttribute("aria-label", this.title);
    pane.setAttribute("role", "tabpanel");
    this.pane = pane;
    fill(
      head,
      this.tabs.map((t) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            id: "tab-" + t.id,
            "data-tab": t.id,
            "aria-controls": pane.id,
            onclick: () => this.show(t.id),
          },
          t.title,
        ),
      ),
    );
    this.show(this.open);
  }
  show(id: string) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    this.open = id;
    const { head, pane } = this;
    if (!head || !pane) return;
    pane.setAttribute("aria-labelledby", "tab-" + id);
    for (const b of head.querySelectorAll<HTMLElement>("[data-tab]")) {
      const selected = b.dataset.tab === id;
      b.setAttribute("aria-selected", String(selected));
      if (selected && head.offsetParent) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    let view = this.views.get(id);
    if (!view) {
      view = tab.open(this.desk);
      this.views.set(id, view);
    }
    pane.replaceChildren(view.el);
    pane.scrollTop = 0;
    view.update?.();
    this.redraw();
  }
  render() {
    this.views.get(this.open)?.update?.();
  }
  private nextMeter = 0;
  tick() {
    if (this.open !== CHECK.id || !this.desk.capture || !this.pane?.offsetParent) return;
    const now = performance.now();
    if (now < this.nextMeter) return;
    this.nextMeter = now + 250;
    this.render();
  }
  /** Follows live things only while someone can see them. */
  redraw() {
    this.hidden();
    if (this.pane?.offsetParent) this.stop = this.views.get(this.open)?.follow?.();
  }
  hidden() {
    this.stop?.();
    this.stop = undefined;
  }
}
