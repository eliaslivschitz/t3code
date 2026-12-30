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

/** Only reached from the current change or warning on the canvas. */
function changesView(desk: PipeDesk) {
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
      const { base, changes, reading } = desk,
        save = desk.dirty && !desk.capture ? desk.saveAction : undefined,
        changed =
          base && changes.length && !reading.problems.length
            ? differences(desk, base, reading.values)
            : [];
      fill(
        summary,
        [...desk.sourcesNow].map(
          ([source, status]) =>
            status.error &&
            line(desk, { text: status.error }, { title: SOURCE[source.from], look: "bad" }),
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
          button(
            "לבטל שינויים",
            "undo",
            () => {
              void desk.shell.close();
              desk.discard();
            },
            {
              class: "b",
              disabled: save.saving,
            },
          ),
        ],
      );
    },
  };
}

export class PipePanel implements Panel {
  readonly title: string;
  readonly empty: boolean;
  private changes: ReturnType<typeof changesView> | undefined;
  private readonly desk: PipeDesk;
  private readonly tabs: readonly Tab[];
  private readonly views = new Map<string, TabView>();
  private open: string;
  private head: HTMLElement | undefined;
  private pane: HTMLElement | undefined;
  private stop: (() => void) | undefined;

  constructor(desk: PipeDesk) {
    this.desk = desk;
    this.tabs = desk.pipe.tabs;
    this.empty = this.tabs.length === 0;
    this.title =
      this.tabs.length === 1
        ? this.tabs[0]!.id === "runs"
          ? "היסטוריית הרצות"
          : this.tabs[0]!.title
        : desk.pipe.title;
    this.open = this.tabs[0]?.id ?? "";
  }
  get titles() {
    return this.tabs.map((t) => t.title).join(" · ");
  }
  tabsMeta(): readonly StudioToolAction[] {
    return [
      ...this.tabs.map((t) => ({
        id: t.id,
        title: t.id === "runs" ? "היסטוריית הרצות" : t.title,
        icon: t.id === "try" ? "launch" : t.id === "launch" ? "words" : "time",
      })),
      ...(this.desk.pipe.monitor ? [] : [{ id: "about", title: "על הקנבס", icon: "text" }]),
    ];
  }
  inspect() {
    const { desk } = this;
    const warnings = desk.reading.warnings;
    const only = warnings.length === 1 ? warnings[0]?.node : undefined;
    if (!desk.dirty && only && desk.board.node(only) && !desk.sourceFailed) {
      desk.goTo(only);
      return;
    }
    const view = changesView(desk);
    desk.shell.sheet(desk.dirty ? "שינויים בטיוטה" : "לתשומת לבך", view.el, false, () => {
      this.changes = undefined;
    });
    this.changes = view;
    view.update();
  }
  about() {
    const { desk } = this,
      { pipe, server } = desk;
    desk.shell.sheet(pipe.title, [
      h("p", { class: "about" }, pipe.about),
      h(
        "div",
        { class: "actions" },
        desk.canSetStart &&
          button(
            desk.startHere ? "בפתיחה הבאה לחזור לקנבס האחרון" : "לפתוח את הקנבס הזה כברירת מחדל",
            "boards",
            () => {
              void desk
                .toggleStart()
                .then(() => desk.shell.close())
                .catch(complain);
            },
            { class: "b quiet" },
          ),
        pipe.settings !== undefined &&
          server.has("app.open") &&
          button(
            "לעמוד ההגדרות",
            "tune",
            () =>
              void server.ask("app.open", { to: "settings", page: pipe.settings! }).catch(complain),
            { class: "b" },
          ),
      ),
    ]);
  }
  mount(head: HTMLElement, pane: HTMLElement) {
    this.head = head;
    head.classList.add("pipe-tabs");
    head.hidden = this.tabs.length < 2;
    head.setAttribute("aria-label", this.title);
    if (head.hidden) pane.setAttribute("aria-label", this.title);
    else pane.setAttribute("role", "tabpanel");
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
    if (pane.offsetParent) this.show(this.open);
  }
  show(id: string) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    this.open = id;
    const { head, pane } = this;
    if (!head || !pane) return;
    if (!head.hidden) pane.setAttribute("aria-labelledby", "tab-" + id);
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
    if (this.changes) {
      if (!this.desk.dirty && !this.desk.bar().inspect) void this.desk.shell.close();
      else this.changes.update();
    }
  }
  /** Follows live things only while someone can see them. */
  redraw() {
    this.hidden();
    if (!this.pane?.offsetParent) return;
    // A newly visible drawer may not have mounted its first tool yet.
    if (!this.pane.firstElementChild) return this.show(this.open);
    this.stop = this.views.get(this.open)?.follow?.();
  }
  hidden() {
    this.stop?.();
    this.stop = undefined;
  }
}
