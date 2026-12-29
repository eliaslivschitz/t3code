import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget, type NetworkStatus } from "../connection/model.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  ShellSyncError,
} from "./environmentShells.ts";
import { createEnvironmentShellSummaryAtom } from "./shell.ts";
import {
  createWorkspaceConnectionAtoms,
  deriveHomeEmptyState,
  leftOutEnvironmentIds,
  projectWorkspaceState,
  workspaceConnectionStatusPresentation,
  type WorkspaceEnvironment,
} from "./workspace.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makePresentation(
  environmentId: EnvironmentId,
  phase: EnvironmentPresentation["connection"]["phase"],
  options?: {
    readonly alwaysOn?: boolean;
    readonly error?: string | null;
    readonly awaitingApproval?: true;
  },
): EnvironmentPresentation {
  return {
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: environmentId,
        httpBaseUrl: "https://example.test",
        wsBaseUrl: "wss://example.test",
      }),
      enabled: true,
      profile: Option.none(),
    },
    connection: {
      phase,
      error: options?.error ?? null,
      traceId: null,
      ...(options?.awaitingApproval ? { awaitingApproval: true } : {}),
    },
    serverConfig:
      options?.alwaysOn === undefined
        ? null
        : ({ environment: { alwaysOn: options.alwaysOn } } as unknown as ServerConfig),
    refusedRouteIds: [],
  };
}

function emptyLiveShell(): EnvironmentShellState {
  return {
    ...EMPTY_SHELL_STATE,
    status: "live",
    generation: 1,
    snapshot: Option.some({
      snapshotSequence: 1,
      projects: [],
      threads: [],
      archivedThreads: [],
    } as unknown as NonNullable<Option.Option.Value<EnvironmentShellState["snapshot"]>>),
  };
}

function makeWorkspaceHarness(input: {
  readonly presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentation>;
  readonly shells: ReadonlyMap<EnvironmentId, EnvironmentShellState>;
}) {
  const presentationByEnv = new Map(
    [...input.presentations.entries()].map(([id, value]) => [
      id,
      Atom.make<EnvironmentPresentation | null>(value),
    ]),
  );
  const shellByEnv = new Map(
    [...input.shells.entries()].map(([id, value]) => [id, Atom.make<EnvironmentShellState>(value)]),
  );
  const catalog = Atom.make<EnvironmentCatalogState>({
    isReady: true,
    entries: new Map([...input.presentations.entries()].map(([id, value]) => [id, value.entry])),
  });
  const network = Atom.make<NetworkStatus>("online");
  const connections = createWorkspaceConnectionAtoms({
    catalogValueAtom: catalog,
    networkStatusValueAtom: network,
    presentationAtom: (id) => presentationByEnv.get(id)!,
  });
  const connectionPhaseAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(presentationByEnv.get(id)!)?.connection.phase),
  );
  const shellSummaryAtom = createEnvironmentShellSummaryAtom({
    catalogValueAtom: catalog,
    shellStateValueAtom: (id) => shellByEnv.get(id)!,
    leftOutEnvironmentIdsAtom: connections.leftOutEnvironmentIdsAtom,
    connectionPhaseAtom,
  });
  const workspaceAtom = Atom.make((get) =>
    projectWorkspaceState({
      isReady: get(connections.isReadyAtom),
      networkStatus: get(network),
      environments: get(connections.environmentsAtom),
      shellSummary: get(shellSummaryAtom),
    }),
  );
  return { presentationByEnv, shellByEnv, workspaceAtom };
}

describe("multi-environment workspace initial shell loading", () => {
  it("keeps Home in loading while env A is empty and eligible env B has no initial snapshot", () => {
    const h = makeWorkspaceHarness({
      presentations: new Map([
        [ENV_A, makePresentation(ENV_A, "connected")],
        [ENV_B, makePresentation(ENV_B, "connected")],
      ]),
      shells: new Map([
        [ENV_A, emptyLiveShell()],
        [ENV_B, { ...EMPTY_SHELL_STATE, status: "synchronizing" }],
      ]),
    });

    const registry = AtomRegistry.make();
    try {
      // Env A loaded empty, env B is connected and still fetching its first snapshot -> keep loading.
      const pending = registry.get(h.workspaceAtom);
      expect(pending.hasLoadedShellSnapshot).toBe(true);
      expect(pending.hasPendingInitialShellSnapshot).toBe(true);
      expect(deriveHomeEmptyState(pending, 0)).toMatchObject({
        title: "Loading threads",
        loading: true,
      });

      // If env B is alwaysOn: false and not connected, it is left out and must not block Home.
      registry.set(
        h.presentationByEnv.get(ENV_B)!,
        makePresentation(ENV_B, "reconnecting", { alwaysOn: false }),
      );
      const leftOut = registry.get(h.workspaceAtom);
      expect(leftOut.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(leftOut, 0)).toMatchObject({
        title: "No projects found",
        loading: false,
      });
      expect(workspaceConnectionStatusPresentation(leftOut)).toBeNull();

      // So is one that is away, whatever its host reports.
      registry.set(h.presentationByEnv.get(ENV_B)!, makePresentation(ENV_B, "away"));
      const away = registry.get(h.workspaceAtom);
      expect(away.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(away, 0)).toMatchObject({ title: "No projects found" });
      expect(workspaceConnectionStatusPresentation(away)).toBeNull();

      // Once that alwaysOn: false env B connects, Home waits for its first snapshot.
      registry.set(
        h.presentationByEnv.get(ENV_B)!,
        makePresentation(ENV_B, "connected", { alwaysOn: false }),
      );
      const connectedAlwaysOff = registry.get(h.workspaceAtom);
      expect(connectedAlwaysOff.hasPendingInitialShellSnapshot).toBe(true);
      expect(deriveHomeEmptyState(connectedAlwaysOff, 0)).toMatchObject({
        title: "Loading threads",
        loading: true,
      });

      // Once env B delivers its initial snapshot (also empty), Home shows "No projects found".
      registry.set(h.shellByEnv.get(ENV_B)!, emptyLiveShell());
      const settled = registry.get(h.workspaceAtom);
      expect(settled.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(settled, 0)).toMatchObject({
        title: "No projects found",
        loading: false,
      });
      expect(workspaceConnectionStatusPresentation(settled)).toBeNull();
    } finally {
      registry.dispose();
    }
  });

  it("does not hold Home in loading when a second env is reconnecting, awaiting approval, blocked, or offline, and surfaces its status", () => {
    const h = makeWorkspaceHarness({
      presentations: new Map([
        [ENV_A, makePresentation(ENV_A, "connected")],
        [ENV_B, makePresentation(ENV_B, "reconnecting", { error: "Connection timed out." })],
      ]),
      shells: new Map([
        [ENV_A, emptyLiveShell()],
        [ENV_B, EMPTY_SHELL_STATE],
      ]),
    });

    const registry = AtomRegistry.make();
    try {
      // Backoff / reconnecting second env: Home must not stay on "Loading threads" and must surface status.
      const reconnecting = registry.get(h.workspaceAtom);
      expect(reconnecting.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(reconnecting, 0)).toMatchObject({
        title: "No projects found",
        loading: false,
      });
      expect(workspaceConnectionStatusPresentation(reconnecting)).toMatchObject({
        label: "Reconnecting to env-b",
        showsProgress: false,
      });

      // Awaiting approval (even on an alwaysOn: false host): does not hold Home loading, surfaces status.
      registry.set(
        h.presentationByEnv.get(ENV_B)!,
        makePresentation(ENV_B, "reconnecting", {
          alwaysOn: false,
          awaitingApproval: true,
          error: "Approve this device on the host.",
        }),
      );
      const awaiting = registry.get(h.workspaceAtom);
      expect(awaiting.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(awaiting, 0)).toMatchObject({
        title: "No projects found",
        loading: false,
      });
      expect(workspaceConnectionStatusPresentation(awaiting)).toMatchObject({
        label: "Reconnecting to env-b",
        showsProgress: false,
      });

      // Blocked / error second env: does not hold Home loading, surfaces its connection error.
      registry.set(
        h.presentationByEnv.get(ENV_B)!,
        makePresentation(ENV_B, "error", { error: "Authentication rejected." }),
      );
      const blocked = registry.get(h.workspaceAtom);
      expect(blocked.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(blocked, 0)).toMatchObject({
        title: "No projects found",
        loading: false,
      });
      expect(workspaceConnectionStatusPresentation(blocked)).toMatchObject({
        label: "Authentication rejected.",
        showsProgress: false,
      });

      // Offline second env: does not hold Home loading.
      registry.set(h.presentationByEnv.get(ENV_B)!, makePresentation(ENV_B, "offline"));
      const offline = registry.get(h.workspaceAtom);
      expect(offline.hasPendingInitialShellSnapshot).toBe(false);
      expect(deriveHomeEmptyState(offline, 0)).toMatchObject({
        title: "No projects found",
        loading: false,
      });
    } finally {
      registry.dispose();
    }
  });

  it("reports the only machine as not connected while it is away, without loading", () => {
    const h = makeWorkspaceHarness({
      presentations: new Map([[ENV_A, makePresentation(ENV_A, "away")]]),
      shells: new Map([[ENV_A, { ...emptyLiveShell(), status: "synchronizing" }]]),
    });
    const registry = AtomRegistry.make();
    try {
      expect(workspaceConnectionStatusPresentation(registry.get(h.workspaceAtom))).toEqual({
        label: "Not connected",
        showsProgress: false,
      });
      registry.set(h.shellByEnv.get(ENV_A)!, { ...EMPTY_SHELL_STATE, status: "synchronizing" });
      expect(deriveHomeEmptyState(registry.get(h.workspaceAtom), 0).loading).toBe(false);
    } finally {
      registry.dispose();
    }
  });

  it("surfaces shellSnapshotError on Home and header when a connected env's first shell snapshot fails", () => {
    const h = makeWorkspaceHarness({
      presentations: new Map([[ENV_A, makePresentation(ENV_A, "connected")]]),
      shells: new Map([
        [
          ENV_A,
          {
            ...EMPTY_SHELL_STATE,
            status: "empty",
            error: Option.some(new ShellSyncError({ cause: new Error("shell stream failed") })),
          },
        ],
      ]),
    });

    const registry = AtomRegistry.make();
    try {
      const failed = registry.get(h.workspaceAtom);
      expect(failed.hasReadyEnvironment).toBe(true);
      expect(failed.hasLoadedShellSnapshot).toBe(false);
      expect(failed.shellSnapshotError).toBe("Could not synchronize environment data.");
      expect(deriveHomeEmptyState(failed, 0)).toMatchObject({
        title: "Environment unavailable",
        detail: "Could not synchronize environment data.",
        loading: false,
      });
      expect(workspaceConnectionStatusPresentation(failed)).toEqual({
        label: "Could not synchronize environment data.",
        showsProgress: false,
      });

      // Once a usable snapshot exists, a background refresh error does not trigger the error header.
      registry.set(h.shellByEnv.get(ENV_A)!, {
        ...emptyLiveShell(),
        status: "cached",
        error: Option.some(new ShellSyncError({ cause: new Error("shell stream failed") })),
      });
      const cachedWithError = registry.get(h.workspaceAtom);
      expect(cachedWithError.hasLoadedShellSnapshot).toBe(true);
      expect(workspaceConnectionStatusPresentation(cachedWithError)).toBeNull();
    } finally {
      registry.dispose();
    }
  });
});

function machine(id: string, overrides: Partial<WorkspaceEnvironment>): WorkspaceEnvironment {
  return {
    environmentId: id as EnvironmentId,
    environmentLabel: id,
    displayUrl: id,
    isRelayManaged: false,
    isEnabled: true,
    isPinned: false,
    connectionState: "connecting",
    connectionError: null,
    connectionErrorTraceId: null,
    ...overrides,
  };
}

describe("leftOutEnvironmentIds", () => {
  const laptop = machine("laptop", { isExpectedOffline: true });

  it("leaves out an expected-offline machine next to one that can connect", () => {
    expect(
      leftOutEnvironmentIds([laptop, machine("server", { connectionState: "connected" })]),
    ).toEqual(new Set([laptop.environmentId]));
  });

  it("keeps an expected-offline machine when the other one awaits approval", () => {
    const pending = machine("server", { connectionState: "reconnecting", awaitingApproval: true });
    expect(leftOutEnvironmentIds([laptop, pending])).toEqual(new Set());
  });
});
