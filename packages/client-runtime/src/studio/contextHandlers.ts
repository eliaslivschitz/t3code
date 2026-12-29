import {
  McpServerAvailabilityMode,
  mcpServerAvailabilityFields,
  McpServerName,
  resolveMcpServerAvailability,
  type McpServerConfig,
  type McpServerProjectOverride,
} from "@t3tools/contracts/agentTools";
import { sessionGrantsScope } from "@t3tools/contracts/auth";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  requiredScopesForServerSettingsPatch,
  type ProjectSettingsOverrides,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { isAgentMcpServerOff, isT3McpServer } from "@t3tools/shared/agentTools";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { buildEnvironmentMcpServerAvailabilityPatch } from "../mcpServers.ts";
import { collectSkillRows } from "../skillLibrary.ts";
import { applyChanges, equalJson } from "./changes.ts";
import type { StudioToolOps, StudioToolServer, StudioToolTopics } from "./contextProtocol.ts";
import { Changes, first, follow, patchSettings, Paths, valueOf } from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import { StudioError, type OpHandlers, type StudioCall, type TopicHandlers } from "./host.ts";
import type { Json } from "./protocol.ts";

type Where = Pick<StudioCall, "host" | "environmentId">;
type Uses = readonly (typeof Use.Type)[];
const Use = Schema.Struct({
  id: McpServerName,
  use: McpServerAvailabilityMode,
  own: Schema.optionalKey(Schema.Literal(true)),
});
const isUses = Schema.is(Schema.Array(Use));
const isNames = Schema.is(Schema.Array(Schema.String));

const GENERAL = ["servers", "skills.on", "skills.off", "agents.off", "gortex"] as const;
/** The agents that start without the servers of `agents.off`. */
const OBEYS_OFF = ["claudeAgent", "codex"];
const OF_PROJECT = ["servers", "skills.on", "skills.off"] as const;
type Target =
  | { readonly project: null; readonly part: (typeof GENERAL)[number] }
  | { readonly project: ProjectId; readonly part: (typeof OF_PROJECT)[number] };
/** The id of a project can hold dots, so it is what lies between the two known ends. */
function targetOf(path: string): Target {
  const general = GENERAL.find((part) => part === path);
  if (general) return { project: null, part: general };
  const part = OF_PROJECT.find((end) => path.endsWith(`.${end}`)),
    id = path.slice("project.".length, -(part?.length ?? 0) - 1);
  if (!part || !path.startsWith("project.") || !id)
    throw new StudioError("unsupported", `The studio does not open ${path}`);
  return { project: ProjectId.make(id), part };
}

/** What the paths are read from. */
interface Saved {
  readonly settings: ServerSettings;
  readonly gortex: Json;
  /** False for a project that is not there. While none arrived yet, nothing is known to be gone. */
  readonly hasProject: (id: ProjectId) => boolean;
}
const savedAtom = ({ host, environmentId }: Where) =>
  Atom.make((get): Saved | null => {
    const settings = get(host.server.settingsValueAtom(environmentId)),
      able = get(host.presentations.presentationsAtom).get(environmentId)?.serverConfig?.environment
        .capabilities,
      projects = get(host.projects.projectsAtom).filter(
        (project) => project.environmentId === environmentId,
      );
    return (
      settings && {
        settings,
        gortex: able?.threadGortex ? (able.gortexAvailable ? "ready" : "missing") : null,
        hasProject: (id) => !projects.length || projects.some((project) => project.id === id),
      }
    );
  });

const hasOwnDefinition = ({ transport, settingsUrl }: McpServerProjectOverride) =>
  transport !== undefined || settingsUrl !== undefined;
/** Names and choices only. Nothing else of a definition may ever be added here. */
const usesOf = (servers: Readonly<Record<string, McpServerConfig | McpServerProjectOverride>>) =>
  Object.entries(servers).map(([id, server]) => ({
    id,
    use: resolveMcpServerAvailability(server),
  }));
function valueAt({ settings, gortex, hasProject }: Saved, target: Target): Json {
  if (target.project === null)
    switch (target.part) {
      case "servers":
        return usesOf(settings.mcpServers);
      case "skills.on":
        return settings.skillsEnabled;
      case "skills.off":
        return settings.disabledSkills;
      case "agents.off":
        return settings.disabledAgentMcpServers;
      case "gortex":
        return gortex;
    }
  if (!hasProject(target.project)) return null;
  const { mcpServers = {}, disabledSkills = {} } =
    settings.projectSettingsOverrides[target.project] ?? {};
  if (target.part === "servers")
    return usesOf(mcpServers).map((item) =>
      hasOwnDefinition(mcpServers[McpServerName.make(item.id)]!) ? { ...item, own: true } : item,
    );
  return Object.entries(disabledSkills).flatMap(([name, off]) =>
    off === (target.part === "skills.off") ? [name] : [],
  );
}
const valuesAt = (saved: Saved, paths: readonly string[]): StudioValues =>
  Object.fromEntries(paths.map((path) => [path, valueAt(saved, targetOf(path))]));

const refuse = (message: string) => new StudioError("failed", message);
/** Every server once, and none that was not there: a definition is never added or deleted here. */
function usesIn(value: Json, allowed: (item: Uses[number]) => boolean): Uses {
  if (!isUses(value) || new Set(value.map(({ id }) => id)).size !== value.length)
    throw refuse("This is not a list of servers");
  const strange = value.find((item) => !allowed(item));
  if (strange) throw refuse(`${strange.id} cannot be set up from here`);
  return value;
}
function namesIn(value: Json) {
  if (!isNames(value)) throw refuse("This is not a list of names");
  return value;
}

function serversPatch({ mcpServers }: ServerSettings, value: Json) {
  const uses = usesIn(value, ({ id, own }) => Object.hasOwn(mcpServers, id) && !own);
  if (uses.length !== Object.keys(mcpServers).length)
    throw refuse("A server is deleted in the settings, not from here");
  return Object.assign(
    {},
    ...uses.flatMap(({ id, use }) => {
      const server = mcpServers[id]!;
      return resolveMcpServerAvailability(server) === use
        ? []
        : [buildEnvironmentMcpServerAvailabilityPatch(id, server, use).mcpServers];
    }),
  ) as NonNullable<ServerSettingsPatch["mcpServers"]>;
}

/** The whole entry of a project, because that is how it is saved. The rest of it goes back as it is. */
function projectPatch(
  settings: ServerSettings,
  id: ProjectId,
  next: Readonly<Partial<Record<(typeof OF_PROJECT)[number], Json>>>,
) {
  const {
      mcpServers = {},
      disabledSkills = {},
      // Left out, the server keeps its own copy of this one.
      providerInstances: _kept,
      ...rest
    } = settings.projectSettingsOverrides[id] ?? {},
    names = (part: "skills.off" | "skills.on") =>
      next[part] === undefined
        ? Object.keys(disabledSkills).filter(
            (name) => disabledSkills[name] === (part === "skills.off"),
          )
        : namesIn(next[part]),
    skills = Object.fromEntries([
      ...names("skills.on").map((name) => [name, false] as const),
      ...names("skills.off").map((name) => [name, true] as const),
    ]);
  let servers: Readonly<Record<string, McpServerProjectOverride>> = mcpServers;
  if (next.servers !== undefined) {
    const uses = usesIn(next.servers, ({ id: name, own }) => {
        const entry = Object.hasOwn(mcpServers, name) ? mcpServers[name] : undefined;
        return entry
          ? hasOwnDefinition(entry) === (own === true)
          : !own && Object.hasOwn(settings.mcpServers, name);
      }),
      gone = Object.entries(mcpServers).find(
        ([name, entry]) => hasOwnDefinition(entry) && !uses.some((item) => item.id === name),
      );
    if (gone) throw refuse(`${gone[0]} is set up only in this project, and would be lost`);
    servers = Object.fromEntries(
      uses.map(({ id: name, use }) => {
        const entry = Object.hasOwn(mcpServers, name) ? mcpServers[name] : undefined;
        if (entry && resolveMcpServerAvailability(entry) === use) return [name, entry];
        const { enabled: _enabled, onDemand: _onDemand, ...definition } = entry ?? {};
        return [name, { ...definition, ...mcpServerAvailabilityFields(use) }];
      }),
    );
  }
  return {
    ...rest,
    ...(Object.keys(servers).length ? { mcpServers: servers } : {}),
    ...(Object.keys(skills).length ? { disabledSkills: skills } : {}),
  };
}

async function saveTools(call: StudioCall, changes: readonly StudioChange[]) {
  const paths = changes.map((change) => change.path),
    saved = await first(call, savedAtom(call), (value) => value),
    now = valuesAt(saved, paths),
    merged = applyChanges(now, changes);
  if (merged.conflicts) throw new StudioError("conflict", "Someone changed this meanwhile", now);
  const { settings } = saved,
    projects = new Map<ProjectId, Partial<Record<(typeof OF_PROJECT)[number], Json>>>(),
    parts: ServerSettingsPatch[] = [];
  for (const path of paths) {
    const next = merged.values[path] ?? null,
      target = targetOf(path);
    if (equalJson(now[path] ?? null, next)) continue;
    if (now[path] === null || (target.project === null && target.part === "gortex"))
      throw refuse(`${path} cannot be changed there`);
    if (target.project !== null) {
      projects.set(target.project, { ...projects.get(target.project), [target.part]: next });
      continue;
    }
    if (target.part === "servers") parts.push({ mcpServers: serversPatch(settings, next) });
    else if (target.part === "skills.off") parts.push({ disabledSkills: namesIn(next) });
    else if (target.part === "agents.off") parts.push({ disabledAgentMcpServers: namesIn(next) });
    else {
      if (typeof next !== "boolean") throw refuse("Skills are on or off");
      parts.push({ skillsEnabled: next });
    }
  }
  if (projects.size)
    parts.push({
      projectSettingsOverrides: Object.fromEntries(
        [...projects].map(([id, next]) => [id, projectPatch(settings, id, next)]),
      ),
    });
  if (!parts.length) return now;
  // One call, so all of it is saved or nothing.
  const patch: ServerSettingsPatch = Object.assign({}, ...parts);
  return valuesAt({ ...saved, settings: await patchSettings(call, patch) }, paths);
}

/** The servers that are set up in one place, and how many projects of `others` go another way. */
function kindsOf(
  servers: Readonly<Record<string, McpServerConfig | McpServerProjectOverride>>,
  others: readonly ProjectSettingsOverrides[] = [],
): readonly StudioToolServer[] {
  return Object.entries(servers).flatMap(([id, server]) => {
    if (!server.transport) return [];
    const name = McpServerName.make(id),
      differs = others.filter(({ mcpServers = {} }) => {
        const own = Object.hasOwn(mcpServers, name) ? mcpServers[name] : undefined;
        return own && resolveMcpServerAvailability(own) !== resolveMcpServerAvailability(server);
      });
    return [
      {
        id,
        kind: server.transport.type === "stdio" ? "program" : "address",
        others: differs.length,
      },
    ];
  });
}

export const toolOps: OpHandlers<StudioToolOps> = {
  "tools.save": { input: Changes, run: (call, { changes }) => saveTools(call, changes) },
};

export const toolTopics: TopicHandlers<StudioToolTopics> = {
  tools: {
    input: Paths,
    watch: (call, { paths }, emit) => {
      for (const path of paths) targetOf(path);
      return follow(call.host, savedAtom(call), emit, (saved) => saved && valuesAt(saved, paths));
    },
  },
  "tools.about": {
    input: Schema.Null,
    watch: (call, _input, emit) => {
      const { host, environmentId } = call,
        savedNow = savedAtom(call);
      return follow(
        host,
        Atom.make((get) => ({
          saved: get(savedNow),
          providers: get(host.server.providersValueAtom(environmentId)),
          session: valueOf(get(host.session.sessionStateAtom(environmentId))),
        })),
        emit,
        ({ saved, providers, session }) => {
          if (!saved) return null;
          const { settings, hasProject } = saved,
            projects = Object.entries(settings.projectSettingsOverrides).filter(([id]) =>
              hasProject(ProjectId.make(id)),
            );
          return {
            servers: kindsOf(
              settings.mcpServers,
              projects.map(([, entry]) => entry),
            ),
            projects: projects.flatMap(([id, { mcpServers = {}, disabledSkills = {} }]) => {
              const choices = Object.keys(mcpServers).length + Object.keys(disabledSkills).length;
              return choices ? [{ id, choices, servers: kindsOf(mcpServers) }] : [];
            }),
            // The whole entry of a project goes back with each save, its scripts and servers too.
            locked: projects.flatMap(([id, entry]) =>
              session !== null &&
              requiredScopesForServerSettingsPatch({
                projectSettingsOverrides: { [id]: entry },
              }).some((scope) => !sessionGrantsScope(session, scope))
                ? [id]
                : [],
            ),
            failed: (providers ?? []).flatMap((provider) =>
              (provider.enabled ? (provider.mcpStartupFailures ?? []) : [])
                .filter(({ name }) => !isAgentMcpServerOff(settings, name))
                .map(({ name, definedBy, projectId, canDisable }) => ({
                  id: name,
                  agent: provider.displayName ?? provider.driver,
                  from: definedBy,
                  projectId,
                  canTurnOff: canDisable && definedBy === "agent",
                })),
            ),
          };
        },
      );
    },
  },
  "tools.signin": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.server.mcpOAuthStatus({ environmentId, input: {} }), emit, (result) =>
        valueOf(result)?.servers.flatMap(({ name, needsReauth }) => (needsReauth ? [name] : [])),
      ),
  },
  "tools.agents": {
    input: Schema.Null,
    offered: ({ server }) => server.agentMcpServers !== undefined,
    watch: (call, _input, emit) => {
      const { host, environmentId } = call,
        savedNow = savedAtom(call),
        list = host.server.agentMcpServers!({ environmentId, input: {} });
      return follow(
        host,
        Atom.make((get) => ({ saved: get(savedNow), found: valueOf(get(list)) })),
        emit,
        // A server that T3 Code gives too is loaded either way, so it is not one to keep out.
        ({ saved, found }) =>
          saved &&
          found?.servers.flatMap(({ name, sources }) =>
            !isT3McpServer(saved.settings, name) &&
            sources.some((s) => !s.disabled && OBEYS_OFF.some((driver) => driver === s.driver))
              ? [name]
              : [],
          ),
      );
    },
  },
  "tools.skills": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.server.skillList({ environmentId, input: {} }), emit, (result) => {
        const list = valueOf(result);
        return (
          list && [
            ...new Set(
              collectSkillRows(list.providers).flatMap(({ name, scope }) =>
                scope === "trash" || scope === "disabled" ? [] : [name],
              ),
            ),
          ]
        );
      }),
  },
};
