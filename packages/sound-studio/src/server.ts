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
  not_connected: "המחשב לא מחובר",
  forbidden: "לחיבור הזה אין הרשאה לזה",
  conflict: "זה השתנה בינתיים במקום אחר",
  unknown: "לא ברור אם זה הצליח",
  unsupported: "האפליקציה הזאת לא מכירה את זה. אולי צריך לעדכן אותה",
  outdated: "התוכנה במחשב הזה ישנה מדי בשביל זה. צריך לעדכן אותה",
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

/** Sends to whatever shows this page: a WebView of the app, or the web app around the frame. */
function line(): ((message: FromStudio) => void) | undefined {
  const { ReactNativeWebView: app } = globalThis as {
    ReactNativeWebView?: { postMessage(text: string): void };
  };
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's bridge takes only text.
  if (app) return (message) => app.postMessage(JSON.stringify(message));
  if (window.parent === window) return undefined;
  return (message) => window.parent.postMessage(message, "*");
}

/** The app that shows this page: what it can do, and the computers behind it. */
export class Server {
  readonly sound: Ready["sound"];
  /** The computer that the page works on now. */
  env: string | null;
  envs: readonly StudioEnvironment[] = [];
  /** Where the app wants the page to go, also while it is already open. */
  onPlace: ((place: StudioPlace) => void) | undefined;
  onBack: (() => void) | undefined;
  onChosen: ((env: string) => void) | undefined;
  /** The computer that was chosen. The list can lack it for a moment, while the app connects. */
  private chosen: string | null;
  private readonly send: (message: FromStudio) => void;
  private offers: ReadonlySet<string>;
  private readonly waiting = new Map<number, Waiting>();
  private readonly watching = new Map<number, Watching>();
  private readonly followers = new Set<(moved: boolean) => void>();
  private isCovered = false;
  private last = 0;

  private constructor(send: (message: FromStudio) => void, ready: Ready, env: string | undefined) {
    this.send = send;
    this.sound = ready.sound;
    this.offers = new Set([...ready.ops, ...ready.topics]);
    this.env = this.chosen = ready.place?.env ?? env ?? ready.env;
    this.watch("envs", null, (envs) => {
      const was = this.env,
        there = (id: string | null) => envs.find((e) => e.id === id);
      this.envs = envs;
      this.env =
        (there(this.chosen) ?? there(was) ?? there(ready.env) ?? envs.find((e) => e.state === "on"))
          ?.id ?? null;
      for (const f of this.followers) f(this.env !== was);
    });
  }
  /** Says hello to whatever shows this page. Nobody answers where it stands on its own. */
  static async meet(env: string | undefined): Promise<{ server?: Server; place?: StudioPlace }> {
    const send = line();
    if (!send) return {};
    let server: Server | undefined, met: ((ready?: Ready) => void) | undefined;
    window.addEventListener("message", (e: MessageEvent<ToStudio>) => {
      if (e.source !== window.parent || typeof e.data !== "object" || e.data === null) return;
      if (server) server.hear(e.data);
      else if (e.data.t === "ready") met?.(e.data);
    });
    const ready = await new Promise<Ready | undefined>((resolve) => {
      const page = Math.random().toString(36).slice(2),
        hello = () => send({ t: "hello", v: 1, page }),
        // The app may still be loading, and then it did not hear the first one.
        again = setInterval(hello, 500);
      met = (answer) => {
        clearInterval(again);
        resolve(answer);
      };
      setTimeout(met, 6000);
      hello();
    });
    if (!ready) return {};
    server = new Server(send, ready, env);
    return { server, ...(ready.place ? { place: ready.place } : {}) };
  }

  private hear(message: ToStudio) {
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
    } else if (message.t === "place") {
      if (message.place.env) this.choose(message.place.env);
      this.onPlace?.(message.place);
    } else if (message.t === "back") this.onBack?.();
    else if (message.t === "ready" && !message.again) {
      // The app started over and forgot what this page follows, and what it asked.
      this.offers = new Set([...message.ops, ...message.topics]);
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer);
        w.reject(new Refusal("unknown", "The app started over"));
      }
      this.waiting.clear();
      for (const w of this.watching.values()) w.start();
      this.covered(this.isCovered);
    }
  }

  /** Whether this app knows an op or a topic. */
  has = (name: StudioOp | StudioTopic) => this.offers.has(name);
  get here() {
    return this.envs.find((e) => e.id === this.env);
  }
  /** Works on another computer from now on. */
  choose(env: string) {
    this.chosen = env;
    this.onChosen?.(env);
    if (env === this.env) return;
    this.env = env;
    for (const f of this.followers) f(true);
  }
  /** Hears when the computers change. `moved` says that the page now works on another one. */
  onEnv(f: (moved: boolean) => void) {
    this.followers.add(f);
  }
  /** Whether back has something to close in the page. */
  covered = (covered: boolean) => {
    this.isCovered = covered;
    this.send({ t: "covered", covered });
  };

  /** Asks for one thing. `seconds` is how long an answer can take before it counts as lost. */
  ask<K extends StudioOp>(name: K, input: StudioOps[K]["input"], seconds = 60, env = this.env) {
    const id = ++this.last;
    return new Promise<StudioOps[K]["output"]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        this.send({ t: "stop", id });
        reject(new Refusal("unknown", "No answer came"));
      }, seconds * 1000);
      this.waiting.set(id, { resolve: resolve as (data: unknown) => void, reject, timer });
      this.send({ t: "ask", id, name, ...(env ? { env } : {}), input });
    });
  }
  /** Follows one thing on the chosen computer until the answer to this call is called. */
  watch<K extends StudioTopic>(
    name: K,
    input: StudioTopics[K]["input"],
    on: (data: Data<K>) => void,
    lost?: (no: Refusal) => void,
  ) {
    const id = ++this.last,
      { env } = this,
      start = () => this.send({ t: "watch", id, name, ...(env ? { env } : {}), input });
    this.watching.set(id, { start, on: on as (data: unknown) => void, lost });
    start();
    return () => {
      if (this.watching.delete(id)) this.send({ t: "stop", id });
    };
  }
}
