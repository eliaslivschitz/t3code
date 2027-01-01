import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { LoopNote, ThreadContextMode } from "@t3tools/contracts/orchestrationV2";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { applyChanges } from "./changes.ts";
import { Changes, command, configOf, first, follow, Paths } from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import {
  StudioError,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type StudioThreadCommands,
  type TopicHandlers,
} from "./host.ts";
import type { Json } from "./protocol.ts";
import type { StudioThreadOps, StudioThreadTopics } from "./threadProtocol.ts";

type Config = ReturnType<typeof configOf>;
interface Setting {
  readonly read: (thread: EnvironmentThreadShell, config: Config) => Json;
  /** Checks a value, and answers how to save it. Throws when it is no value of this setting. */
  readonly save: (
    call: StudioCall,
    commands: StudioThreadCommands,
    thread: EnvironmentThreadShell,
    value: Json,
  ) => () => Promise<unknown>;
}

const isModel = Schema.is(ModelSelection);
const isRights = Schema.is(RuntimeMode);
const isContextMode = Schema.is(ThreadContextMode);
const isNote = Schema.is(LoopNote);
const wrong = () => new StudioError("failed", "A chat cannot work that way");
function enabled(value: Json) {
  if (typeof value !== "boolean") throw wrong();
  return value;
}

const SETTINGS: Readonly<Record<string, Setting>> = {
  model: {
    read: ({ modelSelection }) => modelSelection as unknown as Json,
    save: (call, { setModelSelection }, thread, modelSelection) => {
      if (!isModel(modelSelection)) throw wrong();
      // Another provider replaces the running session, which only a sent message may do.
      if (modelSelection.instanceId !== thread.modelSelection.instanceId)
        throw new StudioError("unsupported", "Another provider is chosen in the chat");
      return () => command(call, setModelSelection, { threadId: thread.id, modelSelection });
    },
  },
  rights: {
    read: ({ runtimeMode }) => runtimeMode,
    save: (call, { setRuntimeMode }, { id: threadId }, runtimeMode) => {
      if (!isRights(runtimeMode)) throw wrong();
      return () => command(call, setRuntimeMode, { threadId, runtimeMode });
    },
  },
  page: {
    read: ({ opensOnPage }, config) =>
      config?.environment.capabilities.threadOpensOnPage ? opensOnPage === true : null,
    save: (call, { setOpensOnPage }, { id: threadId }, value) => {
      const input = { threadId, enabled: enabled(value) };
      return () => command(call, setOpensOnPage, input);
    },
  },
  context: {
    read: ({ contextMode }, config) =>
      config?.environment.capabilities.threadContextMode ? (contextMode ?? "standard") : null,
    save: (call, { setContextMode }, { id: threadId }, contextMode) => {
      if (!isContextMode(contextMode)) throw wrong();
      return () => command(call, setContextMode, { threadId, contextMode });
    },
  },
  note: {
    read: ({ loopNote }, config) =>
      config?.environment.capabilities.threadContextMode ? (loopNote ?? "") : null,
    save: (call, { setContextMode }, { id: threadId }, loopNote) => {
      if (!isNote(loopNote)) throw wrong();
      return () => command(call, setContextMode, { threadId, loopNote });
    },
  },
  map: {
    read: ({ gortexEnabled }, config) =>
      config?.environment.capabilities.threadGortex &&
      config.environment.capabilities.gortexAvailable
        ? gortexEnabled === true
        : null,
    save: (call, { setGortex }, { id: threadId }, value) => {
      const input = { threadId, enabled: enabled(value) };
      return () => command(call, setGortex, input);
    },
  },
  settles: {
    read: ({ autoSettleDisabledAt }, config) =>
      config?.environment.capabilities.threadAutoSettleOptOut
        ? (autoSettleDisabledAt ?? null) === null
        : null,
    save: (call, { setAutoSettle }, { id: threadId }, value) => {
      const input = { threadId, enabled: enabled(value) };
      return () => command(call, setAutoSettle, input);
    },
  },
};

/** The chat that all of these paths are about, and the setting behind each one. */
function placesOf(paths: readonly string[]) {
  const places = paths.map((path) => {
      const colon = path.indexOf(":"),
        key = path.slice(0, colon);
      if (colon < 1 || !Object.hasOwn(SETTINGS, key))
        throw new StudioError("unsupported", `The studio does not open ${path}`);
      return { path, setting: SETTINGS[key]!, id: path.slice(colon + 1) };
    }),
    id = places[0]?.id;
  if (!id || places.some((place) => place.id !== id))
    throw new StudioError("unsupported", "The studio opens one chat at a time");
  return { id: ThreadId.make(id), places };
}
type Places = ReturnType<typeof placesOf>["places"];
const valuesOf = (places: Places, thread: EnvironmentThreadShell, config: Config): StudioValues =>
  Object.fromEntries(places.map(({ path, setting }) => [path, setting.read(thread, config)]));

const offered = ({ threads }: StudioHost) =>
  threads.commands !== undefined && threads.threadShellAtom !== undefined;
const shellOf = ({ host, environmentId }: StudioCall, threadId: ThreadId) =>
  host.threads.threadShellAtom!({ environmentId, threadId });

async function saveThread(call: StudioCall, changes: readonly StudioChange[]) {
  const { id, places } = placesOf(changes.map(({ path }) => path)),
    thread = await first(call, shellOf(call, id), (shell) => shell),
    current = valuesOf(places, thread, configOf(call)),
    merged = applyChanges(current, changes);
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const { values } = merged;
  // Every value is checked before the first one is sent.
  const saves = places.map(({ path, setting }) => {
    if (current[path] === null)
      throw new StudioError("outdated", `That computer does not have ${path}`);
    return setting.save(call, call.host.threads.commands!, thread, values[path] ?? null);
  });
  for (const save of saves) await save();
  return values;
}

export const threadOps: OpHandlers<StudioThreadOps> = {
  "thread.save": {
    offered,
    input: Changes,
    run: (call, { changes }) => saveThread(call, changes),
  },
};
export const threadTopics: TopicHandlers<StudioThreadTopics> = {
  thread: {
    offered,
    input: Paths,
    watch: (call, { paths }, emit) => {
      const { id, places } = placesOf(paths),
        shell = shellOf(call, id);
      return follow(
        call.host,
        Atom.make((get) => {
          const thread = get(shell),
            config = get(call.host.presentations.presentationsAtom).get(
              call.environmentId,
            )?.serverConfig;
          return thread && config ? valuesOf(places, thread, config) : null;
        }),
        emit,
        (values) => values,
      );
    },
  },
};
