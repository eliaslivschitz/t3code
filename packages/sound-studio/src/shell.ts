import type {
  StudioFocus,
  StudioPlace,
  StudioToolAction,
} from "@t3tools/client-runtime/studio/protocol";
import { STUDIO_THEME_EVENT } from "@t3tools/client-runtime/studio/themeContract";
import {
  isFixed,
  meets,
  onwardPort,
  type Board,
  type BoardNode,
  type Field,
  type Graph,
  type Near,
  type NodeDef,
} from "./board.ts";
import { CanvasBrowser, HostCanvasBrowser, type Documents, type Filter } from "./browse.ts";
import { CanvasView, type CanvasActions, type Face } from "./canvas.ts";
import { $, button, complain, fill, h, icon, iconButton, toast } from "./dom.ts";
import { branches } from "./expand.ts";
import { fieldOr, fieldView, type FieldEdit } from "./fields.ts";
import type { Server } from "./server.ts";
import type { Saved } from "./shelf.ts";

type Child = Parameters<typeof h>[2];

export interface Preset {
  /** The same as the id of a way to start a new canvas, when both are one template. */
  readonly id?: string | undefined;
  /** What it does to the canvas that is open. Without it, it takes its place. */
  readonly operation?: "append" | "restore";
  readonly quickPick?: boolean;
  readonly quickTitle?: string;
  readonly title: string;
  readonly note: string;
  graph(): Graph;
}
export interface SavedCanvas {
  readonly dictationApproved?: true;
  readonly id: string;
  readonly name: string;
  readonly graph: Graph;
}
/** The bottom bar: one main button, what is going on, and at most one more button. */
export interface Bar {
  readonly go: {
    readonly label: string;
    readonly icon: string;
    readonly look?: "stop" | "off";
  };
  /** Left out when what stands there stays true. */
  readonly time?: string;
  readonly text: string;
  readonly inspect?: (() => void) | undefined;
  readonly tone?: "" | "warn" | "bad";
  /** Empty when there is no second button. */
  readonly second: string;
}
export interface Panel {
  /** What its sheet is called on a narrow screen. */
  readonly title?: string;
  /** A pipeline without any dedicated tools has no results drawer. */
  readonly empty?: boolean;
  /** The panel lives in the collapsible results drawer on wide screens and in a sheet on narrow ones. */
  mount(tabs: HTMLElement, pane: HTMLElement): void;
  render(): void;
  tick?(): void;
  /** Called when a covered panel is back in view. */
  redraw(): void;
  /** Called when it is covered, or replaced by the panel of another feature. */
  hidden?(): void;
}
/** One feature on the page: its canvas, and everything around it that is its own. */
export interface Desk {
  readonly board: Board;
  readonly face: Face;
  readonly panel: Panel;
  readonly presets: readonly Preset[];
  readonly saved: readonly SavedCanvas[];
  readonly doc?: string | undefined;
  readonly docTitle?: string | undefined;
  /** The place whose settings are open, where one canvas has several places to hold in. */
  readonly where?: string | undefined;
  /** Keeps a copy of the canvas under a name, next to the settings and not in them. */
  saveAs(name: string): Promise<Saved>;
  drop(id: string): Promise<void>;
  /** Puts a ready-made or saved canvas in place of the current one. */
  load(graph: Graph, savedId?: string, label?: string): void;
  /** Feature-specific result & tool shortcuts surfaced in host action sheets. */
  tools?(): readonly StudioToolAction[];
  openTool?(id: string): void;
  /** The canvases of a feature that has many, and the ways to start another. */
  documents?(): Documents | undefined;
  /** The open canvas has something that replacing it would lose. */
  readonly unsaved?: boolean;
  /** The saved copy that is open, as long as nobody changed it. */
  readonly openSaved?: string | undefined;
  /** Why nothing can take the place of the canvas yet, such as settings that did not arrive. */
  readonly waits?: string | undefined;
  /** Why another canvas would cut what goes on now. `leaving` is for another feature. */
  holding?(leaving: boolean): string | undefined;
  /** What a card of any canvas of this feature is called. */
  nameOf?(node: BoardNode): string;
  /** Whether a node can be added here and now. */
  offers(def: NodeDef): boolean;
  /** Said next to a node's hint in the list, such as the size of its download. */
  extra?(def: NodeDef): Child;
  /** What the settings of a card are called, when it is not the name of its kind. */
  title?(id: string): string;
  /** What a card explains about itself, when that of its kind does not fit. */
  hint?(id: string): string | undefined;
  /** A control for a field that only this feature knows. */
  field?(id: string, f: Field, edit: FieldEdit): HTMLElement | undefined;
  /** What stands above and below the fields of a node. */
  above?(id: string): Child;
  below?(id: string): Child;
  /** More buttons for a node, before delete. */
  actions?(id: string): Child;
  bar(): Bar;
  /** `free` resolves when an open sheet let go of what it held, such as the microphone. */
  go(free: Promise<void>): void;
  second(): void;
  /** True while a tap on the main button has to wait. */
  readonly busy?: boolean;
  /** The results shortcut when the results drawer is closed. */
  peek(): { readonly text: string; readonly rest: string; readonly live?: boolean };
  /** True while something moves, so the page refreshes a few times a second. */
  readonly moving: boolean;
  /** The page came back into view. */
  visible?(): void;
  /** This feature is on screen now. */
  shown?(): void;
  /** Another feature takes its place on the screen. */
  left?(): void;
  /** A canvas that may be too long to show whole starts at its beginning. */
  readonly begins?: boolean;
  /** Brings one place into view, such as a card that a link names. */
  goTo?(at: string, env?: string): void;
}
export interface Listed {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly icon: string;
}
export interface Feature extends Listed {
  /** Called once, the first time it is chosen. */
  open(shell: Shell): Promise<Desk>;
  /** Only a link leads here, and nothing else of the studio is offered next to it. */
  readonly alone?: true;
  /** Something of this feature goes on while another one is on screen. */
  running?(): string | undefined;
}
/** A feature with a window of its own on this device: choosing it goes there. */
export interface Elsewhere extends Listed {
  go(): void;
}
const isHere = (f: Feature | Elsewhere): f is Feature => "open" in f;

interface NavGroup {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly featureIds: readonly string[];
}

const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "voice",
    title: "אולפן קול",
    icon: "mic",
    featureIds: ["dictation", "assistant", "transcription", "sound", "aloud"],
  },
  {
    id: "camera",
    title: "מצלמה ותוכן",
    icon: "camera",
    featureIds: ["camera"],
  },
  {
    id: "threads",
    title: "טרדים",
    icon: "hook",
    featureIds: ["threads", "development"],
  },
  {
    id: "system",
    title: "אוטומציה ומערכת",
    icon: "bolt",
    featureIds: ["magic", "tasks", "memory", "actions", "beads", "context"],
  },
  {
    id: "general",
    title: "קנבס כללי",
    icon: "boards",
    featureIds: ["general"],
  },
];

interface NavEntry {
  readonly key: string;
  readonly featureId: string;
  readonly groupId: string;
  readonly groupTitle: string;
  readonly icon: string;
  readonly title: string;
  readonly note: string;
  readonly active: boolean;
  readonly run: () => void;
}

interface DevMethodEntry {
  readonly id: string;
  readonly title: string;
  readonly note: string;
}

/** The page around the canvas. It knows how things look, and asks the open feature what they say. */
export class Shell {
  private readonly compact = matchMedia("(max-width: 759px)");
  /** In a thread the host keeps a part of the screen for itself, so a drawer needs more of the rest. */
  private readonly tight = matchMedia("(max-width: 899px)");
  get narrow() {
    return document.documentElement.classList.contains("thread") ? this.tight : this.compact;
  }
  readonly wide = matchMedia("(min-width: 1100px)");
  canvas!: CanvasView;
  desk!: Desk;
  feature!: Feature;
  private readonly features: readonly (Feature | Elsewhere)[];
  private readonly server: Server | undefined;
  private readonly opening = new Map<string, Promise<Desk>>();
  private readonly desks = new Set<Desk>();
  private readonly chosen: (id: string) => void;
  /** The last feature that was asked for. One that takes long to open may come after it. */
  private wanted = "";
  /** What the studio itself showed last, for coming back from a canvas that stands alone. */
  private readonly usual: string;
  readonly workerSource: string;
  private last: string | undefined;
  private closing: (() => void | Promise<void>) | undefined;
  private from: Element | null = null;
  /** Open while a person chooses a canvas. */
  browser: CanvasBrowser | undefined;
  /** Open while the host shell renders the canvas browser outside the canvas. */
  hostBrowser: HostCanvasBrowser | undefined;
  private readonly which = h("span", { dir: "auto" });
  /** The open sheet is the results, which stay open while a recording starts or stops. */
  private reading = false;
  /** The results are open in the drawer. In the sheet of a narrow screen they are `reading`. */
  private resultsOpen = false;
  /** Where each tab of the results was left. */
  private readonly tops = new Map<string, number>();
  private readonly go = h("button", { type: "button", id: "go" });
  private readonly time = h("div", { class: "time num", "aria-live": "off" });
  private readonly state = h("button", { type: "button", class: "state" });
  private readonly second = h("button", { type: "button", class: "b second" });
  private readonly peekText = h("span", { class: "words" });
  private readonly undo = iconButton("ביטול הפעולה", "undo", () => this.desk.board.undo());
  private readonly redo = iconButton("חזרה על הפעולה", "redo", () => this.desk.board.redo());
  private readonly floatingUndo = iconButton("ביטול הפעולה", "undo", () => this.desk.board.undo());
  private readonly floatingRedo = iconButton("חזרה על הפעולה", "redo", () =>
    this.desk.board.redo(),
  );
  private readonly runs = button("", "record", () => undefined, { class: "b quiet runs" });
  private goLook = "";
  private toolbarKey = "";
  private revision = 0;
  private recentTypes: string[] = [];
  /** Cached adaptive-development pipelines to show directly under "טרדים" in the Navigator. */
  private devMethods: readonly DevMethodEntry[] = [
    {
      id: "adaptive-development",
      title: "פיתוח אדפטיבי",
      note: "ברירת מחדל · תכנון, ביצוע, הערכה ואימות",
    },
  ];

  constructor(
    features: readonly (Feature | Elsewhere)[],
    chosen: (id: string) => void,
    usual: string,
    workerSource: string,
    server?: Server,
  ) {
    this.usual = usual;
    this.workerSource = workerSource;
    this.features = features;
    this.chosen = chosen;
    this.server = server;
    if (server?.has("canvases")) {
      server.watch(
        "canvases",
        { paths: ["development.template", "development.drafts", "development.published"] },
        (values) => {
          const tpl = values["development.template"] as
            | { id: string; description: string; steps: readonly unknown[] }
            | undefined;
          const pubs = (values["development.published"] ?? []) as readonly {
            id: string;
            versions: readonly {
              version: number;
              description: string;
              steps: readonly unknown[];
            }[];
          }[];
          const drafts = (values["development.drafts"] ?? []) as readonly {
            id: string;
            description: string;
            steps: readonly unknown[];
          }[];
          const items: DevMethodEntry[] = [];
          const seen = new Set<string>();
          if (tpl?.id) {
            seen.add(tpl.id);
            const pub = pubs.find((p) => p.id === tpl.id)?.versions.at(-1);
            items.push({
              id: tpl.id,
              title: "פיתוח אדפטיבי",
              note: pub
                ? `גרסה ${pub.version} · ${pub.steps.length} שלבים`
                : `ברירת מחדל · ${tpl.steps.length} שלבים`,
            });
          }
          for (const pub of pubs) {
            if (seen.has(pub.id)) continue;
            const latest = pub.versions.at(-1);
            if (!latest) continue;
            seen.add(pub.id);
            items.push({
              id: pub.id,
              title: latest.description || pub.id,
              note: `גרסה ${latest.version} · ${latest.steps.length} שלבים`,
            });
          }
          for (const d of drafts) {
            if (seen.has(d.id)) continue;
            seen.add(d.id);
            items.push({
              id: d.id,
              title: d.description || d.id,
              note: `טיוטה · ${d.steps.length} שלבים`,
            });
          }
          if (items.length) {
            this.devMethods = items;
            this.publishToolbar();
          }
        },
        () => undefined,
      );
    }
  }

  private async prepare(feature: Feature) {
    const desk = await feature.open(this),
      { board } = desk;
    this.desks.add(desk);
    board.onChange((part) => {
      if (this.desk?.board !== board) this.runningElsewhere();
      else {
        if (part === "graph" || part === "takes" || part === "voices") {
          this.canvas.render();
          this.steps();
          $("app").classList.toggle("closed", this.closed);
        }
        if (part !== "status" && part !== "panel") {
          this.canvas.select();
          if (part !== "select") {
            setTimeout(() => this.canvas.refreshExpanded(false));
          }
        }
        if (part === "panel" || part === "takes") desk.panel.render();
        this.tick();
      }
    });
    return desk;
  }

  /** The desk of a feature, opened once, whether or not it is on screen. */
  async deskOf(id: string) {
    let opening = this.opening.get(id);
    if (!opening) {
      opening = this.prepare(this.features.filter(isHere).find((f) => f.id === id)!);
      this.opening.set(id, opening);
      opening.catch(() => this.opening.delete(id));
    }
    return opening;
  }

  /** Goes where the app wants the page to go, also when that has a window of its own. */
  async visit({ feature, at, env }: StudioPlace) {
    if (!feature) {
      if (!this.feature || this.feature.alone) await this.open(this.last ?? this.usual);
      return;
    }
    const there = this.features.find((f) => f.id === feature);
    if (there && !isHere(there)) {
      there.go();
      if (this.feature) return;
    }
    await this.open(feature, at, env);
  }

  /** Puts a feature on screen, at one place in it when `at` is given. */
  async open(id: string, at?: string, env?: string, keepBrowser = false) {
    const all = this.features.filter(isHere),
      feature = all.find((f) => f.id === id) ?? all[0]!;
    this.wanted = feature.id;
    if (feature === this.feature) {
      if (at !== undefined) this.desk.goTo?.(at, env);
      return;
    }
    const desk = await this.deskOf(feature.id);
    if (this.wanted !== feature.id) return;
    void this.close(keepBrowser);
    if (this.feature) {
      this.desk.panel.hidden?.();
      this.desk.left?.();
    }
    this.feature = feature;
    this.desk = desk;
    if (desk.panel.empty) this.resultsOpen = false;
    if (!feature.alone) {
      this.last = feature.id;
      this.chosen(feature.id);
    }
    document.title = feature.title;
    let placed = false;
    if (this.canvas) placed = this.canvas.show(desk.board, desk.face);
    else {
      this.canvas = new CanvasView(desk.board, desk.face, {
        pick: this.pick,
        offers: (near) => this.suiting(near).length > 0,
        renderSettings: (nodeId, host) => fill(host, this.settings(nodeId)),
        onExpand: () => {
          this.cover();
          this.publishToolbar(true);
        },
      });
      this.canvas.render();
    }
    this.goLook = "";
    this.toolbarKey = "";
    this.head();
    this.steps();
    $("app").classList.toggle("closed", this.closed);
    this.mountResults();
    if (this.server?.active !== false) desk.shown?.();
    this.tick();
    if (!placed && !desk.begins) requestAnimationFrame(() => this.canvas.fit());
    if (at !== undefined) desk.goTo?.(at, env);
  }

  private mountResults() {
    const closeBtn = iconButton(`סגירת ${this.panelTitle}`, "close", () =>
      this.toggleResults(false),
    );
    const head = h("div", { class: "results-head" }, h("h2", {}, this.panelTitle), closeBtn);
    const tabs = h("div", { id: "tabs", role: "tablist" });
    const pane = h("div", { id: "pane" });
    $("results").replaceChildren(head, tabs, pane);
    this.mountPanel(tabs, pane);
    this.syncResultsDrawer();
  }

  /** Tells the app whether there is something here that going back would close first. */
  private cover() {
    $("peek").setAttribute("aria-expanded", String(this.reading || this.resultsOpen));
    this.server?.covered(
      !$("sheet").hidden ||
        Boolean(this.hostBrowser?.isOpen) ||
        this.canvas?.expandedId !== undefined ||
        this.resultsOpen,
    );
  }

  private topKey(tabs: Element) {
    return `${this.feature.id} ${tabs.querySelector("[aria-selected=true]")?.textContent ?? ""}`;
  }
  private mountPanel(tabs: HTMLElement, pane: HTMLElement) {
    this.desk.panel.mount(tabs, pane);
    pane.addEventListener("scroll", () => {
      if (pane.offsetParent) this.tops.set(this.topKey(tabs), pane.scrollTop);
    });
    pane.scrollTop = this.tops.get(this.topKey(tabs)) ?? 0;
  }

  private syncResultsDrawer() {
    $("side").hidden = !this.resultsOpen;
    $("app").classList.toggle("results-open", this.resultsOpen);
    if (this.resultsOpen) {
      this.desk.panel.redraw();
      $("pane").scrollTop = this.tops.get(this.topKey($("tabs"))) ?? 0;
    } else if (!this.reading) this.desk.panel.hidden?.();
    this.cover();
  }

  toggleResults(open: boolean) {
    if (open && this.desk.panel.empty) return;
    if (this.narrow.matches) {
      if (open && !this.reading) this.read();
      else if (!open) void this.close();
      return;
    }
    this.resultsOpen = open;
    this.syncResultsDrawer();
    requestAnimationFrame(() => this.canvas?.resize());
  }

  /** A canvas of fixed steps has nothing to add, and neither has one that nobody chose yet. */
  private get closed() {
    const { desk } = this;
    return desk.board.kit.nodes.every((d) => d.fixed || !desk.offers(d));
  }

  /** Fills the parts of the page that every feature shares, once. */
  start() {
    $("dock").prepend(
      iconButton("הוספת צומת", "plus", () => this.pick({}), { class: "ib dock-add" }),
    );
    fill($("bar"), this.go, this.second);
    fill($("facts"), this.time, this.state);
    fill($("peek"), icon("page"), this.peekText, icon("up"));
    fill($("undo-fab"), this.floatingUndo, this.floatingRedo);
    fill($("where"), this.where);
    fill(
      $("tools"),
      iconButton("הוספת צומת", "plus", () => this.pick({}), { class: "ib add" }),
      iconButton("התאמה למסך", "fit", () => this.canvas.fit()),
    );
    $("scrim").addEventListener("click", () => void this.close());
    let tapped = -Infinity,
      lastDesk: Desk | undefined;
    this.go.addEventListener("click", () => {
      if ((lastDesk === this.desk && performance.now() - tapped < 700) || this.desk.busy) return;
      lastDesk = this.desk;
      tapped = performance.now();
      this.desk.go(Promise.resolve(this.reading ? undefined : this.close()));
    });
    this.second.addEventListener("click", () => {
      if (!this.reading) void this.close();
      this.desk.second();
    });
    $("peek").addEventListener("click", () => this.toggleResults(!this.resultsOpen));
    setInterval(() => {
      if (document.hidden) return;
      if (this.desk.moving) this.tick();
      else this.runningElsewhere();
    }, 125);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      for (const d of this.desks) d.visible?.();
      this.tick();
    });
    window.addEventListener("keydown", (e) => this.key(e));
    const resize = () => {
      const narrow = this.narrow.matches,
        results = this.reading || this.resultsOpen,
        // The palette adapts in place. A fold or sidebar resize must not dismiss a search.
        picking = !$("sheet").hidden && $("sheet").querySelector(".palette-list") !== null;
      if (!picking && (!this.reading || !narrow)) void this.close(true);
      this.resultsOpen = results && !narrow;
      this.syncResultsDrawer();
      if (results && narrow && !this.reading && !picking) this.read();
      this.desk.panel.redraw();
      this.canvas.resize();
    };
    for (const m of [this.compact, this.tight, this.wide]) m.addEventListener("change", resize);
    const root = document.documentElement;
    let embedded = root.classList.contains("thread");
    new MutationObserver(() => {
      // The app may touch the root for other reasons, and those must not close what is open.
      if (embedded === root.classList.contains("thread")) return;
      embedded = !embedded;
      resize();
    }).observe(root, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener(STUDIO_THEME_EVENT, () => {
      for (const drawing of document.querySelectorAll("[data-paint]"))
        drawing.dispatchEvent(new Event(STUDIO_THEME_EVENT));
    });
    if (!this.server) return;
    this.server.onPlace = (place) => void this.visit(place).catch(complain);
    this.server.onBack = () => this.back();
    this.server.onBrowser = ({ command }) => {
      if (command.op === "close") {
        this.hostBrowser?.close();
        this.cover();
        return;
      }
      this.hostBrowser?.handle(command);
    };
    this.server.onToolbar = ({ action, tool }) => {
      if (!document.documentElement.classList.contains("thread")) return;
      switch (action) {
        case "choose":
          if (tool === undefined) this.choose();
          else {
            const held = this.desk.holding?.(true);
            if (held !== undefined) toast(held);
            else
              this.navigationEntries()
                .find((row) => row.key === tool)
                ?.run();
          }
          break;
        case "go":
          this.activate();
          break;
        case "undo":
          this.desk.board.undo();
          break;
        case "redo":
          this.desk.board.redo();
          break;
        case "fit":
          this.canvas.fit();
          break;
        case "tidy":
          this.desk.board.tidy(this.canvas.height);
          this.canvas.fit();
          break;
        case "add":
          this.pick({});
          break;
        case "boards":
          this.boards();
          break;
        case "results":
          this.toggleResults(true);
          break;
        case "tool":
          if (tool && this.desk.openTool) this.desk.openTool(tool);
          else this.toggleResults(true);
          break;
        case "focus":
          if (this.canvas.expandedId) this.canvas.reveal(this.canvas.expandedId);
          else if (this.desk.board.selected) this.canvas.expand(this.desk.board.selected);
          else this.canvas.fit();
          break;
        case "unfocus":
          this.canvas.collapse();
          this.desk.board.selected = undefined;
          this.desk.board.tell("select");
          this.publishToolbar(true);
          break;
      }
    };
    this.server.onActive = (active) => {
      if (active) this.desk.shown?.();
      else this.desk.left?.();
    };
  }

  /** The card, the page and the thread use the same guarded start/stop action. */
  activate() {
    this.go.click();
  }

  /** The back button of the device. Answers false when nothing was open, so back means leaving. */
  back() {
    if (this.hostBrowser?.isOpen) {
      this.hostBrowser.close();
      this.cover();
      return true;
    }
    if (!$("sheet").hidden) {
      void this.close();
      return true;
    }
    if (this.canvas?.expandedId) {
      this.canvas.collapse();
      return true;
    }
    if (this.resultsOpen) {
      this.toggleResults(false);
      return true;
    }
    return false;
  }

  private key(e: KeyboardEvent) {
    const { board } = this.desk;
    if (e.key === "Tab" && !$("sheet").hidden && !this.reading) {
      const all = [
          ...$("sheet").querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]"),
        ].filter((el) => !el.matches(":disabled") && el.getClientRects().length),
        end = e.shiftKey ? all[0] : all.at(-1),
        inside = $("sheet").contains(document.activeElement);
      if (!inside || document.activeElement === end || document.activeElement === $("sheet")) {
        e.preventDefault();
        (e.shiftKey ? all.at(-1) : all[0])?.focus();
      }
      return;
    }
    if (e.key === "Escape") {
      if (!$("sheet").hidden) void this.close();
      else if (!this.canvas.escape() && this.resultsOpen) this.toggleResults(false);
      return;
    }
    if ((e.target as Element).closest("input, textarea, select")) return;
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
      e.preventDefault();
      if (e.shiftKey) board.redo();
      else board.undo();
    } else if (
      (e.key === "Delete" || e.key === "Backspace") &&
      $("sheet").hidden &&
      !this.canvas.expandedId
    ) {
      if (board.wire) board.disconnect(board.wire);
      else if (board.selected) board.remove(board.selected);
    }
  }

  close(keepHostBrowser = false): void | Promise<void> {
    if (!keepHostBrowser && this.hostBrowser?.isOpen) {
      this.hostBrowser.close();
      this.cover();
    }
    if ($("sheet").hidden) return;
    $("sheet").hidden = true;
    $("scrim").hidden = true;
    this.reading = false;
    this.cover();
    const f = this.closing;
    this.closing = undefined;
    const done = f?.();
    if (this.from instanceof HTMLElement && this.from.isConnected)
      this.from.focus({ preventScroll: true });
    return done;
  }

  sheet(title: string, body: Child, tall = false, onClose?: () => void | Promise<void>) {
    void this.close();
    this.from = document.activeElement;
    this.closing = onClose;
    const el = $("sheet"),
      x = iconButton("סגירה", "close", () => void this.close());
    el.classList.toggle("tall", tall);
    el.setAttribute("aria-label", title);
    fill(el, h("header", {}, h("h2", {}, title), x), h("div", { class: "body" }, body));
    el.hidden = false;
    $("scrim").hidden = false;
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    this.cover();
  }

  private groupOf(featureId: string) {
    return NAV_GROUPS.find((g) => g.featureIds.includes(featureId));
  }

  /** The top line: which feature this is, and what can be done with it. */
  private head() {
    const { feature, desk, server } = this;
    const history = desk.tools?.().find((t) => t.id === "runs");
    fill(
      $("top"),
      server?.has("app.leave")
        ? iconButton("יציאה מהאולפן", "back", () => void server.ask("app.leave", null), {
            class: "ib leave",
          })
        : undefined,
      feature.alone
        ? h("h1", {}, feature.title)
        : h(
            "h1",
            {},
            h(
              "button",
              {
                type: "button",
                class: "which",
                "aria-haspopup": "dialog",
                title: "בחירת קנבס",
                onclick: () => this.choose(),
              },
              h("strong", {}, icon(feature.icon), this.which, icon("down")),
            ),
          ),
      this.runs,
      history && iconButton(history.title, "turn", () => desk.openTool?.(history.id)),
      iconButton("פעולות בקנבס", "more", () => {
        const tools = desk.tools?.().filter((t) => t.id !== "runs") ?? [];
        this.sheet("פעולות בקנבס", [
          h(
            "div",
            { class: "actions" },
            button(
              "סידור הכרטיסים",
              "tidy",
              () => {
                void this.close();
                this.desk.board.tidy(this.canvas.height);
                this.canvas.fit();
              },
              { class: "b quiet" },
            ),
            button(
              "התאמה למסך",
              "fit",
              () => {
                void this.close();
                this.canvas.fit();
              },
              { class: "b quiet" },
            ),
          ),
          tools.length
            ? [
                h("h3", {}, "תוצאות וכלים"),
                tools.map((t) =>
                  h(
                    "button",
                    {
                      type: "button",
                      class: "item",
                      onclick: () => {
                        void this.close();
                        desk.openTool?.(t.id);
                      },
                    },
                    h(
                      "span",
                      { class: "grow" },
                      h("strong", {}, t.title),
                      t.note ? h("small", {}, t.note) : undefined,
                    ),
                  ),
                ),
              ]
            : undefined,
        ]);
      }),
    );
    $("peek").hidden = !!desk.panel.empty || !!history;
    $("peek").setAttribute("aria-label", this.panelTitle);
    this.runningElsewhere();
  }

  private steps() {
    const canUndo = this.desk.board.canUndo;
    const canRedo = this.desk.board.canRedo;
    (this.undo as HTMLButtonElement).disabled = !canUndo;
    (this.redo as HTMLButtonElement).disabled = !canRedo;
    this.floatingUndo.hidden = !canUndo;
    this.floatingRedo.hidden = !canRedo;
    const fab = document.getElementById("undo-fab");
    if (fab) fab.hidden = !canUndo && !canRedo;
  }

  /** A recording goes on when another feature is on screen, and stays one tap away. */
  private runningElsewhere() {
    const other = this.features.filter(isHere).find((f) => f !== this.feature && f.running?.()),
      text = other?.running?.() ?? "";
    this.runs.hidden = !other;
    if (!other) return;
    const label = this.runs.querySelector("span");
    if (label) label.textContent = text;
    else this.runs.append(h("span", { class: "num" }, text));
    this.runs.setAttribute("aria-label", `${other.title}: ${text}`);
    this.runs.onclick = () => void this.open(other.id);
  }

  private noteOf(f: Feature | Elsewhere) {
    return isHere(f) ? f.running?.() : undefined;
  }
  /** The features that a person can choose from here. */
  places() {
    return this.feature.alone ? [] : this.features;
  }
  /** The same ones by their subject, without opening any of them. */
  groups() {
    return NAV_GROUPS.map(({ title, featureIds }) => ({
      title,
      features: featureIds.flatMap((id) => {
        const f = this.places().find((v) => v.id === id);
        return f
          ? [
              {
                ...f,
                elsewhere: !isHere(f),
                status: this.noteOf(f),
                run: () => {
                  if (isHere(f)) void this.open(f.id).catch(complain);
                  else f.go();
                },
              },
            ]
          : [];
      }),
    })).filter((g) => g.features.length);
  }

  navigationEntries(): NavEntry[] {
    if (this.feature.alone) return [];
    const byId = new Map(this.features.map((f) => [f.id, f] as const));
    const out: NavEntry[] = [];
    for (const group of NAV_GROUPS) {
      if (group.id === "general") {
        const gen = byId.get("general");
        if (gen && isHere(gen)) {
          out.push({
            groupId: group.id,
            groupTitle: group.title,
            key: "general:blank",
            featureId: "general",
            icon: "plus",
            title: "קנבס ריק חדש",
            note: "לוח חופשי בסגנון n8n: שלב מצלמה, מיקרופון, סוכנים והוקים",
            active: this.feature.id === "general" && this.desk.doc === "general-blank",
            run: () => void this.open("general", "general-blank").catch(complain),
          });
        }
      }
      for (const id of group.featureIds) {
        const f = byId.get(id);
        if (!f) continue;
        if (id === "development") {
          // Show each adaptive-development method directly inside the Threads group!
          for (const method of this.devMethods) {
            out.push({
              groupId: group.id,
              groupTitle: group.title,
              key: "development:" + method.id,
              featureId: "development",
              icon: "tidy",
              title: method.title,
              note: method.note,
              active: this.feature.id === "development" && this.desk.doc === method.id,
              run: () => void this.open("development", method.id).catch(complain),
            });
          }
          continue;
        }
        out.push({
          groupId: group.id,
          groupTitle: group.title,
          key: f.id,
          featureId: f.id,
          icon: f.icon,
          title: f.title,
          note: f.note,
          active: f === this.feature && !(id === "general" && this.desk.doc === "general-blank"),
          run: () => {
            if (isHere(f)) void this.open(f.id).catch(complain);
            else f.go();
          },
        });
      }
    }
    return out;
  }

  /** The one place to choose a canvas. */
  browse(filter: Filter) {
    if (this.feature.alone) return;
    if (this.hostBrowser?.isOpen && filter === "all") return this.hostBrowser.close();
    if (this.server?.hasBrowser) {
      void this.close();
      this.hostBrowser = new HostCanvasBrowser(this, filter, (state) => {
        this.server?.publishBrowser({ t: "browser", ...state });
        this.cover();
      });
      this.cover();
      return;
    }
    this.browser = new CanvasBrowser(this, filter);
  }
  choose() {
    this.browse("all");
  }

  /** The nodes that can go in this place. */
  private suiting(near: Near): readonly NodeDef[] {
    const { board } = this.desk,
      { wire } = near,
      from = wire ? { id: wire.from, port: wire.out } : near.from,
      to = wire ? { id: wire.to, port: wire.in } : near.to,
      out = from && board.def(from.id).outputs.find((p) => p.id === from.port),
      into = to && board.def(to.id).inputs.find((p) => p.id === to.port),
      fixed = wire ? isFixed(board.kit, board.graph, wire) : from && into?.fixed;
    return board.kit.nodes.filter(
      (d) =>
        !d.fixed &&
        !(d.single && board.graph.nodes.some((n) => n.type === d.type)) &&
        (!out || d.inputs.some((p) => meets(out, p))) &&
        (!into || d.outputs.some((p) => meets(p, into))) &&
        this.desk.offers(d) &&
        (!fixed || d.extra || (wire !== undefined && board.stays(d, wire))),
    );
  }

  private addFromPalette(
    d: NodeDef,
    near: Parameters<CanvasActions["pick"]>[0],
    chosen: () => void,
  ) {
    const { board } = this.desk;
    this.recentTypes = [d.type, ...this.recentTypes.filter((t) => t !== d.type)].slice(0, 6);
    const spot =
      near.at && !near.wire
        ? { x: near.at.x - 104, y: near.from ? near.at.y : near.at.y - 110 }
        : this.canvas.spot({
            ...(near.from ? { from: near.from.id } : {}),
            ...(near.to ? { to: near.to.id } : {}),
            ...(near.wire ? { wire: near.wire } : {}),
          });
    const free = Object.keys(near).length ? near : this.followSelected(d),
      made = board.add(d, spot, free);
    board.lead(made.id, true);
    const { wires } = board.graph,
      between = wires.some((w) => w.to === made.id) && wires.some((w) => w.from === made.id);
    chosen();
    if (between) {
      board.tidy(this.canvas.height, false);
    }
    this.canvas.expand(made.id);
  }

  private palette(near: Parameters<CanvasActions["pick"]>[0], chosen: () => void) {
    const { board } = this.desk,
      list = h("div", { class: "palette-list" }),
      search = h("input", {
        type: "search",
        enterkeyhint: "search",
        autocomplete: "off",
        placeholder: "חיפוש צומת",
        "aria-label": "חיפוש צומת",
      }) as HTMLInputElement;
    const draw = () => {
      const q = search.value.trim().toLowerCase(),
        all = this.suiting(near).filter(
          (d) => !q || `${d.title} ${d.hint} ${d.type}`.toLowerCase().includes(q),
        );
      const recents = !q
        ? this.recentTypes
            .map((type) => all.find((d) => d.type === type))
            .filter((d): d is NodeDef => d !== undefined)
        : [];
      fill(
        list,
        recents.length
          ? [
              h("h3", {}, "אחרונים"),
              h(
                "div",
                { class: "palette-recent" },
                recents.map((d) =>
                  button(d.title, d.icon, () => this.addFromPalette(d, near, chosen), {
                    class: "chip",
                  }),
                ),
              ),
            ]
          : undefined,
        board.kit.groups.map(([group, label]) => {
          const found = all.filter((d) => d.group === group);
          return found.length
            ? [
                h("h3", {}, label),
                found.map((d) =>
                  h(
                    "button",
                    {
                      type: "button",
                      class: "item",
                      onclick: () => this.addFromPalette(d, near, chosen),
                    },
                    icon(d.icon),
                    h(
                      "span",
                      { class: "grow" },
                      h("strong", {}, d.title),
                      h("small", {}, d.hint, this.desk.extra?.(d)),
                    ),
                  ),
                ),
              ]
            : undefined;
        }),
      );
      if (!all.length)
        fill(list, h("p", { class: "empty" }, q ? "אין צומת כזה" : "אין עכשיו מה להוסיף"));
    };
    search.addEventListener("input", () => {
      draw();
      list.scrollTop = 0;
    });
    draw();
    return [h("label", { class: "palette-search" }, icon("search"), search), list];
  }

  private followSelected(def: NodeDef): Near {
    const { board } = this.desk,
      last =
        def.extra && !def.outputs.length
          ? board.graph.nodes.toSorted((a, b) => b.y - a.y).map((n) => n.id)
          : [];
    for (const id of [board.selected, ...last]) {
      if (id === undefined) continue;
      const out = def.inputs
        .map((into) => onwardPort(board.ports(id, "outputs"), into))
        .find((p) => p !== undefined);
      if (out) return { from: { id, port: out.id } };
    }
    return {};
  }

  private readonly pick: CanvasActions["pick"] = (near) => {
    if (!this.suiting(near).length) return toast("אין צומת שמתאים לכאן");
    this.sheet(
      near.wire || (near.from && near.to)
        ? "מה להוסיף באמצע?"
        : near.from
          ? "מה יקרה עם זה?"
          : near.to
            ? "מאיפה זה יגיע?"
            : "הוספת צומת",
      this.palette(near, () => void this.close()),
      true,
    );
  };

  /** Renders all node settings cleanly inside the expanded node card itself. */
  private settings(id: string): Child {
    const { desk } = this,
      { board } = desk,
      def = board.def(id),
      n = board.node(id)!;
    const hint = desk.hint?.(id) ?? def.hint;
    const visibleFields = def.fields.filter((f) => !f.when || f.when(n.params));
    return [
      hint ? h("p", { class: "dim small node-hint" }, hint) : undefined,
      desk.above?.(id),
      visibleFields.map((f) => {
        const initial = f.unset === undefined ? f.value : null;
        const reset = iconButton(`איפוס ${f.label} לברירת מחדל`, "undo", () => {
          board.setParam(id, f.id, structuredClone(initial));
          this.again();
        });
        const changed = (value: FieldEdit["value"]) => {
          reset.disabled = JSON.stringify(value ?? null) === JSON.stringify(initial);
        };
        const edit: FieldEdit = {
          value: f.unset === undefined ? (n.params[f.id] ?? f.value) : n.params[f.id],
          params: n.params,
          set: (v, redraw) => {
            board.setParam(id, f.id, v);
            changed(v);
            if (redraw) this.again();
          },
        };
        changed(edit.value);
        return h(
          "div",
          { class: "setting-row" },
          fieldOr(f, edit, () => desk.field?.(id, f, edit) ?? fieldView(f, edit)),
          reset,
        );
      }),
      desk.below?.(id),
      h(
        "div",
        { class: "actions" },
        desk.actions?.(id),
        def.fixed
          ? undefined
          : button(
              "מחיקה",
              "trash",
              () => {
                this.canvas.collapse();
                board.remove(id);
                toast("הצומת נמחק", { label: "ביטול", run: () => board.undo() });
              },
              { class: "b bad" },
            ),
      ),
    ];
  }

  private titleOf(id: string) {
    const { desk } = this;
    return desk.title?.(id) ?? desk.board.def(id).title;
  }

  /** Brings a card into view and opens its inline settings. */
  show(id: string) {
    void this.close();
    const { board } = this.desk;
    if (!board.node(id)) return;
    board.selected = id;
    board.wire = undefined;
    board.tell("select");
    this.canvas.expand(id);
  }

  /** Something behind the open inline settings changed. Someone who is typing there is left alone. */
  redraw() {
    this.canvas?.refreshExpanded(false);
  }

  /** Re-renders the open inline settings in place after one field changed what others offer. */
  again() {
    this.canvas?.refreshExpanded(true);
  }

  /** One undo takes all of it back: the cards, their places and what the canvas is called. */
  load(graph: Graph, savedId?: string, label?: string) {
    this.canvas.collapse();
    const before = new Map(this.desk.board.graph.nodes.map((n) => [n.id, `${n.x} ${n.y}`]));
    this.desk.load(graph, savedId, label);
    void this.close(true);
    // Someone chose where the cards of a saved canvas stand, and of one that only changed.
    const chosen =
      savedId !== undefined ||
      this.desk.board.graph.nodes.some((n) => before.get(n.id) === `${n.x} ${n.y}`);
    if (!chosen || this.canvas.overlaps()) this.desk.board.tidy(this.canvas.height, false);
    if (this.desk.begins) this.canvas.begin();
    else this.canvas.fit();
  }

  boards() {
    this.browse("templates");
  }

  private get panelTitle() {
    return this.desk.panel.title ?? "תוצאות";
  }

  /** The panel in a sheet, for a screen without a side drawer. */
  private read() {
    const tabs = h("div", { id: "tabs", role: "tablist" }),
      pane = h("div", { id: "pane" });
    $("results").replaceChildren();
    this.sheet(this.panelTitle, [], true, () => {
      // Only one set of tab and panel IDs can be mounted at a time.
      $("sheet").replaceChildren();
      this.mountResults();
    });
    const body = $("sheet").querySelector<HTMLElement>(".body")!;
    body.replaceWith(h("div", { class: "hold" }, tabs, pane));
    this.reading = true;
    this.cover();
    this.mountPanel(tabs, pane);
  }

  private currentFocus(): StudioFocus {
    const { desk, feature, canvas } = this;
    const nodeId = canvas?.expandedId ?? desk.board.selected;
    const nodeTitle = nodeId && desk.board.node(nodeId) ? this.titleOf(nodeId) : undefined;
    const canvasTitle = desk.board.pipelineName || desk.docTitle || feature.title;
    const canvasId = desk.doc || (feature.id === "dictation" ? desk.board.pipelineId : undefined);
    const { nodes } = desk.board.graph;
    const ways = branches(desk.board.graph);
    const graphSummary = nodes.length
      ? `${nodes.length} צמתים: ${ways
          .slice(0, 6)
          .map((way) => way.map((id) => this.titleOf(id)).join(" → "))
          .join("; ")}${ways.length > 6 ? "…" : ""}`
      : "קנבס ריק";
    return {
      feature: feature.id,
      featureTitle: feature.title,
      ...(canvasId ? { canvasId } : {}),
      canvasTitle,
      ...(nodeId ? { nodeId, ...(nodeTitle ? { nodeTitle } : {}) } : {}),
      graphSummary,
    };
  }

  private publishToolbar(force = false) {
    if (!this.server || !this.desk || !this.feature) return;
    const { go } = this.desk.bar();
    const group = this.groupOf(this.feature.id);
    const pipelines = this.navigationEntries().map(({ key, groupTitle, title, note, active }) => ({
      key,
      group: groupTitle,
      title,
      note,
      active,
    }));
    const picker = this.feature.alone ? this.feature.note : (group?.title ?? "סטודיו");
    const title = this.desk.board.pipelineName || this.desk.docTitle || this.feature.title;
    // What is written in the chat is not about its own settings.
    const focus = this.feature.alone ? undefined : this.currentFocus();
    const canUndo = this.desk.board.canUndo;
    const canRedo = this.desk.board.canRedo;
    const canAdd = !this.closed;
    const disabled = go.look === "off";
    const stopping = go.look === "stop";
    const tools = this.desk.tools?.() ?? [];
    const key = JSON.stringify([
      picker,
      pipelines,
      title,
      go.label,
      go.icon,
      disabled,
      stopping,
      canUndo,
      canRedo,
      canAdd,
      focus,
      tools,
    ]);
    if (!force && this.toolbarKey === key) return;
    this.toolbarKey = key;
    this.server.publish({
      t: "toolbar",
      revision: ++this.revision,
      picker,
      pipelines,
      title,
      label: go.label,
      icon: go.icon,
      disabled,
      stopping,
      canUndo,
      canRedo,
      canAdd,
      editable: true,
      ...(focus ? { focus } : {}),
      ...(tools.length ? { tools } : {}),
    });
  }

  private drawBar() {
    const { go, time, text, tone, second, inspect } = this.desk.bar(),
      look = `${go.label}|${go.icon}|${go.look ?? ""}`;
    if (this.goLook !== look) {
      this.goLook = look;
      fill(this.go, icon(go.icon), h("span", {}, go.label));
      this.go.classList.toggle("stop", go.look === "stop");
      this.go.disabled = go.look === "off";
      this.go.dataset.icon = go.icon;
      this.go.title = go.label;
      this.go.setAttribute("aria-label", go.label);
    }
    this.steps();
    this.publishToolbar(false);
    if (time !== undefined) this.time.textContent = time;
    this.time.hidden = !this.desk.moving;
    $("facts").hidden = !tone && !this.desk.moving && !inspect;
    $("facts").title = text;
    this.state.onclick = inspect ?? null;
    this.state.disabled = !inspect;
    this.state.textContent = text;
    this.state.className = `state ${tone ?? ""}`;
    this.second.hidden = !second;
    if (this.second.textContent !== second) this.second.textContent = second;
  }

  /** Says above the canvas which place is open, and lists the others. */
  private readonly where = h("button", {
    type: "button",
    "aria-haspopup": "dialog",
    onclick: () => this.browse("scope"),
  });
  private drawWhere() {
    const { where } = this.desk;
    $("where").hidden = where === undefined;
    if (where === undefined || this.where.dataset.at === where) return;
    this.where.dataset.at = where;
    fill(
      this.where,
      h("span", { class: "dim" }, "חל על:"),
      h("strong", { dir: "auto" }, where),
      icon("down"),
    );
  }

  tick() {
    this.canvas.tick();
    this.drawWhere();
    const title = this.desk.docTitle ?? this.feature.title;
    if (this.which.textContent !== title) {
      this.which.textContent = title;
      // A narrow bar hides the words, and the button still has to say what it is.
      this.which.closest("button")?.setAttribute("aria-label", `בחירת קנבס · ${title}`);
    }
    this.desk.panel.tick?.();
    this.drawBar();
    const { text, rest, live } = this.desk.peek();
    $("peek").classList.toggle("live", live ?? false);
    this.peekText.textContent = text || this.panelTitle;
    $("peek").title = text || rest;
    this.peekText.classList.toggle("dim", !text);
  }
}
