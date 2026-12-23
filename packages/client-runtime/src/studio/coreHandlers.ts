import {
  ClientServerSettingsPatch,
  type EnvironmentId,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  ProjectId,
  requiredScopesForServerSettingsPatch,
  sessionGrantsScope,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { magicComposerProjectKey, namesMagicComposerProject } from "@t3tools/shared/magicComposer";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  EnvironmentRpcUnavailableError,
  isAuthorizationFailure,
  isUnknownMethodFailure,
} from "../rpc/client.ts";
import {
  toggleMagicComposerSystemProject,
  withoutMagicComposerSystemProjects,
} from "../state/magicComposerSync.ts";
import type { EnvironmentProject } from "../state/models.ts";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "../state/runtime.ts";
import { applyChanges, nestPaths, readPath } from "./changes.ts";
import type {
  StudioChange,
  StudioCoreOps,
  StudioCoreTopics,
  StudioModel,
  StudioProvider,
  StudioValues,
} from "./coreProtocol.ts";
import { environmentsAtom } from "./environments.ts";
import {
  NOWHERE,
  StudioError,
  type Emit,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type TopicHandlers,
} from "./host.ts";
import type { Json } from "./protocol.ts";

const isUnavailable = Schema.is(EnvironmentRpcUnavailableError);
const decodePatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);

/**
 * The settings that the studio shows and edits. The page never sees another one: the rest holds
 * keys, addresses and programs that this device runs.
 */
const OPEN_SETTINGS: ReadonlySet<string> = new Set<keyof ServerSettings>([
  "autoResumeLimitedThreads",
  "backgroundCompactionEnabled",
  "cameraTakes",
  "continueThreadsAfterServerUpdate",
  "continuityMemoryExtractionModelSelection",
  "enableContinuityMemory",
  "hexLanguage",
  "hexLive",
  "hexModel",
  "hexOtherModel",
  "hexOtherModelEnabled",
  "idleCompaction",
  "keepAwakeWhileAgentsWork",
  "lifecycleHooks",
  "magicComposer",
  "nudgeStalledThreads",
  "promptSuggestionsEnabled",
  "sidebarAutoSettleAfterDays",
  "sidebarAutoSettleKeepPullRequests",
  "sidebarAutoSettleOnMerge",
  "snoozeLimitedThreads",
  "speechAcceleration",
  "speechCorrectionThreshold",
  "speechEngine",
  "speechModelId",
  "speechModelUnloadTimeout",
  "speechPostProcessingModelSelection",
  "speechProjectCustomWords",
  "stallWatchdog",
  "textGenerationModelSelection",
  "threadTitleInstructions",
  "workflowsEnabled",
]);
function checkPaths(paths: readonly string[]) {
  const closed = paths.find((path) => !OPEN_SETTINGS.has(path.split(".")[0]!));
  if (closed !== undefined)
    throw new StudioError("unsupported", `The studio does not open the setting ${closed}`);
}
export const pick = (root: unknown, paths: readonly string[]): StudioValues =>
  JSON.parse(
    JSON.stringify(Object.fromEntries(paths.map((path) => [path, readPath(root, path)]))),
  ) as StudioValues;

/**
 * Follows an atom for as long as the page does. `null` and `undefined` mean "nothing yet". A query
 * that this computer refuses, or is too old to know, never brings anything, so it ends here.
 */
export function follow<A, Data>(
  { registry }: StudioHost,
  atom: Atom.Atom<A>,
  emit: Emit<Data>,
  select: (value: A) => Data | null | undefined,
) {
  return registry.subscribe(
    atom,
    (value) => {
      const data = select(value);
      if (data !== null && data !== undefined) return emit(data);
      if (!AsyncResult.isAsyncResult(value) || !AsyncResult.isFailure(value)) return;
      if (isAuthorizationFailure(value.cause) || isUnknownMethodFailure(value.cause))
        emit.lose(value.cause);
    },
    { immediate: true },
  );
}
/** The last good answer of a live query. A failed refresh keeps what was there. */
export const valueOf = <A, E>(result: AsyncResult.AsyncResult<A, E>): A | null =>
  AsyncResult.getOrElse(result, () => null);

/** Reads an atom that nobody may have mounted yet, and waits for its first value. */
export function first<A, Data>(
  { host, signal }: StudioCall,
  atom: Atom.Atom<A>,
  select: (value: A) => Data | null | undefined,
): Promise<Data> {
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined,
      done = false;
    const end = (settle: () => void) => {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", give);
        settle();
        queueMicrotask(() => stop?.());
      },
      give = () =>
        end(() => reject(new StudioError("not_connected", "Nothing arrived from there")));
    if (signal.aborted) return give();
    stop = follow<A, Data>(
      host,
      atom,
      Object.assign((data: Data) => end(() => resolve(data)), {
        lose: (error: unknown) => end(() => reject(error)),
      }),
      select,
    );
    if (!done) signal.addEventListener("abort", give);
  });
}

/** Runs a command of the app, and turns its failure into one the page can explain. */
export async function command<Input, A, E>(
  { host, environmentId }: StudioCall,
  run: AtomCommand<{ readonly environmentId: typeof environmentId; readonly input: Input }, A, E>,
  input: Input,
): Promise<A> {
  const result = await runAtomCommand(
    host.registry,
    run,
    { environmentId, input },
    { reportFailure: false, reportDefect: false },
  );
  if (result._tag === "Success") return result.value;
  const message = atomCommandFailureMessage(result);
  if (isAuthorizationFailure(result.cause)) throw new StudioError("forbidden", message);
  if (isUnknownMethodFailure(result.cause)) throw new StudioError("outdated", message);
  if (isAtomCommandOutcomeUnknown(result)) throw new StudioError("unknown", message);
  if (isUnavailable(squashAtomCommandFailure(result)))
    throw new StudioError("not_connected", message);
  throw new StudioError("failed", message);
}

/** What the app knows about that computer now, such as what its version can do. */
export const configOf = ({ host, environmentId }: Pick<StudioCall, "host" | "environmentId">) =>
  host.registry.get(host.presentations.presentationsAtom).get(environmentId)?.serverConfig;

export const settingsOf = (call: StudioCall) =>
  first(call, call.host.server.settingsValueAtom(call.environmentId), (value) => value);

/** Sends what this device may change, and answers the settings as they are after it. */
export async function patchSettings(
  call: StudioCall,
  patch: typeof ClientServerSettingsPatch.Type,
) {
  const session = await first(
    call,
    call.host.session.sessionStateAtom(call.environmentId),
    valueOf,
  );
  // The client does not guard this call, so without this the server's refusal comes too late.
  const missing = requiredScopesForServerSettingsPatch(patch).find(
    (scope) => !sessionGrantsScope(session, scope),
  );
  if (missing) throw new StudioError("forbidden", `This connection lacks ${missing}`);
  return command(call, call.host.server.updateSettings, { patch });
}

const projectsOf = (projects: readonly EnvironmentProject[], environmentId: EnvironmentId) =>
  projects.filter((project) => project.environmentId === environmentId);

/**
 * The settings as the page shows them. Magic Composer's rules name the system projects of all
 * computers. The page knows only one computer, so it gets the ones there, by their ids there.
 */
const shownSettings = (settings: ServerSettings, own: readonly EnvironmentProject[]) => ({
  ...settings,
  magicComposer: {
    ...settings.magicComposer,
    systemProjectIds: own
      .filter((project) =>
        namesMagicComposerProject(settings.magicComposer.systemProjectIds, project),
      )
      .map((project) => project.id),
  },
});

/** The system projects to save when the page chose these on its computer. */
function savedSystemProjects(
  { host, environmentId }: StudioCall,
  saved: readonly string[],
  chosen: readonly string[],
) {
  const projects = host.registry.get(host.projects.projectsAtom);
  // What changed there changes on every computer that has the project.
  const changedTo = (selected: boolean) => {
    const keys = projectsOf(projects, environmentId)
      .filter(
        (project) =>
          chosen.includes(project.id) === selected &&
          namesMagicComposerProject(saved, project) !== selected,
      )
      .map(magicComposerProjectKey);
    return projects.filter((project) => keys.includes(magicComposerProjectKey(project)));
  };
  const next = toggleMagicComposerSystemProject({
    systemProjectIds: withoutMagicComposerSystemProjects(saved, changedTo(false)),
    members: changedTo(true),
    selected: true,
    machines: host.registry.get(host.magicComposerSync.machinesAtom),
  });
  if (next === null)
    throw new StudioError(
      "failed",
      `At most ${MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS} system projects`,
    );
  return next;
}

/**
 * Magic Composer's rules are the user's, not one computer's. The app's sync copies them, but a
 * computer too old for it needs the change itself.
 */
async function saveElsewhere(
  call: StudioCall,
  { magicComposer }: typeof ClientServerSettingsPatch.Type,
) {
  if (magicComposer === undefined) return;
  const targets = call.host.magicComposerSync.saveTargets(call.host.registry, call.environmentId);
  // The chosen computer is no target when it will refuse, and then nothing may change.
  if (!targets.includes(call.environmentId)) return;
  await Promise.all(
    targets
      .filter((environmentId) => environmentId !== call.environmentId)
      .map((environmentId) => patchSettings({ ...call, environmentId }, { magicComposer })),
  );
}

async function saveSettings(call: StudioCall, changes: readonly StudioChange[]) {
  const paths = changes.map((change) => change.path);
  checkPaths(paths);
  const own = projectsOf(
      call.host.registry.get(call.host.projects.projectsAtom),
      call.environmentId,
    ),
    saved = await settingsOf(call),
    current = pick(shownSettings(saved, own), paths),
    merged = applyChanges(current, changes);
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const values = Object.fromEntries(paths.map((path) => [path, merged.values[path] ?? null]));
  let patch: typeof ClientServerSettingsPatch.Type;
  try {
    patch = decodePatch(nestPaths(values));
  } catch (error) {
    throw new StudioError("failed", error instanceof Error ? error.message : String(error));
  }
  const chosen = patch.magicComposer?.systemProjectIds;
  if (chosen) {
    const systemProjectIds = savedSystemProjects(
      call,
      saved.magicComposer.systemProjectIds,
      chosen,
    );
    patch = { ...patch, magicComposer: { ...patch.magicComposer, systemProjectIds } };
  }
  const [settings] = await Promise.all([patchSettings(call, patch), saveElsewhere(call, patch)]);
  return pick(shownSettings(settings, own), paths);
}

function modelOf(model: ServerProvider["models"][number]): StudioModel {
  return {
    slug: model.slug,
    name: model.name,
    answers: model.supportsTextGeneration !== false,
    options: (model.capabilities?.optionDescriptors ?? []).map((option) =>
      option.type === "select"
        ? {
            id: option.id,
            label: option.label,
            choices: option.options.map((choice) => [choice.id, choice.label] as const),
            value:
              option.currentValue ?? option.options.find((choice) => choice.isDefault)?.id ?? null,
          }
        : { id: option.id, label: option.label, choices: null, value: option.currentValue ?? null },
    ),
  };
}
function providerOf(
  provider: ServerProvider,
  preferences: ServerSettings["providerModelPreferences"] | undefined,
): StudioProvider {
  const hidden = new Set(preferences?.[provider.instanceId]?.hiddenModels ?? []);
  return {
    id: provider.instanceId,
    name: provider.displayName ?? provider.driver,
    driver: provider.driver,
    ready: provider.enabled && provider.status !== "error" && provider.status !== "disabled",
    models: provider.models.filter((model) => !hidden.has(model.slug)).map(modelOf),
  };
}

const Nothing = Schema.Null;
const Text = Schema.String;
const Limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }));
const JsonValue = Schema.Unknown as unknown as Schema.Codec<Json, unknown>;
export const Changes = Schema.Struct({
  changes: Schema.Array(Schema.Struct({ path: Text, base: JsonValue, next: JsonValue })),
});
export const Paths = Schema.Struct({ paths: Schema.Array(Text) });

export const coreOps: OpHandlers<StudioCoreOps> = {
  "settings.save": { input: Changes, run: (call, { changes }) => saveSettings(call, changes) },
  "threads.find": {
    input: Schema.Struct({
      text: Schema.optionalKey(Text),
      ids: Schema.optionalKey(Schema.Array(Text)),
      projectId: Schema.optionalKey(Text),
      limit: Schema.optionalKey(Limit),
    }),
    run: async (call, { text, ids, projectId, limit }) => {
      const words = (text ?? "").toLocaleLowerCase().split(/\s+/u).filter(Boolean);
      return call.host.registry
        .get(call.host.threads.threadShellsAtom)
        .filter(
          (thread) =>
            thread.environmentId === call.environmentId &&
            (ids === undefined || ids.includes(thread.id)) &&
            (projectId === undefined || thread.projectId === projectId) &&
            words.every((word) => thread.title.toLocaleLowerCase().includes(word)),
        )
        .map(({ id, title, projectId: project, updatedAt }) => ({
          id,
          title,
          projectId: project,
          updatedAt: String(updatedAt),
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit ?? 50);
    },
  },
  "scripts.list": {
    input: Schema.Struct({ projectId: ProjectId }),
    run: async (call, { projectId }) => {
      const project = call.host.registry
        .get(call.host.projects.projectsAtom)
        .find((item) => item.environmentId === call.environmentId && item.id === projectId);
      if (!project) return [];
      return resolveProjectScripts(await settingsOf(call), project).map(({ id, name }) => ({
        id,
        name,
      }));
    },
  },
  "app.open": {
    local: true,
    input: Schema.Union([
      Schema.Struct({ to: Schema.Literal("thread"), id: Text }),
      Schema.Struct({ to: Schema.Literal("settings"), page: Text }),
      Schema.Struct({ to: Schema.Literals(["camera", "sound"]) }),
    ]),
    run: async ({ host, environmentId }, target) => {
      host.open(target, environmentId === NOWHERE ? null : environmentId);
      return null;
    },
  },
  "app.leave": {
    local: true,
    offered: (host) => host.leave !== undefined,
    input: Nothing,
    run: async ({ host }) => {
      host.leave!();
      return null;
    },
  },
};

export const coreTopics: TopicHandlers<StudioCoreTopics> = {
  envs: {
    local: true,
    input: Nothing,
    watch: ({ host }, _input, emit) => follow(host, environmentsAtom(host), emit, (value) => value),
  },
  settings: {
    input: Paths,
    watch: ({ host, environmentId }, { paths }, emit) => {
      checkPaths(paths);
      const shown = Atom.make((get) => {
        const settings = get(host.server.settingsValueAtom(environmentId)),
          own = projectsOf(get(host.projects.projectsAtom), environmentId);
        return settings && shownSettings(settings, own);
      });
      return follow(host, shown, emit, (settings) => settings && pick(settings, paths));
    },
  },
  projects: {
    input: Nothing,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.projects.projectsAtom, emit, (projects) =>
        projectsOf(projects, environmentId).map(({ id, title }) => ({ id, title })),
      ),
  },
  models: {
    input: Nothing,
    watch: ({ host, environmentId }, _input, emit) => {
      const { registry, server } = host;
      return follow(host, server.providersValueAtom(environmentId), emit, (providers) => {
        const settings = registry.get(server.settingsValueAtom(environmentId));
        return providers
          ?.filter((provider) => provider.enabled && provider.installed)
          .map((provider) => providerOf(provider, settings?.providerModelPreferences));
      });
    },
  },
  workflows: {
    input: Nothing,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.server.workflowsLive({ environmentId, input: {} }), emit, (result) =>
        valueOf(result)?.workflows.map(({ name }) => ({ name })),
      ),
  },
};
