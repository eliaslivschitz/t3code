import {
  mcpServerAvailabilityFields,
  type AgentToolsSkill,
  type McpServerAvailabilityMode,
  McpServerName,
  type McpServerConfig,
  type McpServerOAuth,
  type McpServerProjectOverride,
  type McpServerProjectOverrides,
  type McpServerVariable,
  resolveMcpServerAvailability,
  type ThreadToolOverrides,
  type McpServerThreadOverride,
} from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import type {
  ProjectSettingsOverrides,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const decodeMcpServerName = Schema.decodeOption(McpServerName);
const RESERVED_NAMES: ReadonlySet<string> = new Set(["t3-code", "t3-code-direct"]);

export interface McpServerVariableDraft {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  readonly valueRedacted: boolean;
  readonly originalName?: string;
}

export interface McpServerDraft {
  readonly name: string;
  readonly enabled: boolean;
  readonly onDemand?: boolean;
  readonly settingsUrl: string;
  readonly transportType: "http" | "stdio";
  readonly url: string;
  readonly headers: ReadonlyArray<McpServerVariableDraft>;
  readonly oauthEnabled: boolean;
  readonly oauthClientId: string;
  readonly oauthClientSecret: string;
  readonly oauthClientSecretSensitive: boolean;
  readonly oauthClientSecretRedacted: boolean;
  readonly command: string;
  readonly argsText: string;
  readonly env: ReadonlyArray<McpServerVariableDraft>;
}

export type McpServerTarget =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly name: McpServerName };

export interface McpServerDraftIssues {
  readonly name?: string;
  readonly settingsUrl?: string;
  readonly url?: string;
  readonly command?: string;
  readonly oauthClientId?: string;
  readonly headers?: string;
  readonly env?: string;
}

export interface McpServerSettingsLink {
  readonly url: string;
  readonly label?: string;
  readonly source: "configured" | "local-memory";
}

/** Resolves an MCP server's dedicated settings or dashboard URL when configured or known locally. */
export function resolveMcpServerSettingsLink(
  name: string,
  config: McpServerConfig,
): McpServerSettingsLink | null {
  const configured = config.settingsUrl?.trim();
  if (configured && configured.length > 0) {
    return { url: configured, source: "configured" };
  }
  if (config.transport.type === "stdio") {
    const isLocalMemory = config.transport.args.some((arg) =>
      arg.replaceAll("\\", "/").endsWith("/local-memory/start.mjs"),
    );
    if (isLocalMemory) {
      if (name === "lobu" && config.transport.args.includes("lobu")) {
        return {
          url: "http://localhost:8787/",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- proper noun local service name
          label: "Lobu",
          source: "local-memory",
        };
      }
      if (name === "honcho" && config.transport.args.includes("honcho")) {
        return {
          url: "http://localhost:38940/docs",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- proper noun local service API docs label
          label: "Honcho API · Swagger UI",
          source: "local-memory",
        };
      }
    }
  }
  return null;
}

export interface ScopedMcpServerRow {
  readonly name: McpServerName;
  readonly config: McpServerConfig;
  readonly source: "environment" | "project" | "overridden";
  readonly overridesTransport: boolean;
  readonly inheritedEnabled?: boolean;
  readonly inheritedAvailability?: McpServerAvailabilityMode;
}

let nextDraftRowId = 1;

export function createMcpVariableDraft(
  overrides?: Partial<Omit<McpServerVariableDraft, "id">>,
): McpServerVariableDraft {
  const id = `mcp-var-${nextDraftRowId++}`;
  return {
    id,
    name: overrides?.name ?? "",
    value: overrides?.value ?? "",
    sensitive: overrides?.sensitive ?? false,
    valueRedacted: overrides?.valueRedacted ?? false,
    ...(overrides?.originalName === undefined ? {} : { originalName: overrides.originalName }),
  };
}

export function emptyMcpServerDraft(transportType: "http" | "stdio" = "http"): McpServerDraft {
  return {
    name: "",
    enabled: true,
    onDemand: false,
    settingsUrl: "",
    transportType,
    url: "",
    headers: [],
    oauthEnabled: false,
    oauthClientId: "",
    oauthClientSecret: "",
    oauthClientSecretSensitive: true,
    oauthClientSecretRedacted: false,
    command: "",
    argsText: "",
    env: [],
  };
}

function variableDraftsFrom(
  variables: ReadonlyArray<McpServerVariable>,
): ReadonlyArray<McpServerVariableDraft> {
  return variables.map((variable) =>
    createMcpVariableDraft({
      name: variable.name,
      value: variable.value,
      sensitive: variable.sensitive,
      valueRedacted: variable.valueRedacted === true,
      originalName: variable.name,
    }),
  );
}

export function draftFromMcpServer(name: McpServerName, config: McpServerConfig): McpServerDraft {
  if (config.transport.type === "http") {
    const oauth = config.transport.oauth;
    const secret = oauth?.clientSecret;
    return {
      name,
      enabled: config.enabled,
      onDemand: !config.enabled && config.onDemand === true,
      settingsUrl: config.settingsUrl ?? "",
      transportType: "http",
      url: config.transport.url,
      headers: variableDraftsFrom(config.transport.headers),
      oauthEnabled: oauth !== undefined,
      oauthClientId: oauth?.clientId ?? "",
      oauthClientSecret: secret?.value ?? "",
      oauthClientSecretSensitive: secret ? secret.sensitive : true,
      oauthClientSecretRedacted: secret?.valueRedacted === true,
      command: "",
      argsText: "",
      env: [],
    };
  }
  return {
    name,
    enabled: config.enabled,
    onDemand: !config.enabled && config.onDemand === true,
    settingsUrl: config.settingsUrl ?? "",
    transportType: "stdio",
    url: "",
    headers: [],
    oauthEnabled: false,
    oauthClientId: "",
    oauthClientSecret: "",
    oauthClientSecretSensitive: true,
    oauthClientSecretRedacted: false,
    command: config.transport.command,
    argsText: config.transport.args.join("\n"),
    env: variableDraftsFrom(config.transport.env),
  };
}

function parseArgsText(argsText: string): ReadonlyArray<string> {
  return argsText.split(/\r?\n/).filter((line) => line.length > 0);
}

function parseHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

function buildVariables(
  rows: ReadonlyArray<McpServerVariableDraft>,
  input: {
    readonly serverName: McpServerName;
    readonly originalServerName: McpServerName | null;
    readonly caseInsensitiveDuplicates: boolean;
    readonly resolve: M;
  },
): Result.Result<ReadonlyArray<McpServerVariable>, string> {
  const out: McpServerVariable[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    const hasValue = row.value.length > 0 || row.valueRedacted;
    if (name.length === 0 && !hasValue) continue;
    if (name.length === 0) {
      return Result.fail(input.resolve(msg("Every variable needs a name.")));
    }
    const dedupeKey = input.caseInsensitiveDuplicates ? name.toLowerCase() : name;
    if (seen.has(dedupeKey)) {
      return Result.fail(input.resolve(msg`Duplicate name: ${{ name }}.`));
    }
    seen.add(dedupeKey);
    const keepRedacted = row.sensitive && row.valueRedacted && row.value.length === 0;
    const renamed =
      keepRedacted &&
      input.originalServerName !== null &&
      row.originalName !== undefined &&
      (input.originalServerName !== input.serverName || row.originalName !== name);
    out.push({
      name,
      value: keepRedacted ? "" : row.value,
      sensitive: row.sensitive,
      ...(keepRedacted ? { valueRedacted: true } : {}),
      ...(renamed && input.originalServerName !== null && row.originalName !== undefined
        ? { storedAs: { server: input.originalServerName, variable: row.originalName } }
        : {}),
    });
  }
  return Result.succeed(out);
}

export function mcpServerFromDraft(
  draft: McpServerDraft,
  existingNames: ReadonlySet<string>,
  target: McpServerTarget,
  resolve: M = mSource,
): Result.Result<
  { readonly name: McpServerName; readonly config: McpServerConfig },
  McpServerDraftIssues
> {
  const trimmedName = draft.name.trim();
  const decodedName = Option.getOrNull(decodeMcpServerName(trimmedName));
  let nameIssue: string | undefined;
  if (trimmedName.length === 0) {
    nameIssue = resolve(msg("Enter a server name."));
  } else if (RESERVED_NAMES.has(trimmedName)) {
    nameIssue = resolve(msg`${{ name: trimmedName }} is reserved for T3 Code.`);
  } else if (decodedName === null) {
    nameIssue = resolve(
      msg(
        "Use lowercase letters, digits, hyphens, or underscores, starting with a letter (max 48 characters).",
      ),
    );
  } else if (
    existingNames.has(decodedName) &&
    (target.mode === "add" || target.name !== decodedName)
  ) {
    nameIssue = resolve(msg("An MCP server with this name already exists."));
  }

  const originalServerName = target.mode === "edit" ? target.name : null;
  const trimmedSettingsUrl = draft.settingsUrl.trim();
  const validSettingsUrl =
    trimmedSettingsUrl.length === 0 ? null : parseHttpUrl(trimmedSettingsUrl);
  const settingsUrlIssue =
    trimmedSettingsUrl.length > 0 && validSettingsUrl === null
      ? resolve(msg("Enter a valid http:// or https:// URL."))
      : undefined;

  if (draft.transportType === "http") {
    const trimmedUrl = draft.url.trim();
    const validUrl = parseHttpUrl(trimmedUrl);
    let urlIssue: string | undefined;
    if (trimmedUrl.length === 0) {
      urlIssue = resolve(msg("Enter the server URL."));
    } else if (validUrl === null) {
      urlIssue = resolve(msg("Enter a valid http:// or https:// URL."));
    }

    const headersResult = buildVariables(draft.headers, {
      serverName: decodedName ?? McpServerName.make("placeholder"),
      originalServerName,
      caseInsensitiveDuplicates: true,
      resolve,
    });

    const wantsOAuth = draft.oauthEnabled;
    const trimmedClientId = draft.oauthClientId.trim();
    let oauthClientIdIssue: string | undefined;
    if (wantsOAuth && trimmedClientId.length === 0) {
      oauthClientIdIssue = resolve(msg("Enter the OAuth client ID."));
    }

    if (
      decodedName === null ||
      nameIssue !== undefined ||
      settingsUrlIssue !== undefined ||
      validUrl === null ||
      urlIssue !== undefined ||
      Result.isFailure(headersResult) ||
      oauthClientIdIssue !== undefined
    ) {
      return Result.fail({
        ...(nameIssue === undefined ? {} : { name: nameIssue }),
        ...(settingsUrlIssue === undefined ? {} : { settingsUrl: settingsUrlIssue }),
        ...(urlIssue === undefined ? {} : { url: urlIssue }),
        ...(Result.isFailure(headersResult) ? { headers: headersResult.failure } : {}),
        ...(oauthClientIdIssue === undefined ? {} : { oauthClientId: oauthClientIdIssue }),
      });
    }

    let oauth: McpServerOAuth | undefined;
    if (wantsOAuth) {
      const keepRedactedSecret =
        draft.oauthClientSecretSensitive &&
        draft.oauthClientSecretRedacted &&
        draft.oauthClientSecret.length === 0;
      const hasClientSecret = draft.oauthClientSecret.length > 0 || keepRedactedSecret;
      const renamedOAuth =
        keepRedactedSecret && originalServerName !== null && originalServerName !== decodedName;
      oauth = {
        clientId: trimmedClientId,
        ...(hasClientSecret
          ? {
              clientSecret: {
                value: keepRedactedSecret ? "" : draft.oauthClientSecret,
                sensitive: draft.oauthClientSecretSensitive,
                ...(keepRedactedSecret ? { valueRedacted: true } : {}),
                ...(renamedOAuth && originalServerName !== null
                  ? { storedAs: { server: originalServerName } }
                  : {}),
              },
            }
          : {}),
      };
    }

    const availability = mcpServerAvailabilityFields(resolveMcpServerAvailability(draft));
    return Result.succeed({
      name: decodedName,
      config: {
        ...availability,
        ...(validSettingsUrl === null ? {} : { settingsUrl: validSettingsUrl }),
        transport: {
          type: "http",
          url: validUrl,
          headers: [...headersResult.success],
          ...(oauth === undefined ? {} : { oauth }),
        },
      },
    });
  }

  const trimmedCommand = draft.command.trim();
  const commandIssue =
    trimmedCommand.length === 0 ? resolve(msg("Enter the command to run.")) : undefined;
  const envResult = buildVariables(draft.env, {
    serverName: decodedName ?? McpServerName.make("placeholder"),
    originalServerName,
    caseInsensitiveDuplicates: false,
    resolve,
  });

  if (
    decodedName === null ||
    nameIssue !== undefined ||
    settingsUrlIssue !== undefined ||
    commandIssue !== undefined ||
    Result.isFailure(envResult)
  ) {
    return Result.fail({
      ...(nameIssue === undefined ? {} : { name: nameIssue }),
      ...(settingsUrlIssue === undefined ? {} : { settingsUrl: settingsUrlIssue }),
      ...(commandIssue === undefined ? {} : { command: commandIssue }),
      ...(Result.isFailure(envResult) ? { env: envResult.failure } : {}),
    });
  }

  const availability = mcpServerAvailabilityFields(resolveMcpServerAvailability(draft));
  return Result.succeed({
    name: decodedName,
    config: {
      ...availability,
      ...(validSettingsUrl === null ? {} : { settingsUrl: validSettingsUrl }),
      transport: {
        type: "stdio",
        command: trimmedCommand,
        args: [...parseArgsText(draft.argsText)],
        env: [...envResult.success],
      },
    },
  });
}

export function listScopedMcpServers(
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
): ReadonlyArray<ScopedMcpServerRow> {
  const envServers = settings.mcpServers;
  if (projectId === null) {
    return (Object.entries(envServers) as Array<[McpServerName, McpServerConfig]>)
      .map(([name, config]): ScopedMcpServerRow => ({
        name,
        config,
        source: "environment",
        overridesTransport: false,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  const projectOverrides = settings.projectSettingsOverrides[projectId]?.mcpServers ?? {};
  const names = new Set<McpServerName>([
    ...(Object.keys(envServers) as McpServerName[]),
    ...(Object.keys(projectOverrides) as McpServerName[]),
  ]);

  const rows: ScopedMcpServerRow[] = [];
  for (const name of names) {
    const inherited = Object.hasOwn(envServers, name) ? envServers[name] : undefined;
    const override = Object.hasOwn(projectOverrides, name) ? projectOverrides[name] : undefined;
    if (inherited !== undefined && override === undefined) {
      rows.push({
        name,
        config: inherited,
        source: "environment",
        overridesTransport: false,
        inheritedEnabled: inherited.enabled,
        inheritedAvailability: resolveMcpServerAvailability(inherited),
      });
    } else if (inherited !== undefined && override !== undefined) {
      const settingsUrl = override.settingsUrl ?? inherited.settingsUrl;
      const availability = mcpServerAvailabilityFields(resolveMcpServerAvailability(override));
      rows.push({
        name,
        config: {
          ...availability,
          ...(settingsUrl === undefined ? {} : { settingsUrl }),
          transport: override.transport ?? inherited.transport,
        },
        source: "overridden",
        overridesTransport: override.transport !== undefined,
        inheritedEnabled: inherited.enabled,
        inheritedAvailability: resolveMcpServerAvailability(inherited),
      });
    } else if (override?.transport !== undefined) {
      const availability = mcpServerAvailabilityFields(resolveMcpServerAvailability(override));
      rows.push({
        name,
        config: {
          ...availability,
          ...(override.settingsUrl === undefined ? {} : { settingsUrl: override.settingsUrl }),
          transport: override.transport,
        },
        source: "project",
        overridesTransport: true,
      });
    }
  }
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

export function buildEnvironmentMcpServerSavePatch(
  entry: { readonly name: McpServerName; readonly config: McpServerConfig },
  originalName?: McpServerName,
): ServerSettingsPatch {
  return {
    mcpServers: {
      ...(originalName !== undefined && originalName !== entry.name
        ? { [originalName]: null }
        : {}),
      [entry.name]: entry.config,
    },
  };
}

export function buildEnvironmentMcpServerRemovePatch(name: McpServerName): ServerSettingsPatch {
  return { mcpServers: { [name]: null } };
}

export function buildEnvironmentMcpServerAvailabilityPatch(
  name: McpServerName,
  existing: McpServerConfig,
  availability: McpServerAvailabilityMode,
): ServerSettingsPatch {
  const { onDemand: _omitOnDemand, ...rest } = existing;
  return { mcpServers: { [name]: { ...rest, ...mcpServerAvailabilityFields(availability) } } };
}

export function buildEnvironmentMcpServerTogglePatch(
  name: McpServerName,
  existing: McpServerConfig,
  enabled: boolean,
): ServerSettingsPatch {
  return buildEnvironmentMcpServerAvailabilityPatch(name, existing, enabled ? "always" : "off");
}

function buildProjectMcpOverridesPatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  nextMcpServers: Record<string, McpServerProjectOverride>,
): ServerSettingsPatch {
  const current = settings.projectSettingsOverrides[projectId];
  const { mcpServers: _omit, ...rest } = current ?? {};
  const hasMcp = Object.keys(nextMcpServers).length > 0;
  const nextEntry: ProjectSettingsOverrides | null =
    Object.keys(rest).length === 0 && !hasMcp
      ? null
      : {
          ...rest,
          ...(hasMcp ? { mcpServers: nextMcpServers as McpServerProjectOverrides } : {}),
        };
  return {
    projectSettingsOverrides: {
      [projectId]: nextEntry,
    },
  };
}

export function buildProjectMcpServerAvailabilityPatch(
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">,
  projectId: ProjectId,
  name: McpServerName,
  availability: McpServerAvailabilityMode,
): ServerSettingsPatch {
  const inherited = Object.hasOwn(settings.mcpServers, name)
    ? settings.mcpServers[name]
    : undefined;
  const current: Record<string, McpServerProjectOverride> = {
    ...settings.projectSettingsOverrides[projectId]?.mcpServers,
  };
  const existingOverride = current[name];
  const fields = mcpServerAvailabilityFields(availability);
  if (existingOverride?.transport !== undefined || existingOverride?.settingsUrl !== undefined) {
    const { onDemand: _omitOnDemand, ...rest } = existingOverride;
    current[name] = { ...rest, ...fields };
  } else if (inherited !== undefined && resolveMcpServerAvailability(inherited) === availability) {
    delete current[name];
  } else {
    current[name] = fields;
  }
  return buildProjectMcpOverridesPatch(settings, projectId, current);
}

export function buildProjectMcpServerTogglePatch(
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">,
  projectId: ProjectId,
  name: McpServerName,
  enabled: boolean,
): ServerSettingsPatch {
  return buildProjectMcpServerAvailabilityPatch(
    settings,
    projectId,
    name,
    enabled ? "always" : "off",
  );
}

export function buildProjectMcpServerSavePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  entry: { readonly name: McpServerName; readonly config: McpServerConfig },
  originalName?: McpServerName,
): ServerSettingsPatch {
  const current: Record<string, McpServerProjectOverride> = {
    ...settings.projectSettingsOverrides[projectId]?.mcpServers,
  };
  if (originalName !== undefined && originalName !== entry.name) {
    delete current[originalName];
  }
  current[entry.name] = {
    ...mcpServerAvailabilityFields(resolveMcpServerAvailability(entry.config)),
    ...(entry.config.settingsUrl === undefined ? {} : { settingsUrl: entry.config.settingsUrl }),
    transport: entry.config.transport,
  };
  return buildProjectMcpOverridesPatch(settings, projectId, current);
}

export function buildProjectMcpServerRemovePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  name: McpServerName,
): ServerSettingsPatch {
  const current: Record<string, McpServerProjectOverride> = {
    ...settings.projectSettingsOverrides[projectId]?.mcpServers,
  };
  delete current[name];
  return buildProjectMcpOverridesPatch(settings, projectId, current);
}

/** This project's OpenWA access, stored as a project MCP override. Never an environment server. */
export const PROJECT_OPENWA_MCP_SERVER_NAME = McpServerName.make("openwa");
const AUTHORIZATION_HEADER = "Authorization";

export interface ProjectOpenWaConnection {
  readonly url: string;
  readonly keyStored: boolean;
}

export interface ProjectOpenWaIssues {
  readonly url?: string;
  readonly key?: string;
}

function storedProjectOpenWa(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
): { readonly url: string; readonly storedKey: McpServerVariable | undefined } | null {
  const transport =
    settings.projectSettingsOverrides[projectId]?.mcpServers?.[PROJECT_OPENWA_MCP_SERVER_NAME]
      ?.transport;
  if (transport?.type !== "http") return null;
  const header = transport.headers.find(
    (entry) => entry.name.toLowerCase() === AUTHORIZATION_HEADER.toLowerCase(),
  );
  // Agents can save the key as a plain, non-sensitive header; its visible value is stored too.
  const stored = header?.valueRedacted === true || (header?.value.trim().length ?? 0) > 0;
  return { url: transport.url, storedKey: stored ? header : undefined };
}

export function readProjectOpenWaConnection(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
): ProjectOpenWaConnection | null {
  const stored = storedProjectOpenWa(settings, projectId);
  return stored === null ? null : { url: stored.url, keyStored: stored.storedKey !== undefined };
}

/** Saving the key needs both existing scopes and an unlocked project MCP path. */
export function projectOpenWaCanEdit(input: {
  readonly connected: boolean;
  readonly canWriteSettings: boolean;
  readonly canManageProviders: boolean;
  readonly managedPolicy: Pick<ManagedPolicySummary, "lockedSettings"> | undefined;
}): boolean {
  return (
    input.connected &&
    input.canWriteSettings &&
    input.canManageProviders &&
    !isManagedSettingPath(input.managedPolicy, "mcpServers") &&
    !isManagedSettingPath(input.managedPolicy, `mcpServers.${PROJECT_OPENWA_MCP_SERVER_NAME}`)
  );
}

/** An empty key keeps the stored secret; a new connection needs one. */
export function buildProjectOpenWaSavePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  input: { readonly url: string; readonly key: string },
  resolve: M = mSource,
): Result.Result<ServerSettingsPatch, ProjectOpenWaIssues> {
  const url = parseHttpUrl(input.url);
  const urlIssue =
    url !== null
      ? undefined
      : input.url.trim().length === 0
        ? resolve(msg("Enter the server URL."))
        : resolve(msg("Enter a valid http:// or https:// URL."));

  const storedKey = storedProjectOpenWa(settings, projectId)?.storedKey;
  const key = input.key.trim();
  const token = key.replace(/^bearer(?:\s+|$)/i, "").trim();
  let header: McpServerVariable | null = null;
  if (key.length === 0 && storedKey !== undefined) {
    header =
      storedKey.valueRedacted === true
        ? {
            name: AUTHORIZATION_HEADER,
            value: "",
            sensitive: true,
            valueRedacted: true,
            // The secret store keys a header by name; a renamed header must point at the old one.
            ...(storedKey.name === AUTHORIZATION_HEADER
              ? {}
              : { storedAs: { server: PROJECT_OPENWA_MCP_SERVER_NAME, variable: storedKey.name } }),
          }
        : // A key saved as a plain header moves into the secret store on this save.
          { name: AUTHORIZATION_HEADER, value: storedKey.value, sensitive: true };
  } else if (token.length > 0) {
    header = { name: AUTHORIZATION_HEADER, value: `Bearer ${token}`, sensitive: true };
  }

  if (url === null || header === null) {
    return Result.fail({
      ...(urlIssue === undefined ? {} : { url: urlIssue }),
      ...(header === null ? { key: resolve(msg("Enter the OpenWA access key.")) } : {}),
    });
  }
  return Result.succeed(
    buildProjectMcpServerSavePatch(settings, projectId, {
      name: PROJECT_OPENWA_MCP_SERVER_NAME,
      config: { enabled: true, transport: { type: "http", url, headers: [header] } },
    }),
  );
}

export interface ThreadMcpChoice {
  readonly title: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly change: {
    readonly kind: "server";
    readonly name: McpServerName;
    readonly value: McpServerThreadOverride | undefined;
  };
}

export interface ThreadMcpRow {
  readonly title: string;
  readonly choices: readonly ThreadMcpChoice[];
}

export interface ThreadSkillChoice {
  readonly title: string;
  readonly selected: boolean;
  readonly name: string;
  readonly value: boolean | undefined;
}

export interface ThreadSkillRow {
  readonly title: string;
  readonly choices: readonly ThreadSkillChoice[];
}

const GORTEX_SERVER_NAME = McpServerName.make("gortex");

export function threadMcpRows(
  config: ServerConfig | undefined,
  thread: {
    readonly projectId: ProjectId;
    readonly toolOverrides?: ThreadToolOverrides | undefined;
    readonly gortexEnabled?: boolean | undefined;
  },
  m: M = mSource,
): ThreadMcpRow[] {
  if (!config) return [];
  const labels = { always: m(msg("Always")), "on-demand": m(msg("On demand")), off: m(msg("Off")) };
  const servers = listScopedMcpServers(config.settings, thread.projectId);
  const overrides = thread.toolOverrides?.mcpServers;
  const rows: ThreadMcpRow[] = servers.map(({ name, config: server }) => {
    const value = overrides && Object.hasOwn(overrides, name) ? overrides[name] : undefined;
    const inherited = labels[resolveMcpServerAvailability(server)];
    const choices = ([undefined, true, "on-demand", false] as const).map(
      (mode): ThreadMcpChoice => ({
        title:
          mode === undefined
            ? m(msg("Default")) + " (" + inherited + ")"
            : labels[mode === true ? "always" : mode === false ? "off" : mode],
        selected: value === mode,
        change: { kind: "server", name, value: mode },
      }),
    );
    return { title: name + " · " + choices.find((choice) => choice.selected)?.title, choices };
  });
  const capabilities = config.environment.capabilities;
  const hasExplicitGortex = overrides !== undefined && Object.hasOwn(overrides, GORTEX_SERVER_NAME);
  if (capabilities.threadGortex && !servers.some(({ name }) => name === GORTEX_SERVER_NAME)) {
    const legacyOn = !hasExplicitGortex && thread.gortexEnabled === true;
    const effectiveValue: McpServerThreadOverride | undefined = hasExplicitGortex
      ? overrides[GORTEX_SERVER_NAME]
      : legacyOn
        ? true
        : undefined;
    const available = capabilities.gortexAvailable === true;
    const defaultLabel =
      m(msg("Default")) + " (" + (available ? labels.off : m(msg("Not installed"))) + ")";
    const choices = ([undefined, true, "on-demand", false] as const).map(
      (mode): ThreadMcpChoice => {
        const disabled =
          !available && (mode === true || mode === "on-demand") && effectiveValue !== mode;
        const targetValue = mode === undefined && legacyOn ? false : mode;
        return {
          title:
            mode === undefined
              ? defaultLabel
              : labels[mode === true ? "always" : mode === false ? "off" : mode],
          selected: effectiveValue === mode,
          ...(disabled ? { disabled: true } : {}),
          change: { kind: "server", name: GORTEX_SERVER_NAME, value: targetValue },
        };
      },
    );
    const activeTitle = choices.find((choice) => choice.selected)?.title ?? defaultLabel;
    rows.unshift({
      title: m(msg("Gortex code map")) + " · " + activeTitle,
      choices,
    });
  }
  return rows;
}

export function changeThreadMcpServer(
  current: ThreadToolOverrides | undefined,
  change: ThreadMcpChoice["change"],
): ThreadToolOverrides {
  const mcpServers = { ...current?.mcpServers };
  if (change.value === undefined) delete mcpServers[change.name];
  else mcpServers[change.name] = change.value;
  return { ...current, mcpServers };
}

export function threadSkillRows(
  config: ServerConfig | undefined,
  thread: {
    readonly projectId: ProjectId;
    readonly toolOverrides?: ThreadToolOverrides | undefined;
  },
  skills: ReadonlyArray<Pick<AgentToolsSkill, "name" | "settingsEnabled" | "enabled">>,
  m: M = mSource,
): ThreadSkillRow[] {
  if (!config) return [];
  if (!config.settings.skillsEnabled) {
    return [{ title: m(msg("Skills are turned off in Settings")), choices: [] }];
  }
  const overrides = thread.toolOverrides?.skills;
  const onLabel = m(msg({ context: "thread skill enabled" })`On`);
  const offLabel = m(msg({ context: "thread skill disabled" })`Off`);
  return [...skills]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((skill) => {
      const matchKey = overrides
        ? Object.keys(overrides).find((key) => key.toLowerCase() === skill.name.toLowerCase())
        : undefined;
      const value = matchKey === undefined ? undefined : overrides?.[matchKey];
      const inherited = skill.settingsEnabled ? onLabel : offLabel;
      const choices: ThreadSkillChoice[] = ([undefined, true, false] as const).map((mode) => ({
        title:
          mode === undefined
            ? m(msg("Default")) + " (" + inherited + ")"
            : mode
              ? onLabel
              : offLabel,
        selected: value === mode,
        name: skill.name,
        value: mode,
      }));
      const selected = choices.find((choice) => choice.selected)?.title ?? choices[0]!.title;
      return { title: skill.name + " · " + selected, choices };
    });
}

export function changeThreadSkill(
  current: ThreadToolOverrides | undefined,
  name: string,
  value: boolean | undefined,
): ThreadToolOverrides {
  const skills: Record<string, boolean> = {};
  const lowered = name.toLowerCase();
  for (const [key, entry] of Object.entries(current?.skills ?? {})) {
    if (key.toLowerCase() !== lowered) skills[key] = entry;
  }
  if (value !== undefined) skills[name] = value;
  return { ...current, skills };
}
