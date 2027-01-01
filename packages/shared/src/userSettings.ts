// The settings that belong to the user, not to one of their computers. Each has a key and the time
// it was last changed, so the user's apps can carry the newest change of each to every computer.

import {
  McpServerAvailabilityMode,
  type McpServerConfig,
  mcpServerAvailabilityFields,
  McpServerName,
  type McpServerProjectOverride,
  resolveMcpServerAvailability,
} from "@t3tools/contracts/agentTools";
import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { BeadsSettingsPatch } from "@t3tools/contracts/beads";
import { CameraTakesSettingsPatch } from "@t3tools/contracts/cameraTakes";
import { ContinuityMemorySettingsPatch } from "@t3tools/contracts/continuityMemory";
import {
  LifecycleHookAnyRules,
  lifecycleHookFlows,
  lifecycleHookFlowsPatch,
  LifecycleHookSettingsPatch,
} from "@t3tools/contracts/lifecycleHooks";
import { MagicComposerSettingsPatch } from "@t3tools/contracts/magicComposer";
import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProjectScript } from "@t3tools/contracts/project";
import { SavedPrompts } from "@t3tools/contracts/savedPrompts";
import {
  AgentInstructionsSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  type ProjectSettingsOverrides,
  type ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { SpeechCustomWords } from "@t3tools/contracts/speech";
import {
  StallWatchdogSettingsPatch,
  StallWatchdogTriggerSettings,
} from "@t3tools/contracts/stallWatchdog";
import { USER_HOOK_RULE_KEY, type UserSettingEntry } from "@t3tools/contracts/userSettings";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { MAGIC_COMPOSER_WAY_RULE_KEYS } from "./magicComposerFlow.ts";
import { settleProjectScript, setupProjectScript } from "./projectScripts.ts";

/** Patch fields, because those refuse a value they cannot read, where saved settings replace it. */
const FIELDS = {
  ...Struct.pick(ServerSettingsPatch.fields, [
    "autoResumeLimitedThreads",
    "backgroundCompactionEnabled",
    "continueThreadsAfterServerUpdate",
    "continuityMemoryExtractionModelSelection",
    "defaultModelSelection",
    "enableContinuityMemory",
    "fallbackModelSelection",
    "idleCompaction",
    "keepAwakeWhileAgentsWork",
    "nudgeStalledThreads",
    "promptSuggestionsEnabled",
    "sidebarAutoSettleAfterDays",
    "sidebarAutoSettleKeepPullRequests",
    "sidebarAutoSettleOnMerge",
    "skillsEnabled",
    "snoozeLimitedThreads",
    "speechCorrectionThreshold",
    "speechPostProcessingModelSelection",
    "speechSteps",
    "threadTitleInstructions",
    "workflowsEnabled",
  ]),
  textGenerationModelSelection: ModelSelection,
  ...under("agentInstructions", AgentInstructionsSettingsPatch.fields),
  ...under("beads", Struct.omit(BeadsSettingsPatch.fields, ["binaryPath"])),
  ...under("cameraTakes", CameraTakesSettingsPatch.fields),
  ...under("continuityMemory", ContinuityMemorySettingsPatch.fields),
  ...under(
    "lifecycleHooks",
    Struct.omit(LifecycleHookSettingsPatch.fields, ["rules", "flows", "decisions", "turns"]),
  ),
  ...under("stallWatchdog", Struct.omit(StallWatchdogSettingsPatch.fields, ["triggers"])),
  ...under("stallWatchdog.triggers", StallWatchdogTriggerSettings.fields),
};

function under(prefix: string, fields: Schema.Struct.Fields): Schema.Struct.Fields {
  return Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [`${prefix}.${name}`, field]),
  );
}

interface ListSetting {
  /** The settings of a policy that lock its entries. */
  readonly paths: ReadonlyArray<string>;
  readonly entries: (settings: ServerSettings) => ReadonlyArray<readonly [string, unknown]>;
  readonly decode: (name: string, entry: unknown) => Option.Option<unknown>;
  /** With this entry in its place or at the end, or without it; null when there is no room. */
  readonly put: (settings: ServerSettings, name: string, entry: unknown) => ServerSettings | null;
  /** How an entry comes in that another computer had before changes were timed. */
  readonly untimed?: (entry: unknown) => unknown;
  /** Where the order means something, it is a setting too, under the key of the list itself. */
  readonly order?: {
    readonly read: (settings: ServerSettings) => ReadonlyArray<string> | undefined;
    readonly write: (
      settings: ServerSettings,
      names: ReadonlyArray<string> | undefined,
    ) => ServerSettings;
  };
}

function listSetting<Entry>(
  decode: (entries: unknown) => Option.Option<ReadonlyArray<Entry>>,
  nameOf: (entry: Entry) => string,
  read: (settings: ServerSettings) => ReadonlyArray<Entry>,
  write: (settings: ServerSettings, entries: ReadonlyArray<Entry>) => ServerSettings,
  paths: ReadonlyArray<string>,
): ListSetting {
  return {
    paths,
    entries: (settings) => read(settings).map((entry) => [nameOf(entry), entry]),
    decode: (name, entry) =>
      Option.flatMap(decode([entry]), ([found]) =>
        found !== undefined && nameOf(found) === name ? Option.some(found) : Option.none(),
      ),
    put: (settings, name, entry) => {
      const entries = read(settings);
      const at = entries.findIndex((known) => nameOf(known) === name);
      if (at < 0 && entry === undefined) return settings;
      const before = at < 0 ? entries : entries.slice(0, at);
      const after = at < 0 ? [] : entries.slice(at + 1);
      return Option.match(decode([...before, ...(entry === undefined ? [] : [entry]), ...after]), {
        onNone: () => null,
        onSome: (all) => write(settings, all),
      });
    },
  };
}

const decodeNames = Schema.decodeUnknownOption(Schema.Array(TrimmedNonEmptyString));
const decodeScripts = Schema.decodeUnknownOption(Schema.Array(ProjectScript));

const nameList = (key: "allProjectsHidden" | "disabledAgentMcpServers" | "disabledSkills") =>
  listSetting(
    decodeNames,
    (name) => name,
    (settings) => settings[key],
    (settings, names) => ({ ...settings, [key]: names }),
    [key],
  );

/** The actions of a project with a list of its own, or those of every other project. */
function actionList(project?: ProjectId): ListSetting {
  const read = (settings: ServerSettings) =>
    project === undefined
      ? settings.defaultProjectScripts
      : settings.projectSettingsOverrides[project]?.defaultProjectScripts;
  const write = (settings: ServerSettings, scripts: ReadonlyArray<ProjectScript> | undefined) => {
    if (project === undefined) return { ...settings, defaultProjectScripts: scripts ?? [] };
    const { defaultProjectScripts: _replaced, ...others } =
      settings.projectSettingsOverrides[project] ?? {};
    return withProjectOverrides(
      settings,
      project,
      scripts === undefined ? others : { ...others, defaultProjectScripts: scripts },
    );
  };
  return {
    ...listSetting(
      decodeScripts,
      ({ id }) => id,
      (settings) => read(settings) ?? [],
      // A list that loses its last action to another computer is not one that is meant to be empty.
      (settings, scripts) => write(settings, scripts.length > 0 ? scripts : undefined),
      ["defaultProjectScripts"],
    ),
    // It was let to run by itself on that computer only.
    untimed: (entry) => {
      const { runOnSettle: _off, ...script } = entry as ProjectScript;
      return { ...script, runOnWorktreeCreate: false };
    },
    order: {
      read: (settings) => read(settings)?.map(({ id }) => id),
      write: (settings, names) => {
        const scripts = read(settings) ?? [];
        // Back to the general list, unless another computer still changed one of its actions later.
        if (names === undefined) return scripts.length > 0 ? settings : write(settings, undefined);
        if (scripts.length === 0) return write(settings, names.length > 0 ? undefined : []);
        const places = new Map(names.map((name, place) => [name, place]));
        // What runs by itself here goes on doing that, unless whoever set the order knew of it.
        const alone = [setupProjectScript(scripts), settleProjectScript(scripts)];
        const placeOf = (script: ProjectScript) =>
          places.get(script.id) ?? (alone.includes(script) ? -1 : names.length);
        return write(
          settings,
          [...scripts].sort((a, b) => placeOf(a) - placeOf(b)),
        );
      },
    },
  };
}

/**
 * Lists the user adds to. Each entry is a setting of its own, so what two computers added while
 * apart is all kept, and what was taken out on one of them does not come back from the other.
 */
const LIST_SETTINGS: ReadonlyMap<string, ListSetting> = new Map([
  ["allProjectsHidden", nameList("allProjectsHidden")],
  ["disabledAgentMcpServers", nameList("disabledAgentMcpServers")],
  ["disabledSkills", nameList("disabledSkills")],
  ["defaultProjectScripts", actionList()],
  [
    "speechProjectCustomWords",
    listSetting(
      Schema.decodeUnknownOption(SpeechCustomWords),
      ({ term }) => term.trim().normalize("NFC").toLocaleLowerCase(),
      (settings) => settings.speechProjectCustomWords,
      (settings, words) => ({ ...settings, speechProjectCustomWords: words }),
      ["speechProjectCustomWords"],
    ),
  ],
  [
    "savedPrompts",
    listSetting(
      Schema.decodeUnknownOption(SavedPrompts),
      ({ id }) => id,
      (settings) => settings.savedPrompts,
      (settings, savedPrompts) => ({ ...settings, savedPrompts }),
      ["savedPrompts"],
    ),
  ],
  [
    USER_HOOK_RULE_KEY,
    listSetting(
      Schema.decodeUnknownOption(LifecycleHookAnyRules),
      ({ id }) => id,
      ({ lifecycleHooks }) => lifecycleHookFlows(lifecycleHooks),
      // A rule moves to another list when it gets a condition or another action.
      (settings, rules) => ({
        ...settings,
        lifecycleHooks: { ...settings.lifecycleHooks, ...lifecycleHookFlowsPatch(rules) },
      }),
      [
        "lifecycleHooks.rules",
        "lifecycleHooks.flows",
        "lifecycleHooks.decisions",
        "lifecycleHooks.turns",
      ],
    ),
  ],
]);

/** The list and the name in the key of one of its entries. Its order has no name. */
function parseListKey(key: string): { setting: ListSetting; name: string | null } | null {
  for (const [list, setting] of LIST_SETTINGS) {
    if (key === list && setting.order !== undefined) return { setting, name: null };
    if (key.startsWith(`${list}.`) && key.length > list.length + 1) {
      return { setting, name: key.slice(list.length + 1) };
    }
  }
  const project = parseProjectUserSettingKey(key);
  return project?.kind === "projectScripts" && isProjectId(project.project)
    ? { setting: actionList(project.project), name: project.name }
    : null;
}

const PROJECT_SETTINGS: ReadonlySet<string> = new Set([
  "defaultProjectScripts",
  "disabledSkills",
  "magicComposer",
]);
/**
 * Whether this whole setting is the user's; of an object setting only its fields can be. What a
 * project overrides mostly belongs to the computer that has the project.
 */
export const isUserSettingKey = (key: string, { ofProject = false } = {}) =>
  ofProject ? PROJECT_SETTINGS.has(key) : FIELD_SETTINGS.has(key) || LIST_SETTINGS.has(key);

type Decode = (value: unknown) => Option.Option<unknown>;
const FIELD_SETTINGS: ReadonlyMap<
  string,
  { readonly path: ReadonlyArray<string>; readonly decode: Decode }
> = new Map(
  Object.entries(FIELDS).map(([key, field]) => [
    key,
    { path: key.split("."), decode: Schema.decodeUnknownOption(field as never) as Decode },
  ]),
);

const decodeAvailability = Schema.decodeUnknownOption(McpServerAvailabilityMode);
const decodeSwitch = Schema.decodeUnknownOption(Schema.Boolean);
const decodeMagicRules = Schema.decodeUnknownOption(MagicComposerSettingsPatch);
const isProjectId = Schema.is(ProjectId);
const isMcpServerName = Schema.is(McpServerName);
const isSkillName = Schema.is(TrimmedNonEmptyString);

const MCP_SERVER_KEY = /^mcpServers\.(.+)$/;
const MAGIC_COMPOSER_PROJECT_KEY = /^project\.(.+)\.magicComposer\.([^.]+)$/;
const PROJECT_KEY =
  /^project\.(.+?)\.(mcpServers|disabledSkills|projectScripts|magicComposer)(?:\.(.+))?$/;

type ProjectUserSetting = { readonly project: string } & (
  | { readonly kind: "mcpServers" | "disabledSkills"; readonly name: string }
  | { readonly kind: "magicComposer"; readonly name: keyof MagicComposerSettingsPatch }
  /** Without a name it is the order of the project's own actions. */
  | { readonly kind: "projectScripts"; readonly name: string | null }
);

/** The project, the kind of setting and the name in the key of a project's own setting. */
export function parseProjectUserSettingKey(key: string): ProjectUserSetting | null {
  const magic = MAGIC_COMPOSER_PROJECT_KEY.exec(key);
  if (magic !== null) {
    const [, project, name] = magic;
    return project !== undefined &&
      name !== undefined &&
      Object.hasOwn(MagicComposerSettingsPatch.fields, name)
      ? { project, kind: "magicComposer", name: name as keyof MagicComposerSettingsPatch }
      : null;
  }
  const [, project, kind, name = null] = PROJECT_KEY.exec(key) ?? [];
  if (project === undefined) return null;
  if (kind === "projectScripts") return { project, kind, name };
  if (kind === "magicComposer") return null;
  return name === null ? null : { project, kind: kind as "mcpServers" | "disabledSkills", name };
}

export const projectUserSettingKey = ({ project, kind, name }: ProjectUserSetting) =>
  `project.${project}.${kind}${name === null ? "" : `.${name}`}`;

/** Whether a policy locks this setting, or a part of it. A lock reaches inside every project. */
export function isLockedUserSetting(
  policy: Pick<ManagedPolicySummary, "lockedSettings"> | undefined,
  key: string,
): boolean {
  const project = parseProjectUserSettingKey(key);
  if (
    project?.kind === "magicComposer" &&
    project.name === "flow" &&
    MAGIC_COMPOSER_WAY_RULE_KEYS.some((rule) =>
      isManagedSettingPath(policy, `magicComposer.${rule}`),
    )
  )
    return true;
  const paths = parseListKey(key)?.setting.paths ?? [
    project === null ? key : `${project.kind}.${project.name}`,
  ];
  return paths.some((path) => isManagedSettingPath(policy, path));
}

const entryOf = <Value>(record: Readonly<Record<string, Value>> | undefined, name: string) =>
  record !== undefined && Object.hasOwn(record, name) ? record[name] : undefined;

function valueAt(settings: ServerSettings, path: ReadonlyArray<string>): unknown {
  // Unset until the first save, which writes what it stood for all along.
  if (path[0] === "idleCompaction") return globalIdleCompaction(settings);
  return path.reduce<unknown>(
    (value, name) => (value as Readonly<Record<string, unknown>> | undefined)?.[name],
    settings,
  );
}

function userSettingValues(settings: ServerSettings): ReadonlyMap<string, unknown> {
  const values = new Map<string, unknown>();
  const addList = (list: string, { entries, order }: ListSetting) => {
    for (const [name, entry] of entries(settings)) values.set(`${list}.${name}`, entry);
    const names = order?.read(settings);
    if (names !== undefined) values.set(list, names);
  };
  for (const [key, { path }] of FIELD_SETTINGS) values.set(key, valueAt(settings, path));
  for (const [list, setting] of LIST_SETTINGS) addList(list, setting);
  for (const [name, server] of Object.entries(settings.mcpServers)) {
    values.set(`mcpServers.${name}`, resolveMcpServerAvailability(server));
  }
  for (const [project, overrides] of Object.entries(settings.projectSettingsOverrides)) {
    for (const name of Object.keys(overrides.magicComposer ?? {}) as Array<
      keyof MagicComposerSettingsPatch
    >) {
      values.set(
        projectUserSettingKey({ project, kind: "magicComposer", name }),
        overrides.magicComposer?.[name],
      );
    }
    for (const [name, server] of Object.entries(overrides.mcpServers ?? {})) {
      if (server.transport !== undefined) continue;
      values.set(
        projectUserSettingKey({ project, kind: "mcpServers", name }),
        resolveMcpServerAvailability(server),
      );
    }
    for (const [name, off] of Object.entries(overrides.disabledSkills ?? {})) {
      values.set(projectUserSettingKey({ project, kind: "disabledSkills", name }), off);
    }
    if (isProjectId(project)) {
      addList(
        projectUserSettingKey({ project, kind: "projectScripts", name: null }),
        actionList(project),
      );
    }
  }
  return values;
}

/**
 * Whether `settings` has a place for this setting. A server that is not defined here has none, and
 * a project that defines the server itself does not switch the user's.
 */
function hasUserSetting(settings: ServerSettings, key: string): boolean {
  if (FIELD_SETTINGS.has(key) || parseListKey(key) !== null) return true;
  const project = parseProjectUserSettingKey(key);
  if (project !== null) {
    if (!isProjectId(project.project) || project.kind === "projectScripts") return false;
    if (project.kind === "magicComposer") return true;
    if (project.kind === "disabledSkills") return isSkillName(project.name);
    const overrides = entryOf(settings.projectSettingsOverrides, project.project);
    return (
      isMcpServerName(project.name) &&
      entryOf(overrides?.mcpServers, project.name)?.transport === undefined
    );
  }
  const name = MCP_SERVER_KEY.exec(key)?.[1];
  return name !== undefined && Object.hasOwn(settings.mcpServers, name);
}

/** Whether the setting can go back to nothing. When it did, only its time tells the others. */
const canBeUnset = (key: string) =>
  parseProjectUserSettingKey(key) !== null || parseListKey(key) !== null;

/** The value as its setting reads it, or none when it does not fit. */
function decodeUserSetting(key: string, value: unknown): Option.Option<unknown> {
  if (value === undefined) return canBeUnset(key) ? Option.some(undefined) : Option.none();
  const field = FIELD_SETTINGS.get(key);
  if (field !== undefined) return field.decode(value);
  const listed = parseListKey(key);
  if (listed !== null) {
    return listed.name === null ? decodeNames(value) : listed.setting.decode(listed.name, value);
  }
  const project = parseProjectUserSettingKey(key);
  if (project?.kind === "magicComposer") {
    return Option.map(decodeMagicRules({ [project.name]: value }), (rules) => rules[project.name]);
  }
  return project?.kind === "disabledSkills" ? decodeSwitch(value) : decodeAvailability(value);
}

/** Every user setting of a computer by its key, also one that went back to not set. */
export function userSettingEntries(
  settings: ServerSettings,
): ReadonlyMap<string, UserSettingEntry> {
  const times = settings.userSettingsChangedAt ?? {};
  const entries = new Map<string, UserSettingEntry>();
  for (const [key, value] of userSettingValues(settings)) {
    const changedAt = entryOf(times, key);
    entries.set(key, { key, value, ...(changedAt === undefined ? {} : { changedAt }) });
  }
  for (const [key, changedAt] of Object.entries(times)) {
    if (!entries.has(key) && canBeUnset(key) && hasUserSetting(settings, key)) {
      entries.set(key, { key, changedAt });
    }
  }
  return entries;
}

const DEFAULT_VALUES = userSettingValues(DEFAULT_SERVER_SETTINGS);
const defaultOf = (key: string) =>
  key.startsWith("mcpServers.") ? "always" : DEFAULT_VALUES.get(key);

/** The time of a value the user set before changes were timed, which still outranks a default. */
const UNTIMED = 0;
const isoOf = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));

function changeTime(entry: UserSettingEntry | undefined): number {
  if (entry === undefined) return -Infinity;
  const changedAt = Date.parse(entry.changedAt ?? "");
  if (Number.isFinite(changedAt)) return changedAt;
  // Clients see another model here while the chosen one's provider is off, so it may be nobody's choice.
  if (entry.key === "textGenerationModelSelection") return -Infinity;
  return Equal.equals(entry.value, defaultOf(entry.key)) ? -Infinity : UNTIMED;
}

/** Untimed settings wait for an edit to break ties. */
export const isNewerUserSetting = (
  entry: UserSettingEntry,
  current: UserSettingEntry | undefined,
): boolean => changeTime(entry) > changeTime(current);

/** Whether a list only lost entries or got some at its end, which says nothing about its order. */
function keepsOrder(key: string, before: unknown, after: unknown): boolean {
  if (parseListKey(key)?.name !== null) return false;
  const [was, is] = [before, after] as ReadonlyArray<ReadonlyArray<string> | undefined>;
  if (was === undefined || is === undefined || is.length === 0) return false;
  const stayed = was.filter((name) => is.includes(name));
  return Equal.equals(stayed, is.slice(0, stayed.length));
}

/**
 * `next` with the time of every user setting that differs from `current`. A change is newer than
 * the one it replaces, even when that one came from a clock ahead. Defining a server, removing one
 * and deleting a project say nothing about the user's choice elsewhere, so those lose their time.
 */
export function timeUserSettings(
  current: ServerSettings,
  next: ServerSettings,
  now: number,
  { deletesProjects = false } = {},
): ServerSettings {
  const before = userSettingEntries(current);
  const values = userSettingValues(next);
  const times: Record<string, string> = { ...next.userSettingsChangedAt };
  let changed = false;
  for (const key of new Set([...before.keys(), ...values.keys()])) {
    const was = before.get(key)?.value;
    const is = values.get(key);
    if (Equal.equals(was, is) || keepsOrder(key, was, is)) continue;
    changed = true;
    if (
      (deletesProjects && parseProjectUserSettingKey(key) !== null) ||
      !hasUserSetting(current, key) ||
      !hasUserSetting(next, key)
    ) {
      delete times[key];
      continue;
    }
    times[key] = isoOf(Math.max(now, changeTime(before.get(key)) + 1));
  }
  return changed ? { ...next, userSettingsChangedAt: times } : next;
}

/** What goes makes room and frees its name for what comes, and an order needs all that it sorts. */
const turnOf = ({ key, value }: UserSettingEntry) =>
  parseListKey(key)?.name === null ? 2 : value === undefined ? 0 : 1;

/** `settings` with these entries, and those that it has no room for. */
function withUserSettings(
  settings: ServerSettings,
  entries: ReadonlyArray<UserSettingEntry>,
): { readonly settings: ServerSettings; readonly left: ReadonlyArray<UserSettingEntry> } {
  let next = settings;
  const left = entries.filter(({ key, value }) => {
    const taken = withUserSetting(next, key, value);
    if (taken !== null) next = taken;
    return taken === null;
  });
  // One can need the name that another one gave up after its turn.
  return left.length > 0 && left.length < entries.length
    ? withUserSettings(next, left)
    : { settings: next, left };
}

/** `settings` with every entry that changed later than here, or null when none did. */
export function takeNewerUserSettings(
  settings: ServerSettings,
  entries: ReadonlyArray<UserSettingEntry>,
): ServerSettings | null {
  const current = userSettingEntries(settings);
  const newer = [...entries]
    .sort((a, b) => turnOf(a) - turnOf(b))
    .flatMap(({ key, changedAt, value }): ReadonlyArray<UserSettingEntry> => {
      if (!hasUserSetting(settings, key)) return [];
      const decoded = decodeUserSetting(key, value);
      if (Option.isNone(decoded)) return [];
      const listed = changedAt === undefined ? parseListKey(key) : null;
      const untimed = listed?.name == null ? undefined : listed.setting.untimed;
      const entry = {
        key,
        value: untimed === undefined ? decoded.value : untimed(decoded.value),
        ...(changedAt === undefined ? {} : { changedAt }),
      };
      return isNewerUserSetting(entry, current.get(key)) ? [entry] : [];
    });
  const first = withUserSettings(settings, newer);
  // Those that trade names wait for each other, so all of them leave before they come.
  const traded = withUserSettings(first.settings, [
    ...first.left.map(({ key }) => ({ key, value: undefined })),
    ...first.left,
  ]);
  const { settings: next, left } = traded.left.length === 0 ? traded : first;
  const taken = newer.filter((entry) => !left.includes(entry));
  if (taken.length === 0) return null;
  const times: Record<string, string> = { ...settings.userSettingsChangedAt };
  for (const { key, changedAt } of taken) {
    if (changedAt === undefined) delete times[key];
    else times[key] = changedAt;
  }
  return { ...next, userSettingsChangedAt: times };
}

function setIn(target: unknown, path: ReadonlyArray<string>, value: unknown): unknown {
  const [name, ...rest] = path;
  if (name === undefined) return value;
  const record = target as Readonly<Record<string, unknown>>;
  return { ...record, [name]: setIn(record[name], rest, value) };
}

/** `record` with one entry set, or without it. */
function withEntry<Value>(
  record: Readonly<Record<string, Value>> | undefined,
  name: string,
  value: Value | undefined,
): Record<string, Value> {
  const { [name]: _replaced, ...others } = record ?? {};
  return value === undefined ? others : { ...others, [name]: value };
}

/** `settings` with the overrides of one project. A project without any has no entry. */
const withProjectOverrides = (
  settings: ServerSettings,
  project: string,
  overrides: ProjectSettingsOverrides,
): ServerSettings => ({
  ...settings,
  projectSettingsOverrides: withEntry(
    settings.projectSettingsOverrides,
    project,
    Object.keys(overrides).length === 0 ? undefined : overrides,
  ),
});

function withAvailability<Server extends McpServerConfig | McpServerProjectOverride>(
  server: Server,
  mode: McpServerAvailabilityMode,
): Server {
  const { onDemand: _replaced, ...rest } = server;
  return { ...rest, ...mcpServerAvailabilityFields(mode) } as Server;
}

/** `settings` with this value, or null when it does not fit there. */
function withUserSetting(
  settings: ServerSettings,
  key: string,
  value: unknown,
): ServerSettings | null {
  const field = FIELD_SETTINGS.get(key);
  if (field !== undefined) return setIn(settings, field.path, value) as ServerSettings;
  const listed = parseListKey(key);
  if (listed !== null) {
    const { setting, name } = listed;
    return name === null
      ? (setting.order?.write(settings, value as ReadonlyArray<string> | undefined) ?? null)
      : setting.put(settings, name, value);
  }
  const project = parseProjectUserSettingKey(key);
  if (project?.kind === "projectScripts") return null;
  if (project === null) {
    const name = key.slice("mcpServers.".length);
    const server = settings.mcpServers[name as McpServerName];
    if (server === undefined) return null;
    return {
      ...settings,
      mcpServers: withEntry(
        settings.mcpServers,
        name,
        withAvailability(server, value as McpServerAvailabilityMode),
      ),
    };
  }
  const overrides = entryOf<ProjectSettingsOverrides>(
    settings.projectSettingsOverrides,
    project.project,
  );
  const { [project.kind]: _replaced, ...others } = overrides ?? {};
  if (project.kind === "magicComposer") {
    const magicComposer = withEntry<unknown>(overrides?.magicComposer, project.name, value);
    return withProjectOverrides(
      settings,
      project.project,
      Object.keys(magicComposer).length === 0
        ? others
        : { ...others, magicComposer: magicComposer as MagicComposerSettingsPatch },
    );
  }
  const switches =
    project.kind === "disabledSkills"
      ? withEntry(overrides?.disabledSkills, project.name, value as boolean | undefined)
      : withEntry(
          overrides?.mcpServers,
          project.name,
          value === undefined
            ? undefined
            : withAvailability(
                entryOf(overrides?.mcpServers, project.name) ?? { enabled: true },
                value as McpServerAvailabilityMode,
              ),
        );
  return withProjectOverrides(
    settings,
    project.project,
    Object.keys(switches).length === 0 ? others : { ...others, [project.kind]: switches },
  );
}
