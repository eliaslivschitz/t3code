/** The live picture of the phone's camera on the cards of the camera's canvas. */
import type { Json, StudioLiveCamera } from "@t3tools/client-runtime/studio/protocol";

import { h, iconButton } from "../dom.ts";
import type { Server } from "../server.ts";

export interface CameraView {
  readonly id: string;
  /** The picture after the pipeline's effect, or as the camera sees it. */
  readonly effect: boolean;
}
type State = StudioLiveCamera["state"] | "nowhere" | "paused";

const SAID: Record<State, string> = {
  paused: "התצוגה נעצרה",
  starting: "מתחיל",
  on: "",
  busy: "המצלמה בשימוש",
  denied: "אין הרשאה למצלמה",
  failed: "המצלמה לא נפתחה. נגיעה מנסה שוב",
  nowhere: "התצוגה עובדת בטלפון שמצלם",
};
const NO_MODEL = "מודל הראייה לא פועל";
const nameOf = (view: CameraView) => (view.effect ? "אחרי העיבוד" : "לפני העיבוד");

/** Wider ones look the same on a phone, and take longer to arrive. */
const WIDEST = 960;
/** A slider that is being moved changes the pipeline many times a second. */
const SETTLE_MS = 250;
const AGAIN_MS = 1000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const painted = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** One place that shows a view: its card, or the whole window. */
class Screen {
  view: CameraView;
  readonly canvas = h("canvas", { "aria-hidden": "true" });
  readonly line = h("span", { class: "say" });
  readonly el: HTMLElement;
  private full = false;

  constructor(view: CameraView, around: (...inside: Node[]) => HTMLElement) {
    this.view = view;
    this.el = around(this.canvas, this.line);
  }
  draw(picture: CanvasImageSource, width: number, height: number) {
    const { canvas } = this;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.getContext("2d")!.drawImage(picture, 0, 0);
    if (this.full) return;
    this.full = true;
    this.el.classList.add("full");
  }
  say(state: State, text: string | undefined) {
    const kept = state === "on" || state === "starting";
    if (!kept) this.full = false;
    this.el.classList.toggle("full", this.full);
    this.el.classList.toggle("none", state === "nowhere");
    this.line.textContent =
      state === "on" && text !== undefined && this.view.effect
        ? NO_MODEL
        : this.full
          ? ""
          : SAID[state === "on" ? "starting" : state];
    this.line.title = text ?? "";
  }
}

/**
 * Keeps the camera running while there is a view to show. Give it the views and the pipeline of the
 * canvas with `set` after every change, put `elementOf` on the cards, and tell with `look` whether
 * the canvas is on screen.
 */
export class CameraViews {
  private readonly server: Server | undefined;
  private readonly cards = new Map<string, Screen>();
  private large: Screen | undefined;
  private state: State;
  private text: string | undefined;
  private pipeline: Json | null = null;
  /** The pipeline that the camera was last asked for, as text. */
  private asked: string | undefined;
  private stop: (() => void) | undefined;
  /** What is followed now. The one before may still say something. */
  private following: object | undefined;
  private settling: ReturnType<typeof setTimeout> | undefined;
  /** The loop that asks for frames now. An older one ends when it sees another here. */
  private pulling: object | undefined;
  /** Gives the back button to whoever had it before the large picture. */
  private restore: (() => void) | undefined;
  /** The canvas is the one on screen. */
  private looked = false;

  constructor(server: Server | undefined) {
    this.server = server;
    this.state = server?.has("camera.live") ? "starting" : "nowhere";
    document.addEventListener("visibilitychange", () => this.turn());
  }
  get showing() {
    return this.looked && this.cards.size > 0;
  }
  look(on: boolean) {
    this.looked = on;
    if (!on) this.shrink();
    this.turn();
    this.say();
  }
  /** Runs the camera while somebody can see a view, and only then. */
  private turn() {
    clearTimeout(this.settling);
    if (!this.looked || document.hidden || this.cards.size === 0) this.end();
    else if (!this.stop) this.follow();
    else if (JSON.stringify(this.pipeline) !== this.asked)
      this.settling = setTimeout(() => this.follow(), SETTLE_MS);
  }

  set(views: readonly CameraView[], pipeline: Json | null) {
    const ids = new Set(views.map((view) => view.id));
    for (const id of this.cards.keys()) if (!ids.has(id)) this.cards.delete(id);
    for (const view of views) {
      const card = this.cards.get(view.id);
      if (card) card.view = view;
      else this.cards.set(view.id, this.card(view));
      this.cards.get(view.id)!.el.setAttribute("aria-label", `תצוגת המצלמה, ${nameOf(view)}`);
    }
    if (this.large && !ids.has(this.large.view.id)) this.shrink();
    this.pipeline = pipeline;
    this.turn();
    this.say();
  }
  elementOf(id: string): HTMLElement | undefined {
    return this.cards.get(id)?.el;
  }

  private card(view: CameraView) {
    const screen = new Screen(view, (...inside) =>
      // A card is dragged by whatever is not marked as something to press.
      h(
        "button",
        { type: "button", class: "camview", "data-act": "view", onclick: () => this.tap(screen) },
        inside,
      ),
    );
    return screen;
  }
  private tap(screen: Screen) {
    if (this.state === "failed") this.follow();
    else if (screen.el.classList.contains("full")) this.enlarge(screen);
  }

  private follow() {
    const { server, stop } = this;
    if (!server?.has("camera.live")) return;
    this.asked = JSON.stringify(this.pipeline);
    const mine = {};
    this.following = mine;
    // The new one starts before the old one stops, so the camera stays open between the two.
    this.stop = server.watch(
      "camera.live",
      { pipeline: this.pipeline },
      (live) => {
        if (this.following === mine) this.hear(live.state, live.text);
      },
      (no) => {
        if (this.following === mine) this.hear("failed", no.message);
      },
    );
    stop?.();
  }
  private end() {
    this.stop?.();
    this.stop = this.following = this.pulling = undefined;
    if (this.state !== "nowhere") this.state = "starting";
  }

  private hear(state: State, text: string | undefined) {
    this.state = state;
    this.text = text;
    if (state === "on") void this.pull();
    // While it starts again the last picture stays, and the camera may still be giving more.
    else if (state !== "starting") this.pulling = undefined;
    this.say();
  }
  private say() {
    for (const screen of this.screens()) screen.say(this.looked ? this.state : "paused", this.text);
  }
  private screens() {
    return this.large ? [...this.cards.values(), this.large] : [...this.cards.values()];
  }

  /** Asks for the next frames only once the last ones are on the screen. */
  private async pull() {
    const mine = {};
    this.pulling = mine;
    while (this.pulling === mine) {
      // The cards are behind the large picture, and need nothing until it closes.
      const shown = this.large ? [this.large] : [...this.cards.values()];
      const views = shown.map(({ el, view }) => ({ ...view, width: this.widthOf(el) }));
      const frames = await this.server!.ask("camera.frames", { views }, { seconds: 10 }).catch(
        () => [],
      );
      const pictures = await Promise.all(
        frames.map(async (frame) => (frame ? pictureOf(frame.jpeg) : undefined)),
      );
      const isMine = this.pulling === mine;
      pictures.forEach((picture, index) => {
        if (!picture) return;
        if (isMine) shown[index]!.draw(picture, picture.width, picture.height);
        picture.close();
      });
      if (!isMine) return;
      if (pictures.some(Boolean)) {
        this.say();
        await painted();
      } else await wait(AGAIN_MS);
    }
  }
  private widthOf(el: HTMLElement) {
    const wide = this.large?.el === el ? window.innerWidth : el.offsetWidth || 200;
    return Math.min(WIDEST, Math.round(wide * Math.min(2, window.devicePixelRatio)));
  }

  /** Shows one view on the whole window, until its button, Escape or back closes it. */
  private enlarge(from: Screen) {
    const { server } = this;
    if (!server || this.large) return;
    const dialog = h("dialog", {
      class: "camlarge",
      "aria-label": `תצוגת המצלמה, ${nameOf(from.view)}`,
      onclose: () => {
        if (this.large?.el === dialog) this.shrink();
      },
      // Escape would also close what is open under this.
      onkeydown: (e: Event) => e.stopPropagation(),
    });
    const large = new Screen(from.view, (...inside) => {
      dialog.append(
        ...inside,
        h(
          "header",
          {},
          h("span", {}, nameOf(from.view)),
          iconButton("סגירה", "close", () => this.shrink()),
        ),
      );
      return dialog;
    });
    // Until a wider frame comes, the one of the card.
    large.draw(from.canvas, from.canvas.width, from.canvas.height);
    this.large = large;
    const back = server.onBack;
    server.onBack = () => this.shrink();
    this.restore = () => {
      server.onBack = back;
      server.covered(document.getElementById("sheet")?.hidden === false);
    };
    server.covered(true);
    document.body.append(dialog);
    dialog.showModal();
    this.say();
  }
  private shrink() {
    const { large } = this;
    if (!large) return;
    this.large = undefined;
    (large.el as HTMLDialogElement).close();
    large.el.remove();
    this.restore?.();
    this.restore = undefined;
  }
}

const pictureOf = async (jpeg: string) => {
  const bytes = Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: "image/jpeg" })).catch(() => undefined);
};
