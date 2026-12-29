import {
  McpServerAvailabilityMode,
  resolveMcpServerAvailability,
  type McpServerConfig,
} from "@t3tools/contracts/agentTools";
import { AuthProvidersManageScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import type { ContinuityMemoryDiagnostics } from "@t3tools/contracts/rpc";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { buildEnvironmentMcpServerAvailabilityPatch } from "../mcpServers.ts";
import { applyChanges } from "./changes.ts";
import { Changes, follow, patchSettings, Paths, settingsOf, valueOf } from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import { StudioError, type OpHandlers, type StudioCall, type TopicHandlers } from "./host.ts";
import type { StudioMemoryOps, StudioMemoryPlace, StudioMemoryTopics } from "./memoryProtocol.ts";

const SERVICES = ["honcho", "lobu"] as const;
const isMode = Schema.is(McpServerAvailabilityMode);

// Neither of these two ever answers an address, a header or a key.
/** How each service is used. */
const modesOf = ({ mcpServers }: ServerSettings): StudioValues =>
  Object.fromEntries(
    SERVICES.map((name) => {
      const server = mcpServers[name];
      return [`memory.${name}`, server ? resolveMcpServerAvailability(server) : null];
    }),
  );
function placeOf(server: McpServerConfig | undefined): StudioMemoryPlace | null {
  if (!server) return null;
  if (server.transport.type === "stdio") return "program";
  try {
    return isLocalLoopbackHost(new URL(server.transport.url).hostname) ? "inside" : "outside";
  } catch {
    return "outside";
  }
}
function checkPaths(paths: readonly string[]) {
  const closed = paths.find((path) => !SERVICES.some((name) => path === `memory.${name}`));
  if (closed !== undefined)
    throw new StudioError("unsupported", `The studio does not open ${closed}`);
}

async function saveMemory(call: StudioCall, changes: readonly StudioChange[]) {
  checkPaths(changes.map((change) => change.path));
  const settings = await settingsOf(call),
    now = modesOf(settings),
    merged = applyChanges(now, changes);
  if (merged.conflicts) throw new StudioError("conflict", "Someone changed this meanwhile", now);
  const patches = SERVICES.flatMap((name) => {
    const next = merged.values[`memory.${name}`],
      server = settings.mcpServers[name];
    if (next === now[`memory.${name}`]) return [];
    if (!server || !isMode(next))
      throw new StudioError("failed", `${name} cannot be switched to ${String(next)}`);
    return [buildEnvironmentMcpServerAvailabilityPatch(name, server, next).mcpServers];
  });
  if (!patches.length) return now;
  return modesOf(await patchSettings(call, { mcpServers: Object.assign({}, ...patches) }));
}

const diagnostics = ({ host, environmentId }: Pick<StudioCall, "host" | "environmentId">) =>
  host.server.memoryDiagnostics({ environmentId, input: {} });

type Copies = ContinuityMemoryDiagnostics["backends"]["honcho"];
const copiesOf = ({ pending, done, failed }: Copies) => ({
  waiting: pending,
  arrived: done,
  failed,
});
/** The facts themselves, the details of an event and raw errors all quote what a person wrote. */
const stateOf = ({ activeCount, backends, recentEvents }: ContinuityMemoryDiagnostics) => ({
  facts: activeCount,
  copies: { honcho: copiesOf(backends.honcho), lobu: copiesOf(backends.lobu) },
  events: recentEvents.map(
    ({ id, at, kind, status, durationMs, itemCount, failedBackends, model }) => ({
      id,
      at,
      kind,
      status,
      durationMs,
      itemCount,
      failedBackends,
      model,
    }),
  ),
});

export const memoryOps: OpHandlers<StudioMemoryOps> = {
  "memory.save": { input: Changes, run: (call, { changes }) => saveMemory(call, changes) },
  "memory.refresh": {
    input: Schema.Null,
    run: async (call) => {
      call.host.registry.refresh(diagnostics(call));
      return null;
    },
  },
};

export const memoryTopics: TopicHandlers<StudioMemoryTopics> = {
  memory: {
    input: Paths,
    watch: ({ host, environmentId }, { paths }, emit) => {
      checkPaths(paths);
      return follow(host, host.server.settingsValueAtom(environmentId), emit, (settings) => {
        if (!settings) return null;
        const modes = modesOf(settings);
        return Object.fromEntries(paths.map((path) => [path, modes[path] ?? null]));
      });
    },
  },
  "memory.places": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(
        host,
        host.server.settingsValueAtom(environmentId),
        emit,
        (settings) =>
          settings && {
            honcho: placeOf(settings.mcpServers.honcho),
            lobu: placeOf(settings.mcpServers.lobu),
          },
      ),
  },
  "memory.state": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(
        host,
        Atom.make((get) => {
          const session = valueOf(get(host.session.sessionStateAtom(environmentId)));
          // Asking without the permission would only bring a refusal, every time.
          return session !== null && sessionGrantsScope(session, AuthProvidersManageScope)
            ? get(diagnostics({ host, environmentId }))
            : null;
        }),
        emit,
        (asked) => {
          const found = asked && valueOf(asked);
          return found && stateOf(found);
        },
      ),
  },
};
