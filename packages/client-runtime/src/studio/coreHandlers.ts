import { sessionGrantsScope } from "@t3tools/contracts/auth";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  ClientServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { magicComposerProjectKey } from "@t3tools/shared/magicComposer";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  EnvironmentRpcUnavailableError,
  isAuthorizationFailure,
  isUnknownMethodFailure,
} from "../rpc/client.ts";
import { scheduledTaskDefaultModel } from "../scheduledTaskModel.ts";
import { buildProjectGroups } from "../state/projectGrouping.ts";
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
  StudioProjectGroup,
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
  "agentInstructions",
  "backgroundCompactionEnabled",
  "cameraTakes",
  "continueThreadsAfterServerUpdate",
  "continuityMemory",
  "continuityMemoryExtractionModelSelection",
  "defaultModelSelection",
  "enableContinuityMemory",
  "fallbackModelSelection",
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
  "speechSteps",
  "stallWatchdog",
  "textGenerationModelSelection",
  "threadTitleInstructions",
  "workflowsEnabled",
]);
/** Settings that an older computer drops without a word, by the group its version has to name. */
const NEWER_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  beads: [
    "beads.agentsMayClose",
    "beads.judgeConfidence",
    "beads.judgeDoneThreshold",
    "beads.judgeEnabled",
    "beads.linkClaimsToBranch",
    "beads.onBranchMerged",
    "beads.onThreadArchived",
    "beads.onThreadDeleted",
    "beads.onThreadSettled",
    "beads.ownerLabel",
  ],
  decisions: ["lifecycleHooks.decisions"],
  hooks: ["lifecycleHooks.flows"],
  turns: ["lifecycleHooks.turns"],
  instructions: ["agentInstructions.linkPullRequests", "agentInstructions.own"],
  memory: ["continuityMemory"],
  posts: ["cameraTakes.post", "cameraTakes.instagram"],
  watchdog: ["stallWatchdog.nudgeText", "stallWatchdog.response"],
};
function checkVersion(call: StudioCall, paths: readonly string[]) {
  const known = configOf(call)?.environment.capabilities.studioSettings ?? [],
    missing = Object.entries(NEWER_SETTINGS).flatMap(([group, settings]) =>
      known.includes(group) ? [] : settings,
    ),
    newer = paths.find((path) => missing.some((s) => path === s || path.startsWith(`${s}.`)));
  if (newer !== undefined)
    throw new StudioError("outdated", `That computer's version does not have ${newer}`);
}
/** Parts of a setting whose rest names a program that the computer runs. */
const OPEN_PARTS: ReadonlySet<string> = new Set<`beads.${keyof ServerSettings["beads"]}`>([
  "beads.agentsMayClose",
  "beads.enabled",
  "beads.judgeConfidence",
  "beads.judgeDoneThreshold",
  "beads.judgeEnabled",
  "beads.linkClaimsToBranch",
  "beads.onBranchMerged",
  "beads.onThreadArchived",
  "beads.onThreadDeleted",
  "beads.onThreadSettled",
  "beads.ownerLabel",
  "beads.syncWithThreads",
]);
function checkPaths(paths: readonly string[]) {
  const closed = paths.find(
    (path) => !OPEN_SETTINGS.has(path.split(".")[0]!) && !OPEN_PARTS.has(path),
  );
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

/** Whether a computer goes by a way that was drawn. One that does not would drop it silently. */
export const walks = (call: Pick<StudioCall, "host" | "environmentId">) =>
  configOf(call)?.environment.capabilities.magicComposerSteps !== undefined;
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
  checkVersion(call, paths);
  const current = pick(await settingsOf(call), paths),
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
  if (patch.magicComposer?.flow && !walks(call))
    throw new StudioError("outdated", "That computer cannot follow a way that was drawn");
  const [settings] = await Promise.all([patchSettings(call, patch), saveElsewhere(call, patch)]);
  return pick(settings, paths);
}

const projectOf = ({ host, environmentId }: StudioCall, projectId: Json) =>
  host.registry
    .get(host.projects.projectsAtom)
    .find((item) => item.environmentId === environmentId && item.id === projectId);

/** The model that something new in this project starts with. */
export async function defaultModel(call: StudioCall, projectId: Json) {
  const { host, environmentId } = call,
    [settings, providers] = await Promise.all([
      settingsOf(call),
      first(call, host.server.providersValueAtom(environmentId), (value) => value),
    ]),
    model = scheduledTaskDefaultModel(
      { settings, providers, managedPolicy: configOf(call)?.managedPolicy },
      projectOf(call, projectId) ?? null,
    );
  if (!model) throw new StudioError("failed", "No model is available there");
  return model;
}

async function startThread(
  call: StudioCall,
  { projectId, title, text }: StudioCoreOps["threads.start"]["input"],
) {
  const { newId, source, turn } = call.host.threads.start!,
    project = projectOf(call, projectId);
  if (!project) throw new StudioError("failed", "That project is gone");
  const [settings, modelSelection] = await Promise.all([
      settingsOf(call),
      defaultModel(call, projectId),
    ]),
    own = resolveProjectSettings(settings, project.id, project).settings,
    id = ThreadId.make(newId()),
    createdAt = DateTime.formatIso(DateTime.nowUnsafe()),
    mode = {
      modelSelection,
      runtimeMode: own.defaultRuntimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    };
  await command(call, turn, {
    creationSource: source,
    threadId: id,
    createdAt,
    ...mode,
    message: { messageId: MessageId.make(newId()), role: "user", text, attachments: [] },
    bootstrap: {
      createThread: {
        projectId: project.id,
        title,
        ...mode,
        branch: null,
        worktreePath: null,
        createdAt,
      },
      ...(own.defaultThreadEnvMode === "worktree" && project.repositoryIdentity
        ? {
            prepareWorktree: {
              projectCwd: project.workspaceRoot,
              baseBranch: "HEAD",
              startFromOrigin: own.newWorktreesStartFromOrigin,
            },
            runSetupScript: true,
          }
        : {}),
    },
  });
  return { id };
}

/** When a model has usage again, past every limit that it hit. Nothing while it has some now. */
function spentUntil(provider: ServerProvider, model: string) {
  // oxlint-disable-next-line effecttsgo/global-date -- Runs in a message handler, outside any Effect fiber.
  let at = Date.now(),
    until: string | null | undefined;
  for (;;) {
    const window = exhaustedUsageWindow(provider, at, model);
    if (!window) return until;
    until = window.resetsAt ?? null;
    at = Date.parse(until ?? "");
    if (Number.isNaN(at)) return null;
  }
}
function modelOf(provider: ServerProvider, model: ServerProvider["models"][number]): StudioModel {
  const until = spentUntil(provider, model.slug);
  return {
    slug: model.slug,
    name: model.name,
    answers: model.supportsTextGeneration !== false,
    ...(until === undefined ? {} : { spentUntil: until }),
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
    tellsUsage: (provider.usageLimits?.windows.length ?? 0) > 0,
    models: provider.models
      .filter((model) => !hidden.has(model.slug))
      .map((model) => modelOf(provider, model)),
  };
}

const projectsEverywhereAtom = ({ projects, presentations, magicComposerSync }: StudioHost) =>
  Atom.make((get): readonly StudioProjectGroup[] => {
    const computers = get(presentations.presentationsAtom),
      older = new Set(
        get(magicComposerSync.machinesAtom).flatMap((computer) =>
          computer.synced ? [] : [computer.environmentId],
        ),
      ),
      groups = buildProjectGroups({
        projects: get(projects.projectsAtom),
        settings: {
          sidebarProjectGroupingMode: "repository",
          sidebarProjectGroupingOverrides: {},
        },
      }).filter((group) => !group.archived);
    return groups
      .map((group) => {
        const members = group.members.map(({ project }) => project),
          known = members.find((project) => project.repositoryIdentity) ?? group.representative,
          names = members.map(magicComposerProjectKey),
          alike = groups.some((other) => other !== group && other.label === group.label),
          places = new Set(
            members.map((p) => computers.get(p.environmentId)?.entry.target.label ?? ""),
          );
        return {
          name: magicComposerProjectKey(known),
          title: alike ? `${group.label} (${[...places].join(", ")})` : group.label,
          ids: [...new Set([...names, ...members.map(({ id }) => id)])],
          chosen: [
            ...new Set(
              members.map((p, at) => (older.has(p.environmentId) ? p.id : (names[at] ?? p.id))),
            ),
          ],
          on: members.map(({ environmentId, id }) => ({ env: environmentId, id })),
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  });

const Nothing = Schema.Null;
const Text = Schema.String;
const Limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }));
export const JsonValue = Schema.Unknown as unknown as Schema.Codec<Json, unknown>;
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
      const { registry, threads } = call.host,
        { environmentId } = call,
        one = threads.threadShellAtom,
        shells =
          ids && one
            ? ids.flatMap(
                (id) => registry.get(one({ environmentId, threadId: ThreadId.make(id) })) ?? [],
              )
            : registry.get(threads.threadShellsAtom);
      return shells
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
  "threads.start": {
    offered: ({ threads }) => threads.start !== undefined,
    input: Schema.Struct({ projectId: ProjectId, title: Text, text: Text }),
    run: startThread,
  },
  "scripts.list": {
    input: Schema.Struct({ projectId: ProjectId }),
    run: async (call, { projectId }) => {
      const project = projectOf(call, projectId);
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
      return follow(
        host,
        host.server.settingsValueAtom(environmentId),
        emit,
        (settings) => settings && pick(settings, paths),
      );
    },
  },
  projects: {
    input: Nothing,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(
        host,
        Atom.make((get) => ({
          settings: get(host.server.settingsValueAtom(environmentId)),
          projects: get(host.projects.projectsAtom),
        })),
        emit,
        ({ settings, projects }) =>
          projects
            .filter((project) => project.environmentId === environmentId)
            .map((project) => ({
              id: project.id,
              title: project.title,
              ...(settings &&
              resolveProjectSettings(settings, project.id, project).sources
                .defaultModelSelection === "project"
                ? { ownModel: true as const }
                : {}),
            })),
      ),
  },
  "projects.all": {
    local: true,
    input: Nothing,
    watch: ({ host }, _input, emit) =>
      follow(host, projectsEverywhereAtom(host), emit, (value) => value),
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
