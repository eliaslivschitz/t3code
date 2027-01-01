import type {
  StudioBrowserChoice,
  StudioBrowserCommand,
  StudioBrowserState,
} from "@t3tools/client-runtime/studio/protocol";
import { PipelineMenu } from "./pipeline-menu.ts";
import { fits, type BoardNode, type Graph } from "./board.ts";
import { $, button, complain, fill, h, icon, iconButton, toast } from "./dom.ts";
import { picture, rowsOf, sizeOf } from "./picture.ts";
import type { Desk, Shell } from "./shell.ts";

type Child = Parameters<typeof h>[2];
type Run = () => void | Promise<void>;

/** One canvas in the list of a feature that keeps many, such as one scheduled task. */
export interface DocumentRow {
  readonly key: string;
  readonly title: string;
  readonly note: string;
  readonly draft?: boolean;
  readonly active: boolean;
  /** The way to start a new one that opening this one is the same as. */
  readonly start?: string | undefined;
  readonly preview?: (() => Graph) | undefined;
  readonly open: Run;
  readonly remove?: { readonly label: string; readonly icon: string; run(): void } | undefined;
}
export interface StartRow {
  /** The ready-made one with the same id is the same template. */
  readonly id?: string | undefined;
  readonly title: string;
  readonly note: string;
  readonly preview?: (() => Graph) | undefined;
  readonly create: Run;
}
export interface Documents {
  readonly title: string;
  /** Choosing one of them changes where the settings hold, not which canvas is drawn. */
  readonly scope: boolean;
  /** Said while the list did not arrive yet. */
  readonly waits?: string | undefined;
  readonly rows: readonly DocumentRow[];
  readonly starts: readonly StartRow[];
}

/** What choosing one does to the canvas that is open. */
export type Operation = "open" | "replace" | "create" | "append" | "restore";
export interface CanvasChoice {
  readonly key: string;
  readonly kind: "document" | "draft" | "preset" | "saved" | "new";
  readonly operation: Operation;
  readonly title: string;
  readonly note: string;
  readonly active?: boolean;
  readonly disabledReason?: string | undefined;
  readonly preview?: (() => Graph) | undefined;
  /** Runs when the feature is on screen. */
  readonly run: Run;
  /** The same template on the canvas that is open, where choosing it starts a new one. */
  readonly here?: Run;
  readonly remove?: DocumentRow["remove"];
}

/** The canvas of a feature that has only one. Going to the feature is all that opening it takes. */
const CURRENT = "current";

/** Everything that a feature can put on its canvas, each of them once. */
export function choicesOf(
  desk: Pick<
    Desk,
    "presets" | "saved" | "documents" | "docTitle" | "waits" | "openSaved" | "drop" | "board"
  >,
  feature: { readonly title: string; readonly note: string },
  shown: boolean,
  load: (graph: Graph, savedId?: string, label?: string) => void,
): readonly CanvasChoice[] {
  const documents = desk.documents?.(),
    { rows = [], starts = [] } = documents ?? {},
    disabledReason = desk.waits,
    copy = shown ? desk.saved.find((c) => c.id === desk.openSaved) : undefined,
    opened = new Set(rows.flatMap((d) => d.start ?? [])),
    fresh = starts.filter((s) => s.id === undefined || !opened.has(s.id)),
    ready = desk.presets.filter((p) => p.id === undefined || !opened.has(p.id));
  return [
    ...(documents
      ? rows.map((d): CanvasChoice => ({
          key: d.key,
          kind: d.draft ? "draft" : "document",
          operation: "open",
          title: d.title,
          note: d.note,
          active: shown && d.active,
          preview: d.preview,
          run: d.open,
          remove: d.remove,
        }))
      : copy
        ? []
        : [
            {
              key: CURRENT,
              kind: "document",
              operation: "open",
              title: desk.docTitle ?? feature.title,
              note: feature.note,
              active: shown && !desk.board.pipelineId,
              preview: () => desk.board.graph,
              run: () => undefined,
            } satisfies CanvasChoice,
          ]),
    ...ready
      .toSorted((a, b) => Number(b.quickPick === true) - Number(a.quickPick === true))
      .map((p): CanvasChoice => {
        const start = p.id === undefined ? undefined : fresh.find((s) => s.id === p.id),
          use = () => load(p.graph(), undefined, p.title);
        return {
          key: `template:${p.id ?? p.title}`,
          active: shown && desk.board.pipelineId === "made:" + p.title,
          kind: "preset",
          operation: start ? "create" : (p.operation ?? "replace"),
          title: p.title,
          note: p.note,
          preview: () => p.graph(),
          ...(start
            ? { run: start.create, ...(disabledReason === undefined ? { here: use } : {}) }
            : { run: use, disabledReason }),
        };
      }),
    ...desk.saved.map((c): CanvasChoice => ({
      key: `saved:${c.id}`,
      kind: "saved",
      operation: "replace",
      title: c.name,
      note: "עותק שמור",
      active: c === copy,
      disabledReason,
      preview: () => c.graph,
      run: () => load(structuredClone(c.graph), c.id, c.name),
      remove: {
        label: "מחיקה",
        icon: "trash",
        run: () => void desk.drop(c.id).catch(complain),
      },
    })),
    ...fresh
      .filter((s) => s.id === undefined || !ready.some((p) => p.id === s.id))
      .map((s): CanvasChoice => ({
        key: `new:${s.id ?? s.title}`,
        kind: "new",
        operation: "create",
        title: s.title,
        note: s.note,
        preview: s.preview,
        run: s.create,
      })),
  ];
}

export type Filter = "all" | "templates" | "saved" | "drafts" | "scope";
const FILTERS: readonly (readonly [Filter, string])[] = [
  ["all", "הכול"],
  ["scope", "חל על"],
  ["templates", "תבניות"],
  ["saved", "שמורים"],
  ["drafts", "טיוטות"],
];
export function belongs(choice: CanvasChoice, filter: Filter, scope: boolean) {
  switch (filter) {
    case "all":
      return true;
    case "templates":
      return choice.kind === "preset" || choice.kind === "new";
    case "saved":
      return choice.kind === "saved" || (choice.kind === "document" && !scope);
    case "drafts":
      return choice.kind === "draft";
    case "scope":
      return choice.kind === "document" && scope;
  }
}
/** Documents that a feature lists before a person asks for all of them. */
const FEW = 6;
const VERB: Record<Operation, string> = {
  open: "פתיחה",
  replace: "שימוש בתבנית",
  create: "שימוש בתבנית",
  append: "הוספה לקנבס",
  restore: "שחזור",
};
const EFFECT: Partial<Record<Operation, string>> = {
  replace: "מחליף את מה שבקנבס הפתוח. ביטול אחד מחזיר אותו",
  create: "פותח קנבס חדש. מה שפתוח עכשיו נשאר",
  append: "מוסיף לקנבס הפתוח בלי להחליף אותו",
  restore: "מחזיר את הקנבס הפתוח למצב הזה. ביטול אחד מחזיר אותו",
};

/** The one place to choose a canvas: open ones, templates, drafts and saved copies. */
export class CanvasBrowser {
  private readonly shell: Shell;
  private readonly wide = matchMedia("(min-width: 760px)");
  private featureId: string;
  private desk: Desk | undefined;
  private filter: Filter;
  private choosingFeature = false;
  private previewKey: string | undefined;
  private pending: { readonly choice: CanvasChoice; readonly run: Run } | undefined;
  /** The name field is open, for a copy only or for one before a replacement. */
  private naming = false;
  private failure = "";
  private saving = false;
  private choices: readonly CanvasChoice[] = [];
  /** The ones that are listed now. Nothing else can be previewed or used. */
  private shown: readonly CanvasChoice[] = [];
  private drawn = "";
  private revision = 0;
  private unfollow = () => {};
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly pictures = new Map<string, SVGElement | undefined>();
  private readonly waiting = new Map<Element, CanvasChoice>();
  private readonly seen: IntersectionObserver;
  private readonly area = h("button", {
    type: "button",
    class: "browse-area",
    onclick: () => {
      this.choosingFeature = !this.choosingFeature;
      this.draw();
    },
  });
  private readonly search = h("input", {
    type: "search",
    dir: "auto",
    enterkeyhint: "search",
    placeholder: "חיפוש קנבס או תבנית",
    "aria-label": "חיפוש קנבס או תבנית",
    oninput: () => {
      this.choosingFeature = false;
      this.draw();
    },
  });
  private readonly name = h("input", {
    type: "text",
    dir: "auto",
    placeholder: "שם לעותק",
    "aria-label": "שם לעותק",
  });
  private readonly filters = h("div", { class: "browse-filters", role: "group" });
  private readonly list = h("div", { class: "browse-list" });
  private readonly pane = h("section", { class: "browse-pane", "aria-label": "תצוגה מקדימה" });
  private readonly foot = h("div", { class: "browse-foot" });

  constructor(shell: Shell, filter: Filter) {
    this.shell = shell;
    this.filter = filter;
    this.featureId = shell.feature.id;
    this.seen = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const choice = isIntersecting && this.waiting.get(target);
          if (!choice) continue;
          this.seen.unobserve(target);
          this.waiting.delete(target);
          const drawing = this.drawingOf(choice);
          if (drawing) fill(target, drawing);
        }
      },
      { root: this.list, rootMargin: "120px" },
    );
    this.follow(shell.desk);
    shell.sheet(
      "בחירת קנבס",
      h(
        "div",
        { class: "browse" },
        h(
          "div",
          { class: "browse-side" },
          h("div", { class: "browse-top" }, this.area, this.search, this.filters),
          this.list,
        ),
        this.pane,
        this.foot,
      ),
      true,
      () => this.end(),
    );
    $("sheet").classList.add("browser");
    this.search.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") this.step(1, e);
      else if (e.key === "Enter" && this.search.value.trim()) {
        const first = this.list.querySelector<HTMLElement>("[data-part=open]");
        first?.click();
      }
    });
    this.list.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") this.step(1, e);
      else if (e.key === "ArrowUp") this.step(-1, e);
    });
    this.list.addEventListener("focusin", (e) => {
      const key = (e.target as Element).closest<HTMLElement>("[data-key]")?.dataset.key;
      if (this.wide.matches && key !== undefined) this.look(key);
    });
    this.timer = setInterval(() => {
      if (this.signature() !== this.drawn) this.draw();
    }, 250);
    this.draw();
    if (this.wide.matches && matchMedia("(hover: hover)").matches)
      this.search.focus({ preventScroll: true });
  }

  private end() {
    if (this.shell.browser === this) this.shell.browser = undefined;
    clearInterval(this.timer);
    this.seen.disconnect();
    this.unfollow();
    $("sheet").classList.remove("browser");
  }
  private follow(desk: Desk) {
    this.unfollow();
    this.desk = desk;
    this.pictures.clear();
    this.unfollow = desk.board.onChange((part) => {
      if (part !== "graph") return;
      this.revision++;
      this.pictures.clear();
    });
  }
  private get here() {
    return this.shell.feature.id === this.featureId;
  }

  /** The canvases of another feature. What is on screen stays there until one of them is chosen. */
  private async visit(id: string) {
    this.featureId = id;
    this.choosingFeature = false;
    this.filter = "all";
    this.previewKey = this.pending = undefined;
    this.naming = false;
    this.unfollow();
    this.unfollow = () => {};
    this.desk = undefined;
    this.draw();
    try {
      const desk = await this.shell.deskOf(id);
      if (this.featureId === id && this.shell.browser === this) this.follow(desk);
    } catch (e) {
      complain(e);
    }
    if (this.shell.browser === this) this.draw();
  }

  private read() {
    const { desk, shell } = this,
      feature = shell.places().find((f) => f.id === this.featureId);
    this.choices =
      desk && feature
        ? choicesOf(desk, feature, this.here, (graph, savedId, label) =>
            shell.load(graph, savedId, label),
          )
        : [];
    return this.choices;
  }
  private signature() {
    const { desk } = this,
      documents = desk?.documents?.();
    return JSON.stringify([
      this.read().map((c) => [c.key, c.title, c.note, c.active, c.disabledReason]),
      documents?.waits,
      desk?.unsaved,
      desk?.holding?.(false),
      this.revision,
    ]);
  }
  private get scope() {
    return this.desk?.documents?.()?.scope === true;
  }

  private drawingOf(choice: CanvasChoice, size: "row" | "shape" | "named" = "row") {
    const key = `${this.featureId}|${choice.key}|${this.revision}|${size}`;
    if (this.pictures.has(key)) return this.pictures.get(key);
    let drawing: SVGElement | undefined;
    try {
      const graph = choice.preview?.();
      if (graph?.nodes.length)
        drawing = picture(this.desk!.board.kit, graph, size === "named" ? this.nameOf : undefined);
    } catch {
      // A template that needs something this device does not have is listed without a drawing.
    }
    this.pictures.set(key, drawing);
    return drawing;
  }
  private readonly nameOf = (node: BoardNode) =>
    this.desk!.nameOf?.(node) ?? this.desk!.board.kit.defs.get(node.type)!.title;
  /** The names of the cards, row by row as they are drawn, where the drawing is too small for them. */
  private namesOf(choice: CanvasChoice): Child {
    try {
      const { defs } = this.desk!.board.kit,
        rows = rowsOf(choice.preview!())
          .map((row) => row.filter((n) => defs.has(n.type)))
          .filter((row) => row.length);
      return h(
        "ol",
        { class: "browse-names", "aria-label": "הצמתים לפי הסדר" },
        rows.map((row) =>
          h(
            "li",
            {},
            row.map((n) => h("span", { dir: "auto" }, this.nameOf(n))),
          ),
        ),
      );
    } catch {
      return undefined;
    }
  }
  private sizeLine(choice: CanvasChoice) {
    try {
      const graph = choice.preview?.();
      if (!graph?.nodes.length) return undefined;
      const { nodes, branches } = sizeOf(graph);
      return `${nodes === 1 ? "צומת אחד" : `${nodes} צמתים`}${branches ? ` · ${branches} ענפים` : ""}`;
    } catch {
      return undefined;
    }
  }

  private step(by: number, e: Event) {
    e.preventDefault();
    const all = [...this.list.querySelectorAll<HTMLElement>("[data-part=open]")],
      row = document.activeElement?.closest("[data-key]"),
      at = all.findIndex((b) => b.closest("[data-key]") === row);
    if (at + by < 0) this.search.focus();
    else all[Math.min(all.length - 1, at + by)]?.focus();
  }
  /** Shows the larger drawing of one, next to the list or inside it. */
  private look(key: string | undefined) {
    if (this.previewKey === key) return;
    this.previewKey = key;
    if (!this.wide.matches) {
      this.draw();
      // What opens under the row would start below the screen.
      this.list.querySelector(".browse-row.seen")?.scrollIntoView({ block: "start" });
      return;
    }
    for (const row of this.list.querySelectorAll<HTMLElement>("[data-key]")) {
      const seen = row.dataset.key === key;
      row.classList.toggle("seen", seen);
      row.querySelector("[data-part=look]")?.setAttribute("aria-expanded", String(seen));
    }
    this.settle();
    this.drawPane();
    this.drawFoot();
  }
  /** A question about a replacement goes away with the preview that it is asked in. */
  private settle() {
    const { pending } = this;
    if (!pending) return;
    const { key } = pending.choice;
    if (
      key === this.previewKey &&
      this.shown.some((c) => c.key === key && c.disabledReason === undefined)
    )
      return;
    this.pending = undefined;
    this.naming = false;
    this.failure = "";
  }

  private commit(choice: CanvasChoice, run = choice.run, operation = choice.operation) {
    const { desk, shell } = this;
    if (!desk || this.saving) return;
    if (choice.active) return void shell.close();
    if (choice.disabledReason !== undefined) return toast(choice.disabledReason);
    const held =
      (this.here ? undefined : shell.desk.holding?.(true)) ??
      (choice.key === CURRENT ? undefined : desk.holding?.(false));
    if (held !== undefined) return toast(held);
    this.previewKey = choice.key;
    if ((operation === "replace" || operation === "restore") && this.loses(choice)) {
      this.pending = { choice, run };
      this.naming = false;
      this.draw();
      $("sheet").querySelector<HTMLElement>(".browse-ask button")?.focus();
      return;
    }
    this.apply(run);
  }
  /** What a replacement would take away, in words, or nothing. */
  private loses(choice: CanvasChoice) {
    const { desk } = this;
    if (desk!.unsaved) return "שינויים שלא נשמרו";
    const graph = choice.kind === "saved" ? choice.preview?.() : undefined;
    return graph && !fits(desk!.board.kit, graph)
      ? "הקנבס נשמר בגרסה אחרת, ומה שכבר לא קיים יושמט ממנו"
      : undefined;
  }
  private apply(run: Run) {
    const { shell, featureId, desk } = this;
    void shell.close();
    void shell
      .open(featureId)
      .then(() => (shell.desk === desk ? run() : undefined))
      .catch(complain);
  }
  private async save() {
    const { desk, pending } = this;
    if (!desk || this.saving) return;
    const name = this.name.value.trim() || `קנבס ${desk.saved.length + 1}`;
    this.saving = true;
    this.failure = "";
    this.draw();
    const saved = await desk.saveAs(name).catch(() => undefined);
    this.saving = false;
    if (!saved?.ok) {
      this.failure = saved?.reason ?? "השמירה לא הצליחה";
      if (this.shell.browser === this) this.draw();
      else toast(this.failure);
      return;
    }
    toast(`"${name}" נשמר${saved.note ? `. ${saved.note}` : ""}`);
    if (this.shell.browser !== this) return;
    this.naming = false;
    this.name.value = "";
    if (pending && this.pending === pending) this.apply(pending.run);
    else this.draw();
  }

  private nameForm(): Child {
    const go = button("שמירה", "check", () => void this.save(), { class: "b main" });
    go.disabled = this.saving;
    return [
      h(
        "form",
        {
          class: "browse-name",
          onsubmit: (e: Event) => {
            e.preventDefault();
            void this.save();
          },
        },
        this.name,
        go,
        iconButton("ביטול", "close", () => {
          this.naming = false;
          this.failure = "";
          this.draw();
        }),
      ),
      this.failure ? h("p", { class: "said bad", role: "alert" }, this.failure) : undefined,
    ];
  }
  private openName() {
    this.naming = true;
    this.failure = "";
    this.draw();
    this.name.focus();
  }
  private ask(): Child {
    const { pending } = this;
    if (!pending) return undefined;
    return h(
      "div",
      { class: "browse-ask", role: "group", "aria-label": this.loses(pending.choice) },
      h("p", {}, this.loses(pending.choice)),
      this.naming
        ? this.nameForm()
        : h(
            "div",
            { class: "actions" },
            button("שמירת עותק", "check", () => this.openName(), { class: "b main" }),
            button("החלפה", undefined, () => this.apply(pending.run), { class: "b" }),
            button(
              "ביטול",
              undefined,
              () => {
                this.pending = undefined;
                this.draw();
              },
              { class: "b quiet" },
            ),
          ),
    );
  }
  /** The larger drawing, what it is, and the button that uses it. */
  private detail(choice: CanvasChoice): Child {
    const wide = this.wide.matches,
      drawing = this.drawingOf(choice, wide ? "named" : "shape"),
      size = this.sizeLine(choice),
      { here } = choice;
    return [
      drawing
        ? h("div", { class: "browse-picture" }, drawing)
        : h("p", { class: "empty" }, "אין תצוגה מקדימה לקנבס הזה"),
      wide
        ? [h("h3", { dir: "auto" }, choice.title), h("p", { dir: "auto" }, choice.note)]
        : drawing && this.namesOf(choice),
      size ? h("p", { class: "dim small" }, h("bdi", {}, size)) : undefined,
      choice.active || !EFFECT[choice.operation]
        ? undefined
        : h("p", { class: "dim small" }, EFFECT[choice.operation]),
      choice.disabledReason ? h("p", { class: "said warn" }, choice.disabledReason) : undefined,
      this.pending?.choice.key === choice.key
        ? this.ask()
        : h(
            "div",
            { class: "actions" },
            choice.active
              ? button("פתוח עכשיו", "check", () => void this.shell.close(), { class: "b" })
              : button(
                  choice.kind === "saved" ? "פתיחת העותק" : VERB[choice.operation],
                  undefined,
                  () => this.commit(choice),
                  { class: "b main", "aria-disabled": String(!!choice.disabledReason) },
                ),
            here
              ? button("החלפת הקנבס הפתוח", undefined, () => this.commit(choice, here, "replace"), {
                  class: "b quiet",
                })
              : undefined,
          ),
    ];
  }
  private drawPane() {
    const choice = this.shown.find((c) => c.key === this.previewKey);
    fill(
      this.pane,
      this.wide.matches && !this.choosingFeature
        ? choice
          ? this.detail(choice)
          : h("p", { class: "empty" }, "בוחרים שורה כדי לראות את הקנבס")
        : undefined,
    );
  }

  private row(choice: CanvasChoice) {
    const seen = this.previewKey === choice.key,
      inside = seen && !this.wide.matches,
      small = h(
        "button",
        {
          type: "button",
          class: "browse-mini",
          "data-part": "look",
          "aria-label": `תצוגה מקדימה · ${choice.title}`,
          "aria-expanded": String(seen),
          onclick: () => this.look(inside ? undefined : choice.key),
        },
        icon(choice.kind === "new" ? "plus" : "boards"),
      ),
      { remove } = choice;
    this.waiting.set(small, choice);
    this.seen.observe(small);
    return [
      h(
        "div",
        {
          class: `browse-row${choice.active ? " on" : ""}${seen ? " seen" : ""}`,
          "data-key": choice.key,
        },
        small,
        h(
          "button",
          {
            type: "button",
            class: "browse-open",
            "data-part": "open",
            "aria-current": choice.active ? "true" : undefined,
            "aria-disabled": choice.disabledReason ? "true" : undefined,
            onclick: () => this.commit(choice),
          },
          h("strong", { dir: "auto" }, choice.title),
          h("small", { dir: "auto" }, choice.disabledReason ?? choice.note),
          choice.active ? h("small", { class: "now" }, "פתוח עכשיו") : undefined,
        ),
        choice.active ? icon("check") : undefined,
        remove
          ? iconButton(`${remove.label} · ${choice.title}`, remove.icon, () => remove.run())
          : undefined,
      ),
      inside ? h("div", { class: "browse-inside" }, this.detail(choice)) : undefined,
    ];
  }

  private drawFeatures(): Child {
    const { shell } = this;
    return shell.groups().map(({ title, features }) => [
      h("h3", {}, title),
      features.map((f) =>
        h(
          "div",
          { class: `browse-row${f.id === this.featureId ? " on" : ""}`, "data-key": f.id },
          h(
            "button",
            {
              type: "button",
              class: "browse-open",
              "data-part": "open",
              "aria-current": f.id === this.featureId ? "true" : undefined,
              onclick: () => {
                if (f.elsewhere) this.leave(f.run);
                else if (f.id === this.featureId) {
                  this.choosingFeature = false;
                  this.draw();
                } else void this.visit(f.id);
              },
            },
            h("strong", {}, icon(f.icon), f.title),
            h("small", {}, f.note),
            f.status ? h("small", { class: "now" }, f.status) : undefined,
          ),
          f.elsewhere || f.id === shell.feature.id
            ? undefined
            : iconButton(`מעבר אל ${f.title}`, "next", () => this.leave(f.run)),
        ),
      ),
    ]);
  }
  /** Goes to another feature as it is, unless a recording here would be cut. */
  private leave(run: () => void) {
    const held = this.shell.desk.holding?.(true);
    if (held !== undefined) return toast(held);
    void this.shell.close();
    run();
  }
  /** What the search and the filter leave, by section, and how much of each is listed. */
  private sections(q: string) {
    const { scope } = this,
      fit = this.choices.filter(
        (c) =>
          belongs(c, this.filter, scope) &&
          (!q || `${c.title} ${c.note}`.toLowerCase().includes(q)),
      ),
      section = (title: string, kind: CanvasChoice["kind"], more?: Filter) => {
        const all = fit.filter((c) => c.kind === kind && !c.active),
          whole = !more || q !== "" || this.filter !== "all" || all.length <= FEW + 1,
          rows = whole ? all : all.slice(0, FEW);
        return { title, rows, more, left: all.length - rows.length };
      };
    return {
      active: fit.filter((c) => c.active),
      rest: [
        section("תבניות", "preset"),
        section(
          scope ? "חל על" : (this.desk?.documents?.()?.title ?? "קנבסים"),
          "document",
          scope ? "scope" : "saved",
        ),
        section("טיוטות", "draft", "drafts"),
        section("עותקים שמורים", "saved", "saved"),
        section("קנבס חדש", "new"),
      ],
    };
  }
  private drawChoices(q: string, { active, rest }: ReturnType<CanvasBrowser["sections"]>): Child {
    const documents = this.desk?.documents?.(),
      others = q
        ? this.shell
            .navigationEntries()
            .filter(
              (e) =>
                e.featureId !== this.featureId &&
                `${e.title} ${e.note} ${e.groupTitle}`.toLowerCase().includes(q),
            )
        : [];
    if (!this.desk) return h("p", { class: "empty" }, "טוען");
    return [
      active.map((c) => this.row(c)),
      rest.map(({ title, rows, more, left }) =>
        rows.length
          ? [
              h("h3", {}, title),
              rows.map((c) => this.row(c)),
              left
                ? button(
                    `עוד ${left}`,
                    "down",
                    () => {
                      this.filter = more!;
                      this.draw();
                    },
                    { class: "b quiet" },
                  )
                : undefined,
            ]
          : undefined,
      ),
      others.length
        ? [
            h("h3", {}, "בתחומים אחרים"),
            others.map((e) =>
              h(
                "div",
                { class: "browse-row", "data-key": `place:${e.key}` },
                h(
                  "button",
                  {
                    type: "button",
                    class: "browse-open",
                    "data-part": "open",
                    onclick: () => this.leave(e.run),
                  },
                  h("strong", { dir: "auto" }, icon(e.icon), e.title),
                  h("small", { dir: "auto" }, `${e.groupTitle} · ${e.note}`),
                ),
              ),
            ),
          ]
        : undefined,
      documents?.waits && !q ? h("p", { class: "dim small" }, documents.waits) : undefined,
      this.shown.length || others.length || (documents?.waits && !q)
        ? undefined
        : h(
            "p",
            { class: "empty" },
            q ? "לא נמצא קנבס או תבנית מתאימים" : "עוד אין כאן כלום",
            q
              ? button(
                  "ניקוי החיפוש",
                  undefined,
                  () => {
                    this.search.value = "";
                    this.draw();
                    this.search.focus();
                  },
                  { class: "b" },
                )
              : undefined,
          ),
    ];
  }

  private draw() {
    this.drawn = this.signature();
    const { desk, shell, scope } = this,
      q = this.search.value.trim().toLowerCase(),
      feature = shell.places().find((f) => f.id === this.featureId),
      available = FILTERS.filter(
        ([id]) => id === "all" || this.choices.some((c) => belongs(c, id, scope)),
      );
    if (desk && !available.some(([id]) => id === this.filter)) this.filter = "all";
    const sections = this.sections(q);
    this.shown = this.choosingFeature
      ? []
      : [...sections.active, ...sections.rest.flatMap((r) => r.rows)];
    if (!this.shown.some((c) => c.key === this.previewKey))
      this.previewKey = this.wide.matches ? this.shown[0]?.key : undefined;
    this.settle();

    this.area.hidden = shell.places().length < 2;
    this.area.setAttribute("aria-expanded", String(this.choosingFeature));
    fill(
      this.area,
      h("span", { class: "dim" }, "תחום"),
      icon(feature?.icon ?? "boards"),
      h("strong", {}, feature?.title ?? ""),
      icon(this.choosingFeature ? "up" : "down"),
    );
    this.filters.hidden = this.choosingFeature || available.length < 3;
    fill(
      this.filters,
      available.map(([id, label]) =>
        h(
          "button",
          {
            type: "button",
            class: "chip",
            "aria-pressed": String(this.filter === id),
            onclick: () => {
              this.filter = id;
              this.list.scrollTop = 0;
              this.draw();
            },
          },
          label,
        ),
      ),
    );

    const active = document.activeElement,
      at = this.list.contains(active)
        ? {
            key: active!.closest<HTMLElement>("[data-key]")?.dataset.key,
            part: (active as HTMLElement).dataset.part,
          }
        : undefined,
      top = this.list.scrollTop;
    this.seen.disconnect();
    this.waiting.clear();
    fill(this.list, this.choosingFeature ? this.drawFeatures() : this.drawChoices(q, sections));
    this.list.scrollTop = top;
    if (at?.key !== undefined && at.part)
      [...this.list.querySelectorAll<HTMLElement>("[data-key]")]
        .find((row) => row.dataset.key === at.key)
        ?.querySelector<HTMLElement>(`[data-part=${at.part}]`)
        ?.focus({ preventScroll: true });
    this.drawPane();
    this.drawFoot();
  }

  private drawFoot() {
    const { desk } = this,
      held = desk?.holding?.(false),
      naming = this.naming && !this.pending;
    this.foot.hidden = !desk || this.choosingFeature || !desk.board.graph.nodes.length;
    fill(
      this.foot,
      held ? h("p", { class: "said warn" }, held) : undefined,
      naming
        ? this.nameForm()
        : h(
            "div",
            { class: "row" },
            h(
              "span",
              { class: "grow small", role: "status" },
              desk?.unsaved ? h("span", { class: "unsaved" }, "שינויים שלא נשמרו") : undefined,
            ),
            this.pending
              ? undefined
              : button("שמירת עותק", "copy", () => this.openName(), { class: "b" }),
          ),
    );
  }
}

/**
 * Headless canvas browser for host shells (mobile Sheet / web Dialog): keeps choice resolution,
 * previews, unsaved-change confirmation and saving in one place while rendering outside the canvas.
 */
export class HostCanvasBrowser {
  private menu: PipelineMenu | undefined;
  private readonly shell: Shell;
  private readonly emit: (state: StudioBrowserState) => void;
  private featureId: string;
  private desk: Desk | undefined;
  private fallback:
    | { readonly featureId: string; readonly filter: Filter; readonly desk: Desk }
    | undefined;
  private filter: Filter;
  private pending:
    | { readonly choice: CanvasChoice; readonly run: Run; readonly here: boolean }
    | undefined;
  private saving = false;
  private saveError = "";
  private notice: { readonly text: string; readonly tone: "info" | "warn" | "bad" } | undefined;
  private choices: readonly CanvasChoice[] = [];
  private drawn = "";
  private revision = 0;
  private browserRevision = 0;
  private closed = false;
  private unfollow = () => {};
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(shell: Shell, filter: Filter, emit: (state: StudioBrowserState) => void) {
    this.shell = shell;
    this.emit = emit;
    this.filter = filter;
    this.featureId = shell.feature.id;
    this.follow(shell.desk);
    this.timer = setInterval(() => {
      if (!this.closed && this.signature() !== this.drawn) this.publish();
    }, 250);
    this.publish();
  }

  get isOpen() {
    return !this.closed;
  }

  close(notify = true) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.unfollow();
    if (this.shell.hostBrowser === this) this.shell.hostBrowser = undefined;
    if (notify) this.emit(this.emptyState(false));
  }

  private async changeMenu(
    menu: PipelineMenu,
    action: Parameters<PipelineMenu["update"]>[0],
    choice?: CanvasChoice,
  ) {
    const error = await menu.update(action, choice);
    if (this.closed || this.menu !== menu) return;
    if (error && !choice) this.showNotice(error, "bad");
    else this.publish();
  }

  handle(command: StudioBrowserCommand) {
    if (this.closed) return;
    switch (command.op) {
      case "pipeline": {
        const choice = this.choices.find((c) => c.key === command.key);
        if (
          this.menu &&
          command.feature === this.menu.feature &&
          this.menu.desk === this.desk &&
          choice
        )
          void this.changeMenu(this.menu, command.action, choice);
        return;
      }
      case "close":
        this.close();
        return;
      case "feature":
        void this.visit(command.featureId);
        return;
      case "filter":
        this.filter = command.filter;
        this.pending = undefined;
        this.saveError = "";
        this.notice = undefined;
        this.publish();
        return;
      case "cancelConfirm":
        this.pending = undefined;
        this.saveError = "";
        this.notice = undefined;
        this.publish();
        return;
      case "commit": {
        const choice = this.choices.find((c) => c.key === command.key);
        if (!choice) return;
        const run = command.here && choice.here ? choice.here : choice.run;
        const op = command.here && choice.here ? "replace" : choice.operation;
        this.commit(choice, run, op, command.here === true, command.confirm === true);
        return;
      }
      case "save":
        void this.save(command.name, command.key, command.here);
        return;
      case "remove": {
        const choice = this.choices.find((c) => c.key === command.key);
        if (!choice?.remove) return;
        if (choice.kind === "saved" && this.desk) {
          const savedId = choice.key.slice("saved:".length);
          this.notice = undefined;
          void this.desk.drop(savedId).catch((error) => {
            const text =
              error instanceof Error && error.message ? error.message : "המחיקה לא הצליחה";
            if (!this.closed) this.showNotice(text, "bad");
            else toast(text);
          });
          return;
        }
        choice.remove.run();
        return;
      }
      case "openPlace": {
        const entry = this.shell.navigationEntries().find((e) => e.key === command.key);
        if (!entry) return;
        this.leave(entry.run);
        return;
      }
    }
  }

  private follow(desk: Desk) {
    this.unfollow();
    this.desk = desk;
    this.fallback = { featureId: this.featureId, filter: this.filter, desk };
    this.menu = PipelineMenu.for(desk);
    if (this.menu) void this.changeMenu(this.menu, "list");
    this.unfollow = desk.board.onChange((part) => {
      if (part !== "graph") return;
      this.revision++;
      this.publish();
    });
  }

  private get here() {
    return this.shell.feature.id === this.featureId;
  }

  private async visit(id: string) {
    const feature = this.shell
      .groups()
      .flatMap((g) => g.features)
      .find((f) => f.id === id);
    if (!feature) return;
    if (feature.elsewhere) {
      this.leave(feature.run);
      return;
    }
    this.featureId = id;
    this.filter = "all";
    this.pending = undefined;
    this.saveError = "";
    this.notice = undefined;
    this.unfollow();
    this.unfollow = () => {};
    if (id === this.shell.feature.id) {
      this.follow(this.shell.desk);
      this.publish();
      return;
    }
    this.desk = undefined;
    this.publish();
    try {
      const desk = await this.shell.deskOf(id);
      if (this.closed || this.featureId !== id) return;
      this.follow(desk);
    } catch (e) {
      if (this.closed || this.featureId !== id) return;
      const restore = this.fallback;
      if (restore) {
        this.featureId = restore.featureId;
        this.filter = restore.filter;
        this.follow(restore.desk);
      }
      const text = e instanceof Error && e.message ? e.message : "פתיחת התחום לא הצליחה";
      this.notice = { text, tone: "bad" };
    }
    if (!this.closed) this.publish();
  }

  private read() {
    const { desk, shell } = this,
      feature = shell.places().find((f) => f.id === this.featureId);
    this.choices =
      desk && feature
        ? choicesOf(desk, feature, this.here, (graph, savedId, label) =>
            shell.load(graph, savedId, label),
          )
        : [];
    return this.choices;
  }

  private signature() {
    const { desk } = this,
      documents = desk?.documents?.();
    return JSON.stringify([
      this.featureId,
      this.filter,
      this.read().map((c) => [c.key, c.title, c.note, c.active, c.disabledReason]),
      documents?.waits,
      desk?.unsaved,
      desk?.holding?.(false),
      this.pending?.choice.key,
      this.pending?.here,
      this.saving,
      this.saveError,
      this.notice,
      this.revision,
    ]);
  }

  private loses(choice: CanvasChoice) {
    const { desk } = this;
    if (!desk) return undefined;
    if (desk.unsaved) return "שינויים שלא נשמרו";
    const graph = choice.kind === "saved" ? choice.preview?.() : undefined;
    return graph && !fits(desk.board.kit, graph)
      ? "הקנבס נשמר בגרסה אחרת, ומה שכבר לא קיים יושמט ממנו"
      : undefined;
  }

  private showNotice(text: string, tone: "info" | "warn" | "bad") {
    this.notice = { text, tone };
    this.publish();
  }

  private commit(
    choice: CanvasChoice,
    run: Run,
    operation: Operation,
    here: boolean,
    confirmed: boolean,
  ) {
    const { desk, shell } = this;
    if (!desk || this.saving) return;
    if (choice.active) return;
    if (choice.disabledReason !== undefined) return this.showNotice(choice.disabledReason, "warn");
    const held =
      (this.here ? undefined : shell.desk.holding?.(true)) ??
      (choice.key === CURRENT ? undefined : desk.holding?.(false));
    if (held !== undefined) return this.showNotice(held, "warn");
    this.notice = undefined;
    const reason = this.loses(choice);
    if ((operation === "replace" || operation === "restore") && !confirmed && reason) {
      this.pending = { choice, run, here };
      this.saveError = "";
      this.publish();
      return;
    }
    this.apply(run);
  }

  private apply(run: Run, featureId = this.featureId, desk = this.desk) {
    const { shell } = this;
    if (!desk) return;
    this.pending = undefined;
    this.saveError = "";
    void shell
      .open(featureId, undefined, undefined, true)
      .then(async () => {
        if (this.closed || this.desk !== desk || shell.desk !== desk) return;
        await run();
        if (!this.closed) this.publish();
      })
      .catch(complain);
  }

  private leave(run: () => void) {
    const held = this.shell.desk.holding?.(true);
    if (held !== undefined) return this.showNotice(held, "warn");
    this.close();
    run();
  }

  private async save(rawName: string, key?: string, here?: boolean) {
    const { desk, pending, featureId } = this;
    if (!desk || this.saving) return;
    const name = rawName.trim() || `קנבס ${desk.saved.length + 1}`;
    this.saving = true;
    this.saveError = "";
    this.notice = undefined;
    this.publish();
    const saved = await desk.saveAs(name).catch(() => undefined);
    const sameContext = !this.closed && this.desk === desk && this.featureId === featureId;
    this.saving = false;
    if (!saved?.ok) {
      const reason = saved?.reason ?? "השמירה לא הצליחה";
      if (sameContext) {
        this.saveError = reason;
        this.publish();
      } else if (!this.closed) {
        this.showNotice(reason, "bad");
      } else {
        toast(reason);
      }
      return;
    }
    const savedText = `"${name}" נשמר${saved.note ? `. ${saved.note}` : ""}`;
    if (!sameContext) {
      if (!this.closed) this.showNotice(savedText, "info");
      else toast(savedText);
      return;
    }
    if (
      key &&
      pending &&
      this.pending === pending &&
      pending.choice.key === key &&
      pending.here === (here === true)
    ) {
      toast(savedText);
      this.apply(pending.run, featureId, desk);
      return;
    }
    this.pending = undefined;
    this.notice = { text: savedText, tone: "info" };
    this.publish();
  }

  private serializeChoice(choice: CanvasChoice): StudioBrowserChoice {
    const pipeline = this.menu?.option(choice);
    return {
      key: choice.key,
      kind: choice.kind,
      ...(pipeline ? { pipeline } : {}),
      operation: choice.operation,
      title: choice.title,
      note: choice.note,
      ...(choice.active ? { active: true } : {}),
      ...(choice.disabledReason ? { disabledReason: choice.disabledReason } : {}),
      ...(choice.here ? { hasHere: true } : {}),
      ...(choice.remove ? { removeLabel: choice.remove.label } : {}),
    };
  }

  private emptyState(open: boolean): StudioBrowserState {
    const feature = this.shell.places().find((f) => f.id === this.featureId);
    return {
      open,
      revision: ++this.browserRevision,
      featureId: this.featureId,
      featureTitle: feature?.title ?? this.shell.feature.title,
      featureIcon: feature?.icon ?? this.shell.feature.icon,
      filter: this.filter,
      filters: [],
      scope: false,
      loading: false,
      canSave: false,
      features: [],
      choices: [],
      others: [],
    };
  }

  private publish() {
    this.drawn = this.signature();
    const { desk, shell } = this;
    const scope = desk?.documents?.()?.scope === true;
    const documents = desk?.documents?.();
    const feature = shell.places().find((f) => f.id === this.featureId);
    const available = FILTERS.filter(
      ([id]) => id === "all" || this.choices.some((c) => belongs(c, id, scope)),
    );
    if (desk && !available.some(([id]) => id === this.filter)) this.filter = "all";
    const held = desk?.holding?.(false);
    if (this.pending) {
      const target = this.choices.find(
        (c) =>
          c.key === this.pending!.choice.key &&
          belongs(c, this.filter, scope) &&
          c.disabledReason === undefined,
      );
      if (!target) {
        this.pending = undefined;
        this.saveError = "";
      }
    }
    const confirmReason = this.pending ? this.loses(this.pending.choice) : undefined;
    if (this.pending && !confirmReason) {
      this.pending = undefined;
      this.saveError = "";
    }
    this.emit({
      open: true,
      revision: ++this.browserRevision,
      featureId: this.featureId,
      featureTitle: feature?.title ?? "",
      featureIcon: feature?.icon ?? "boards",
      filter: this.filter,
      filters: available.map(([id, label]) => ({ id, label })),
      scope,
      ...(documents?.title ? { documentsTitle: documents.title } : {}),
      loading: !desk,
      ...(documents?.waits ? { waits: documents.waits } : {}),
      ...(held ? { held } : {}),
      ...(desk?.unsaved ? { unsaved: true } : {}),
      canSave: !!desk && desk.board.graph.nodes.length > 0,
      features: shell.groups().flatMap(({ title: group, features }) =>
        features.map((f) => ({
          id: f.id,
          group,
          icon: f.icon,
          title: f.title,
          note: f.note,
          active: f.id === this.featureId,
          ...(f.elsewhere ? { elsewhere: true } : {}),
          ...(f.status ? { status: f.status } : {}),
        })),
      ),
      choices: this.choices.map((c) => this.serializeChoice(c)),
      others: shell
        .navigationEntries()
        .filter((e) => e.featureId !== this.featureId)
        .map((e) => ({
          key: e.key,
          featureId: e.featureId,
          group: e.groupTitle,
          icon: e.icon,
          title: e.title,
          note: e.note,
        })),
      ...(this.pending && confirmReason
        ? {
            confirm: {
              key: this.pending.choice.key,
              ...(this.pending.here ? { here: true } : {}),
              reason: confirmReason,
            },
          }
        : {}),
      ...(this.saving ? { saving: true } : {}),
      ...(this.saveError ? { saveError: this.saveError } : {}),
      ...(this.notice ? { notice: this.notice } : {}),
    });
  }
}
