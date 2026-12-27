import type { StudioToolAction } from "@t3tools/client-runtime/studio/protocol";
import { differences } from "./differences.ts";
import { button, complain, fill, h, icon } from "./dom.ts";
import type { Note, PipeDesk } from "./pipe.ts";
import type { Panel } from "./shell.ts";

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

/** How the pipeline stands: what is wrong, what is worth knowing, and what saving would change. */
const STATE: Tab = {
  id: "state",
  title: "מצב",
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
          list("לתקן לפני השמירה", reading.problems, "bad"),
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
          h("p", { class: "dim small about" }, pipe.about),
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
  readonly title = "פרטים";
  private readonly desk: PipeDesk;
  private readonly tabs: readonly Tab[];
  private readonly views = new Map<string, TabView>();
  private open = STATE.id;
  private head: HTMLElement | undefined;
  private pane: HTMLElement | undefined;
  private stop: (() => void) | undefined;

  constructor(desk: PipeDesk) {
    this.desk = desk;
    this.tabs = [STATE, ...desk.pipe.tabs];
  }
  get titles() {
    return this.tabs.map((t) => t.title).join(" · ");
  }
  tabsMeta(): readonly StudioToolAction[] {
    return this.tabs.map((t) => ({
      id: t.id,
      title: t.title,
      icon: t.id === "state" ? "words" : "time",
    }));
  }
  mount(head: HTMLElement, pane: HTMLElement) {
    this.head = head;
    this.pane = pane;
    fill(
      head,
      this.tabs.map((t) =>
        h(
          "button",
          { type: "button", role: "tab", "data-tab": t.id, onclick: () => this.show(t.id) },
          t.title,
        ),
      ),
    );
    this.show(this.open);
  }
  show(id: string) {
    this.open = id;
    const { head, pane } = this;
    if (!head || !pane) return;
    for (const b of head.querySelectorAll<HTMLElement>("[data-tab]"))
      b.setAttribute("aria-selected", String(b.dataset.tab === id));
    let view = this.views.get(id);
    if (!view) {
      view = this.tabs.find((t) => t.id === id)!.open(this.desk);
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
  tick() {}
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
