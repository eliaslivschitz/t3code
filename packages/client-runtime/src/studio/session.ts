/**
 * The app's side of the studio page: takes its messages one by one, does what they ask through the
 * app's own connections, and answers. It knows nothing about how messages travel, so an iframe and
 * a WebView use it as it is.
 */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import { isAuthorizationFailure, isUnknownMethodFailure } from "../rpc/client.ts";
import { actionOps, actionTopics } from "./actionsHandlers.ts";
import { aloudOps, aloudTopics } from "./aloudHandlers.ts";
import { beadsOps, beadsTopics } from "./beadsHandlers.ts";
import { cameraOps, cameraTopics } from "./cameraHandlers.ts";
import { canvasOps, canvasTopics } from "./canvasesHandlers.ts";
import { toolOps, toolTopics } from "./contextHandlers.ts";
import { coreOps, coreTopics } from "./coreHandlers.ts";
import { developmentOps } from "./developmentHandlers.ts";
import { ensureConnected } from "./environments.ts";
import { dictationOps, dictationTopics } from "./dictationHandlers.ts";
import { hookOps, hookTopics } from "./hooksHandlers.ts";
import {
  NOWHERE,
  StudioError,
  type OpHandler,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type TopicHandler,
  type TopicHandlers,
} from "./host.ts";
import { magicOps, magicTopics } from "./magicHandlers.ts";
import { memoryOps, memoryTopics } from "./memoryHandlers.ts";
import type {
  StudioBrowserCommand,
  StudioBrowserState,
  StudioOps,
  StudioPlace,
  StudioToolbar,
  StudioToolbarAction,
  StudioTopics,
  ToStudio,
} from "./protocol.ts";
import { taskOps, taskTopics } from "./tasksHandlers.ts";
import { threadOps, threadTopics } from "./threadHandlers.ts";

const VERSION = 1;

const allOps: OpHandlers<StudioOps> = {
  ...coreOps,
  ...magicOps,
  ...hookOps,
  ...cameraOps,
  ...canvasOps,
  ...developmentOps,
  ...taskOps,
  ...memoryOps,
  ...dictationOps,
  ...toolOps,
  ...actionOps,
  ...beadsOps,
  ...aloudOps,
  ...threadOps,
};
const allTopics: TopicHandlers<StudioTopics> = {
  ...coreTopics,
  ...magicTopics,
  ...hookTopics,
  ...cameraTopics,
  ...canvasTopics,
  ...taskTopics,
  ...memoryTopics,
  ...dictationTopics,
  ...toolTopics,
  ...actionTopics,
  ...beadsTopics,
  ...aloudTopics,
  ...threadTopics,
};
/** A request is typed by its name, which TypeScript cannot follow through a lookup by string. */
const byName = <Handler extends { readonly input: Schema.Codec<unknown, unknown> }>(all: object) =>
  new Map(
    (Object.entries(all) as [string, Handler][]).map(([name, handler]) => [
      name,
      { ...handler, decode: Schema.decodeUnknownSync(handler.input) },
    ]),
  );
const ops = byName<OpHandler<unknown, unknown>>(allOps),
  topics = byName<TopicHandler<unknown, unknown>>(allTopics);

const StudioFocusSchema = Schema.Struct({
  feature: Schema.String,
  featureTitle: Schema.String,
  canvasId: Schema.optionalKey(Schema.String),
  canvasTitle: Schema.String,
  nodeId: Schema.optionalKey(Schema.String),
  nodeTitle: Schema.optionalKey(Schema.String),
  graphSummary: Schema.optionalKey(Schema.String),
});

const StudioToolActionSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  note: Schema.optionalKey(Schema.String),
  icon: Schema.optionalKey(Schema.String),
});

const StudioBrowserFilterSchema = Schema.Literals(["all", "templates", "saved", "drafts", "scope"]);

const StudioBrowserChoiceSchema = Schema.Struct({
  pipeline: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      available: Schema.Boolean,
      current: Schema.Boolean,
      issue: Schema.optionalKey(Schema.String),
    }),
  ),
  key: Schema.String,
  kind: Schema.Literals(["document", "draft", "preset", "saved", "new"]),
  operation: Schema.Literals(["open", "replace", "create", "append", "restore"]),
  title: Schema.String,
  note: Schema.String,
  active: Schema.optionalKey(Schema.Boolean),
  disabledReason: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Schema.String),
  names: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
  effect: Schema.optionalKey(Schema.String),
  hasHere: Schema.optionalKey(Schema.Boolean),
  removeLabel: Schema.optionalKey(Schema.String),
});

const StudioBrowserFeatureSchema = Schema.Struct({
  id: Schema.String,
  group: Schema.String,
  icon: Schema.String,
  title: Schema.String,
  note: Schema.String,
  active: Schema.Boolean,
  elsewhere: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
});

const StudioBrowserOtherSchema = Schema.Struct({
  key: Schema.String,
  featureId: Schema.String,
  group: Schema.String,
  icon: Schema.String,
  title: Schema.String,
  note: Schema.String,
});

const StudioBrowserMessageSchema = Schema.Struct({
  t: Schema.Literal("browser"),
  open: Schema.Boolean,
  revision: Schema.Int,
  featureId: Schema.String,
  featureTitle: Schema.String,
  featureIcon: Schema.String,
  filter: StudioBrowserFilterSchema,
  filters: Schema.Array(
    Schema.Struct({
      id: StudioBrowserFilterSchema,
      label: Schema.String,
    }),
  ),
  scope: Schema.Boolean,
  documentsTitle: Schema.optionalKey(Schema.String),
  loading: Schema.Boolean,
  waits: Schema.optionalKey(Schema.String),
  held: Schema.optionalKey(Schema.String),
  unsaved: Schema.optionalKey(Schema.Boolean),
  canSave: Schema.Boolean,
  features: Schema.Array(StudioBrowserFeatureSchema),
  choices: Schema.Array(StudioBrowserChoiceSchema),
  others: Schema.Array(StudioBrowserOtherSchema),
  confirm: Schema.optionalKey(
    Schema.Struct({
      key: Schema.String,
      here: Schema.optionalKey(Schema.Boolean),
      reason: Schema.String,
    }),
  ),
  saving: Schema.optionalKey(Schema.Boolean),
  saveError: Schema.optionalKey(Schema.String),
  notice: Schema.optionalKey(
    Schema.Struct({
      text: Schema.String,
      tone: Schema.optionalKey(Schema.Literals(["info", "warn", "bad"])),
    }),
  ),
});

const Message = Schema.Union([
  Schema.Struct({ t: Schema.Literal("hello"), v: Schema.Int, page: Schema.String }),
  Schema.Struct({
    t: Schema.Literals(["ask", "watch"]),
    id: Schema.Int,
    name: Schema.String,
    env: Schema.optionalKey(EnvironmentId),
    input: Schema.optionalKey(Schema.Unknown),
  }),
  Schema.Struct({ t: Schema.Literal("stop"), id: Schema.Int }),
  StudioBrowserMessageSchema,
  Schema.Struct({
    t: Schema.Literal("toolbar"),
    revision: Schema.Int,
    picker: Schema.String,
    pipelines: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          key: Schema.String,
          group: Schema.String,
          title: Schema.String,
          note: Schema.String,
          active: Schema.Boolean,
        }),
      ),
    ),
    title: Schema.String,
    label: Schema.String,
    icon: Schema.String,
    disabled: Schema.Boolean,
    stopping: Schema.Boolean,
    canUndo: Schema.optionalKey(Schema.Boolean),
    canRedo: Schema.optionalKey(Schema.Boolean),
    canAdd: Schema.optionalKey(Schema.Boolean),
    editable: Schema.optionalKey(Schema.Boolean),
    focus: Schema.optionalKey(StudioFocusSchema),
    tools: Schema.optionalKey(Schema.Array(StudioToolActionSchema)),
  }),
  Schema.Struct({ t: Schema.Literal("covered"), covered: Schema.Boolean }),
]);
const isMessage = Schema.is(Message);
type Request = Extract<typeof Message.Type, { readonly t: "ask" | "watch" }>;

function failure(error: unknown): StudioError {
  if (error instanceof StudioError) return error;
  if (Cause.isCause(error)) {
    if (isAuthorizationFailure(error)) return new StudioError("forbidden", messageOf(error));
    if (isUnknownMethodFailure(error)) return new StudioError("outdated", messageOf(error));
    return new StudioError("failed", messageOf(error));
  }
  return new StudioError("failed", error instanceof Error ? error.message : String(error));
}
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
function messageOf(cause: Cause.Cause<unknown>) {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}

export interface ThreadStudioControls extends StudioToolbar {
  readonly browser?: StudioBrowserState | null | undefined;
  readonly sendBrowser?: ((command: StudioBrowserCommand) => void) | undefined;
  readonly choose: () => void;
  readonly go: () => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly fit: () => void;
  readonly tidy: () => void;
  readonly add: () => void;
  readonly boards: () => void;
  readonly results: () => void;
  readonly openTool: (tool: string) => void;
  readonly focusNode: () => void;
  readonly unfocusNode: () => void;
}
export type PublishStudioControls = (controls: ThreadStudioControls | null) => void;

export interface StudioSession {
  /** Takes one message as it came, as an object or as JSON. Anything else is ignored. */
  readonly receive: (message: unknown) => void;
  /** False while nobody sees the page: it stops following things until it is seen again. */
  readonly setActive: (active: boolean) => void;
  /** The back button. True when the page had something to close, and false when back is not for it. */
  readonly back: () => boolean;
  /** Goes to one place in a page that is already open. */
  readonly show: (place: StudioPlace) => void;
  readonly close: () => void;
}

export function openStudioSession(
  host: StudioHost,
  send: (message: ToStudio) => void,
  place?: StudioPlace,
  publish?: PublishStudioControls,
): StudioSession {
  const asks = new Map<number, AbortController>();
  const trial: NonNullable<StudioCall["trial"]> = {};
  const watches = new Map<number, { readonly start: () => void; readonly stop: () => void }>();
  let active = true,
    closed = false,
    covered = false,
    met = false,
    page: string | undefined,
    first = place,
    lastToolbar: StudioToolbar | undefined,
    lastBrowser: StudioBrowserState | null = null;

  const emitControls = () => {
    if (!lastToolbar || !publish) return;
    const owner = page;
    const revision = lastToolbar.revision;
    const invoke = (action: StudioToolbarAction, tool?: string) => {
      if (!closed && active && page === owner)
        send({
          t: "toolbar",
          action,
          revision,
          ...(tool !== undefined ? { tool } : {}),
        });
    };
    const sendBrowser = (command: StudioBrowserCommand) => {
      if (!closed && active && page === owner) send({ t: "browser", command });
    };
    publish({
      ...lastToolbar,
      browser: lastBrowser,
      sendBrowser,
      choose: () => invoke("choose"),
      go: () => invoke("go"),
      undo: () => invoke("undo"),
      redo: () => invoke("redo"),
      fit: () => invoke("fit"),
      tidy: () => invoke("tidy"),
      add: () => invoke("add"),
      boards: () => invoke("boards"),
      results: () => invoke("results"),
      openTool: (tool) => invoke("tool", tool),
      focusNode: () => invoke("focus"),
      unfocusNode: () => invoke("unfocus"),
    });
  };

  const input = (handler: { readonly decode: (raw: unknown) => unknown }, raw: unknown) => {
    try {
      return handler.decode(raw ?? null);
    } catch {
      throw new StudioError("unsupported", "The app does not know this request");
    }
  };
  // The page always says which computer it means: a guess here could save on another one.
  const call = (
    { local }: { readonly local?: true },
    { env }: Request,
    signal: AbortSignal,
  ): StudioCall => {
    const environmentId = env ?? (local ? (host.preferredEnvironment() ?? NOWHERE) : undefined);
    if (environmentId === undefined)
      throw new StudioError("not_connected", "No computer is chosen");
    return { host, environmentId, signal, trial };
  };

  async function ask(request: Request) {
    const { id } = request;
    asks.get(id)?.abort();
    const controller = new AbortController();
    asks.set(id, controller);
    let answer: ToStudio;
    try {
      const handler = ops.get(request.name);
      if (!handler || handler.offered?.(host) === false)
        throw new StudioError("unsupported", `The app has no ${request.name}`);
      const value = input(handler, request.input),
        target = call(handler, request, controller.signal);
      if (!handler.local) await ensureConnected(host, target.environmentId, controller.signal);
      const data = await handler.run(target, value);
      answer = { t: "answer", id, ok: true, data: data ?? null };
    } catch (error) {
      const { code, message, data } = failure(error);
      answer = {
        t: "answer",
        id,
        ok: false,
        code,
        message,
        ...(data === undefined ? {} : { data }),
      };
    }
    if (closed || asks.get(id) !== controller) return;
    asks.delete(id);
    send(answer);
  }

  function watch(request: Request) {
    const { id } = request;
    drop(id);
    let running: AbortController | undefined,
      end: (() => void) | undefined,
      last: string | undefined;
    const start = () => {
      if (running) return;
      running = new AbortController();
      // What still arrives after a stop is late, also when it is started again by then.
      const { signal } = running;
      const lose = (error: unknown) => {
        if (signal.aborted) return;
        drop(id);
        const { code, message } = failure(error);
        send({ t: "lost", id, code, message });
      };
      const emit = Object.assign(
        (data: unknown) => {
          if (signal.aborted) return;
          // The atoms behind this also move for reasons that change nothing here.
          const text = JSON.stringify(data ?? null);
          if (text === last) return;
          last = text;
          send({ t: "event", id, data: data ?? null });
        },
        { lose },
      );
      try {
        const handler = topics.get(request.name);
        if (!handler || handler.offered?.(host) === false)
          throw new StudioError("unsupported", `The app has no ${request.name}`);
        const stop = handler.watch(
          call(handler, request, signal),
          input(handler, request.input),
          emit,
        );
        // It may have been lost before there was a way to stop it.
        if (signal.aborted) stop();
        else end = stop;
      } catch (error) {
        lose(error);
      }
    };
    const stop = () => {
      running?.abort();
      end?.();
      running = end = undefined;
    };
    watches.set(id, { start, stop });
    if (active) start();
  }
  function drop(id: number) {
    const held = watches.get(id);
    watches.delete(id);
    held?.stop();
  }
  function forget() {
    for (const controller of asks.values()) controller.abort();
    asks.clear();
    for (const id of watches.keys()) drop(id);
  }
  const offered = (handlers: typeof ops | typeof topics) =>
    [...handlers].flatMap(([name, handler]) => (handler.offered?.(host) === false ? [] : [name]));

  return {
    receive(raw) {
      const message = typeof raw === "string" ? parsed(raw) : raw;
      if (closed || !isMessage(message)) return;
      if (message.t === "stop") {
        asks.get(message.id)?.abort();
        asks.delete(message.id);
        drop(message.id);
      } else if (message.t === "hello") {
        const again = message.page === page;
        if (!again) {
          // The page loaded again: whatever the last one waited for is gone.
          forget();
          covered = false;
          lastToolbar = undefined;
          lastBrowser = null;
          publish?.(null);
          met = true;
          ({ page } = message);
        }
        send({
          t: "ready",
          v: VERSION,
          ops: offered(ops),
          topics: offered(topics),
          env: host.preferredEnvironment(),
          sound: host.sound,
          ...(publish ? { toolbar: true, browser: true } : {}),
          ...(first ? { place: first } : {}),
          ...(again ? { again } : {}),
        });
        first = undefined;
        if (!active) send({ t: "active", active: false });
      } else if (message.t === "toolbar") {
        if (met) {
          lastToolbar = message;
          emitControls();
        }
      } else if (message.t === "browser") {
        if (met) {
          lastBrowser = message.open ? message : null;
          emitControls();
        }
      } else if (message.t === "covered") covered = message.covered;
      else if (message.t === "ask") void ask(message);
      else watch(message);
    },
    setActive(next) {
      if (closed || active === next) return;
      active = next;
      for (const held of watches.values()) {
        if (next) held.start();
        else held.stop();
      }
      send({ t: "active", active: next });
    },
    back() {
      if (closed || !covered) return false;
      send({ t: "back" });
      return true;
    },
    show(next) {
      if (closed) return;
      // A page that is still loading hears it in the answer to its hello.
      if (met) send({ t: "place", place: next });
      else first = next;
    },
    close() {
      if (closed) return;
      forget();
      closed = true;
      publish?.(null);
    },
  };
}
