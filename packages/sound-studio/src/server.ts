import type {
  FromStudio,
  StudioEnvironment,
  StudioErrorCode,
  StudioOp,
  StudioOps,
  StudioPlace,
  StudioTopic,
  StudioTopics,
  ToStudio,
} from "@t3tools/client-runtime/studio/protocol";

type Ready = Extract<ToStudio, { readonly t: "ready" }>;
type Data<K extends StudioTopic> = StudioTopics[K]["data"];

const SAID: Record<StudioErrorCode, string> = {
  not_connected: "אין עכשיו חיבור למחשב",
  forbidden: "לחיבור הזה אין הרשאה לזה",
  conflict: "זה השתנה בינתיים במקום אחר",
  unknown: "לא ברור אם זה הצליח",
  unsupported: "האפליקציה הזאת לא מכירה את זה. אולי צריך לעדכן אותה",
  outdated: "הגרסה של T3 Code במחשב ישנה מדי בשביל זה. צריך לעדכן אותה",
  failed: "זה לא הצליח",
};
/** An answer of "no" from the app, said in words that a person understands. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- The page is plain TypeScript, without Effect.
export class Refusal extends Error {
  readonly code: StudioErrorCode;
  readonly data: unknown;
  constructor(code: StudioErrorCode, detail: string, data?: unknown) {
    super(code === "failed" && detail ? `${SAID.failed}: ${detail}` : SAID[code]);
    this.code = code;
    this.data = data;
  }
}

/** One thing as every computer tells it, for what each of them has its own part of. */
export type Each<T> = readonly { readonly env: string; readonly data: T }[];

interface Waiting {
  readonly resolve: (data: unknown) => void;
  readonly reject: (no: Refusal) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}
interface Watching {
  readonly start: () => void;
  readonly on: (data: unknown) => void;
  readonly lost: ((no: Refusal) => void) | undefined;
}

/** The way to an app and back. */
export interface Line {
  send(message: FromStudio): void;
  /** Tells every message of the app from now on. */
  hear(on: (message: ToStudio) => void): void;
}
/** Whatever shows this page: a WebView of the app, or the web app around the frame. */
function around(): Line | undefined {
  const { ReactNativeWebView: app } = globalThis as {
    ReactNativeWebView?: { postMessage(text: string): void };
  };
  if (!app && window.parent === window) return undefined;
  return {
    send: app
      ? // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's bridge takes only text.
        (message) => app.postMessage(JSON.stringify(message))
      : (message) => window.parent.postMessage(message, "*"),
    hear: (on) =>
      window.addEventListener("message", (e: MessageEvent<ToStudio>) => {
        if (e.source === window.parent && typeof e.data === "object" && e.data !== null) on(e.data);
      }),
  };
}

/** A computer that is there, and keeps the settings like the others, can stand for all of them. */
const fit = ({ state, shares }: StudioEnvironment) => (state === "on" ? 2 : 0) + (shares ? 1 : 0);

/** The line to the app, which all canvases of the page share. */
class Link {
  readonly sound: Ready["sound"];
  readonly servers = new Set<Server>();
  envs: readonly StudioEnvironment[] = [];
  /** The computer for whatever is the same on all of them. Nobody chooses it. */
  home: string | null;
  onPlace: ((place: StudioPlace) => void) | undefined;
  onBack: (() => void) | undefined;
  onToolbar: ((message: Extract<ToStudio, { t: "toolbar" }>) => void) | undefined;
  onBrowser: ((message: Extract<ToStudio, { t: "browser" }>) => void) | undefined;
  private controls: Extract<FromStudio, { t: "toolbar" }> | undefined;
  private browserState: Extract<FromStudio, { t: "browser" }> | undefined;
  private toolbar: boolean;
  private browser: boolean;
  get hasBrowser() {
    return this.browser;
  }
  publish(controls: Extract<FromStudio, { t: "toolbar" }>) {
    this.controls = controls;
    if (this.toolbar) this.send(controls);
  }
  publishBrowser(state: Extract<FromStudio, { t: "browser" }>) {
    this.browserState = state;
    if (this.browser) this.send(state);
  }
  active = true;
  onActive: ((active: boolean) => void) | undefined;
  private readonly send: (message: FromStudio) => void;
  private offers: ReadonlySet<string>;
  private readonly waiting = new Map<number, Waiting>();
  private readonly watching = new Map<number, Watching>();
  private isCovered = false;
  private last = 0;

  constructor(send: (message: FromStudio) => void, ready: Ready) {
    this.send = send;
    this.sound = ready.sound;
    this.toolbar = !!ready.toolbar;
    this.browser = !!ready.browser;
    globalThis.document?.documentElement?.toggleAttribute?.("data-toolbar", this.toolbar);
    if (this.toolbar) globalThis.document?.documentElement?.classList?.add("thread");
    this.offers = new Set([...ready.ops, ...ready.topics]);
    this.home = ready.env;
  }
  start() {
    const own = this.home;
    this.watch(null, "envs", null, (envs) => {
      const best = Math.max(...envs.map(fit)),
        good = envs.filter((e) => fit(e) === best),
        // Going to another one that is no better would only read everything again.
        next = good.find((e) => e.id === this.home) ?? good.find((e) => e.id === own) ?? good[0];
      this.envs = envs;
      this.home = next?.id ?? null;
      for (const server of this.servers) server.told();
    });
  }
  hear(message: ToStudio) {
    if (message.t === "answer") {
      const w = this.waiting.get(message.id);
      if (!w) return;
      this.waiting.delete(message.id);
      clearTimeout(w.timer);
      if (message.ok) w.resolve(message.data);
      else w.reject(new Refusal(message.code, message.message, message.data));
    } else if (message.t === "event") this.watching.get(message.id)?.on(message.data);
    else if (message.t === "lost") {
      const w = this.watching.get(message.id);
      this.watching.delete(message.id);
      w?.lost?.(new Refusal(message.code, message.message));
    } else if (message.t === "place") this.onPlace?.(message.place);
    else if (message.t === "toolbar") {
      if (this.active && this.toolbar && message.revision === this.controls?.revision)
        this.onToolbar?.(message);
    } else if (message.t === "browser") {
      if (this.browser) this.onBrowser?.(message);
    } else if (message.t === "back") this.onBack?.();
    else if (message.t === "active") {
      this.active = message.active;
      this.onActive?.(message.active);
    } else if (message.t === "ready" && !message.again) {
      // The app started over and forgot what this page follows, and what it asked.
      this.offers = new Set([...message.ops, ...message.topics]);
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer);
        w.reject(new Refusal("unknown", "The app started over"));
      }
      this.waiting.clear();
      for (const w of this.watching.values()) w.start();
      this.toolbar = !!message.toolbar;
      this.browser = !!message.browser;
      globalThis.document?.documentElement?.toggleAttribute?.("data-toolbar", this.toolbar);
      if (this.toolbar) globalThis.document?.documentElement?.classList?.add("thread");
      if (this.controls) this.publish(this.controls);
      if (this.browserState) this.publishBrowser(this.browserState);
      this.covered(this.isCovered);
    }
  }
  has(name: StudioOp | StudioTopic) {
    return this.offers.has(name);
  }
  covered(covered: boolean) {
    this.isCovered = covered;
    this.send({ t: "covered", covered });
  }
  ask<K extends StudioOp>(
    env: string | null,
    name: K,
    input: StudioOps[K]["input"],
    seconds: number,
    signal?: AbortSignal,
  ) {
    const id = ++this.last;
    return new Promise<StudioOps[K]["output"]>((resolve, reject) => {
      const quit = () => {
          if (!this.waiting.delete(id)) return;
          clearTimeout(timer);
          this.send({ t: "stop", id });
          reject(new Refusal("unknown", "No answer came"));
        },
        timer = setTimeout(quit, seconds * 1000);
      signal?.addEventListener("abort", quit, { once: true });
      this.waiting.set(id, { resolve: resolve as (data: unknown) => void, reject, timer });
      this.send({ t: "ask", id, name, ...(env ? { env } : {}), input });
    });
  }
  watch<K extends StudioTopic>(
    env: string | null,
    name: K,
    input: StudioTopics[K]["input"],
    on: (data: Data<K>) => void,
    lost?: (no: Refusal) => void,
  ) {
    const id = ++this.last,
      start = () => this.send({ t: "watch", id, name, ...(env ? { env } : {}), input });
    this.watching.set(id, { start, on: on as (data: unknown) => void, lost });
    start();
    return () => {
      if (this.watching.delete(id)) this.send({ t: "stop", id });
    };
  }
}

/**
 * The app that shows this page, as one canvas works with it. Settings belong to the person and are
 * the same on every computer, so nobody chooses one: the page works with a computer that is there.
 * A canvas about something that only one of them has, such as a task that runs there, stays on it.
 */
export class Server {
  private readonly link: Link;
  private only: string | undefined;
  private was: string | null;
  private readonly followers = new Set<(moved: boolean) => void>();

  private constructor(link: Link) {
    this.link = link;
    this.was = link.home;
    link.servers.add(this);
  }
  /** Says hello to whatever shows this page. Nobody answers where it stands on its own. */
  static async meet(line = around()): Promise<{ server?: Server; place?: StudioPlace }> {
    if (!line) return {};
    let link: Link | undefined, met: ((ready?: Ready) => void) | undefined;
    line.hear((message) => {
      if (link) link.hear(message);
      else if (message.t === "ready") met?.(message);
    });
    const ready = await new Promise<Ready | undefined>((resolve) => {
      const page = Math.random().toString(36).slice(2),
        hello = () => line.send({ t: "hello", v: 1, page }),
        // The app may still be loading, and then it did not hear the first one.
        again = setInterval(hello, 500),
        end = setTimeout(() => met?.(), 6000);
      met = (answer) => {
        clearInterval(again);
        clearTimeout(end);
        resolve(answer);
      };
      hello();
    });
    if (!ready) return {};
    link = new Link((message) => line.send(message), ready);
    const server = new Server(link);
    link.start();
    return { server, ...(ready.place ? { place: ready.place } : {}) };
  }
  /** The same app, for a canvas that may be about another computer than this one. */
  apart = () => new Server(this.link);

  get sound() {
    return this.link.sound;
  }
  get envs() {
    return this.link.envs;
  }
  /** Where the app wants the page to go, also while it is already open. */
  set onPlace(f: (place: StudioPlace) => void) {
    this.link.onPlace = f;
  }
  get active() {
    return this.link.active;
  }
  set onActive(f: (active: boolean) => void) {
    this.link.onActive = f;
    if (!this.link.active) f(false);
  }
  publish = (controls: Extract<FromStudio, { t: "toolbar" }>) => this.link.publish(controls);
  publishBrowser = (state: Extract<FromStudio, { t: "browser" }>) =>
    this.link.publishBrowser(state);
  get hasBrowser() {
    return this.link.hasBrowser;
  }
  set onToolbar(f: Link["onToolbar"]) {
    this.link.onToolbar = f;
  }
  set onBrowser(f: Link["onBrowser"]) {
    this.link.onBrowser = f;
  }
  get onBack() {
    return this.link.onBack;
  }
  set onBack(f: (() => void) | undefined) {
    this.link.onBack = f;
  }
  /** Whether this app knows an op or a topic. */
  has = (name: StudioOp | StudioTopic) => this.link.has(name);
  /** Whether back has something to close in the page. */
  covered = (covered: boolean) => this.link.covered(covered);

  /** The computer for whatever is the same on all of them. */
  get home() {
    return this.link.home;
  }
  /** The computer that everything goes to, unless it says another one. */
  get env() {
    return this.only ?? this.link.home;
  }
  get here() {
    return this.envs.find((e) => e.id === this.env);
  }
  /** What a computer is called, where there is more than one to tell apart. */
  nameOf = (env: string | null | undefined) =>
    this.envs.length > 1 ? this.envs.find((e) => e.id === env)?.label : undefined;
  /** Stays on this computer from now on, or on any. Answers whether that is another one now. */
  stay(env: string | undefined) {
    this.only = env;
    return this.moved();
  }
  private moved() {
    const { was } = this;
    this.was = this.env;
    return this.was !== was;
  }
  /** Hears when the computers change. `moved` says that this canvas now works on another one. */
  onEnv(f: (moved: boolean) => void) {
    this.followers.add(f);
    return () => void this.followers.delete(f);
  }
  told() {
    const moved = this.moved();
    for (const f of this.followers) f(moved);
  }

  /** Asks for one thing. `seconds` is how long an answer can take before it counts as lost. */
  ask = <K extends StudioOp>(
    name: K,
    input: StudioOps[K]["input"],
    {
      seconds = 60,
      env = this.env,
      signal,
    }: { seconds?: number; env?: string | null; signal?: AbortSignal } = {},
  ) => this.link.ask(env, name, input, seconds, signal);
  /** Follows one thing on one computer until the answer to this call is called. */
  watch = <K extends StudioTopic>(
    name: K,
    input: StudioTopics[K]["input"],
    on: (data: Data<K>) => void,
    lost?: (no: Refusal) => void,
    env = this.env,
  ) => this.link.watch(env, name, input, on, lost);

  /**
   * Follows one thing on every computer that is there. `on` hears what all of them say now, and
   * `lost` why nothing came from any of them.
   */
  watchEach<K extends StudioTopic>(
    name: K,
    input: StudioTopics[K]["input"],
    on: (all: Each<Data<K>>) => void,
    lost?: (no: Refusal) => void,
  ) {
    const got = new Map<string, Data<K>>(),
      stops = new Map<string, () => void>(),
      refused = new Set<string>(),
      tell = () =>
        on(this.envs.flatMap(({ id }) => (got.has(id) ? [{ env: id, data: got.get(id)! }] : []))),
      sync = () => {
        for (const { id, state } of this.envs) {
          // It may come back with another version, or with more rights.
          if (state !== "on") refused.delete(id);
          else if (!stops.has(id) && !refused.has(id))
            stops.set(
              id,
              this.watch(
                name,
                input,
                (data) => {
                  got.set(id, data);
                  tell();
                },
                (no) => {
                  stops.delete(id);
                  refused.add(id);
                  if (!stops.size) lost?.(no);
                },
                id,
              ),
            );
        }
      },
      off = this.onEnv(sync);
    sync();
    return () => {
      off();
      for (const stop of stops.values()) stop();
    };
  }
  /** Asks every computer that is there. One that has no answer is left out, unless none has. */
  async askEach<K extends StudioOp>(
    name: K,
    input: StudioOps[K]["input"],
  ): Promise<Each<StudioOps[K]["output"]>> {
    const there = this.envs.filter((e) => e.state === "on"),
      answers = await Promise.allSettled(
        there.map(async ({ id }) => ({ env: id, data: await this.ask(name, input, { env: id }) })),
      ),
      got = answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : [])),
      failed = answers.find((a) => a.status === "rejected");
    if (!got.length) throw failed?.reason ?? new Refusal("not_connected", "");
    return got;
  }
}
