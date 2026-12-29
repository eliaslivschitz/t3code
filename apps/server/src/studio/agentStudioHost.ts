import type { StudioHost } from "@t3tools/client-runtime/studio/host";
import type { ToStudio } from "@t3tools/client-runtime/studio/protocol";
import { openStudioSession } from "@t3tools/client-runtime/studio/session";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { ScheduledTaskListResult } from "@t3tools/contracts/scheduledTask";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { Canvases } from "@t3tools/shared/studioCanvases";
import { openStudioAgent } from "@t3tools/sound-studio/agent";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { AgentStudioError } from "./AgentStudio.ts";

/** What this computer says at one moment. */
export interface StudioNow {
  readonly environment: ExecutionEnvironmentDescriptor;
  readonly managedPolicy?: ManagedPolicySummary;
  /** Without secrets, the way a client gets them. */
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly threads: ReadonlyArray<{
    readonly id: ThreadId;
    readonly projectId: OrchestrationProjectShell["id"];
    readonly title: string;
    readonly updatedAt: string;
  }>;
  readonly tasks: ScheduledTaskListResult;
  readonly canvases: Canvases;
}

type Host = StudioHost["server"];
type Runs<Command> =
  NonNullable<Command> extends AtomCommand<
    { readonly environmentId: never; readonly input: infer Input },
    infer A,
    unknown
  >
    ? (input: Input) => Effect.Effect<A, AgentStudioError>
    : never;
type Answers<K extends keyof Host> =
  NonNullable<Host[K]> extends (
    target: never,
  ) => Atom.Atom<AsyncResult.AsyncResult<infer A, unknown>>
    ? Effect.Effect<A, AgentStudioError>
    : never;

/** What the canvases need of the services here. An answer is asked for only where a canvas shows it. */
export interface StudioServices {
  readonly skills: Answers<"skillList">;
  readonly signIns: Answers<"mcpOAuthStatus">;
  readonly agentServers: Answers<"agentMcpServers">;
  readonly memory: Answers<"memoryDiagnostics">;
  readonly workflows: Answers<"workflowsLive">;
  readonly watchdog: Answers<"stallWatchdogStatus">;
  readonly updateSettings: Runs<Host["updateSettings"]>;
  readonly bindKeys: Runs<Host["upsertKeybinding"]>;
  readonly freeKeys: Runs<Host["removeKeybinding"]>;
  readonly saveTask: Runs<Host["upsertScheduledTask"]>;
  readonly switchTask: Runs<Host["setScheduledTaskEnabled"]>;
  readonly deleteTask: Runs<Host["deleteScheduledTask"]>;
  readonly saveCanvases: Runs<NonNullable<StudioHost["canvases"]>["put"]>;
}

const runs = <Input, A>(
  label: string,
  run: (input: Input) => Effect.Effect<A, AgentStudioError>,
) => ({
  label: `studio:${label}`,
  run: (_registry: AtomRegistry.AtomRegistry, { input }: { readonly input: Input }) => run(input),
});
/** For what only makes sense in front of a screen. The side of the agent never asks for it. */
const onScreen = {
  label: "studio:on-screen",
  run: () => Effect.die(new Error("This part of the studio needs a screen")),
};
const nothing = () => Atom.make(AsyncResult.initial<never, never>());

/** The studio of this computer without a screen, on what `now` says. */
export async function openAgentStudio(now: StudioNow, services: StudioServices) {
  const registry = AtomRegistry.make(),
    nowAtom = Atom.keepAlive(Atom.make(now)),
    { environmentId } = now.environment,
    of = <A>(select: (now: StudioNow) => A) => {
      const atom = Atom.make((get) => select(get(nowAtom)));
      return () => atom;
    },
    asks = <A>(answer: Effect.Effect<A, AgentStudioError>) => {
      const atom = Atom.make(answer);
      return () => atom;
    },
    settings = of((now) => now.settings),
    host: StudioHost = {
      registry,
      catalog: { retryNow: onScreen },
      presentations: {
        presentationsAtom: of(
          (now) =>
            new Map([
              [
                environmentId,
                {
                  entry: { target: { label: now.environment.label } },
                  connection: { phase: "connected" as const },
                  serverConfig: now,
                },
              ],
            ]),
        )(),
      },
      session: {
        // This is the server itself. Who may save what is decided by the tool.
        sessionStateAtom: of(() =>
          AsyncResult.success({
            authenticated: true,
            permissions: AuthEnvironmentScope.literals,
          }),
        ),
        preparedConnectionValueAtom: of(() => Option.none()),
      },
      server: {
        settingsValueAtom: settings,
        providersValueAtom: of((now) => now.providers),
        scheduledTasksLive: of((now) => AsyncResult.success(now.tasks)),
        workflowsLive: asks(services.workflows),
        skillList: asks(services.skills),
        mcpOAuthStatus: asks(services.signIns),
        agentMcpServers: asks(services.agentServers),
        memoryDiagnostics: asks(services.memory),
        stallWatchdogStatus: asks(services.watchdog),
        updateSettings: runs("update-settings", services.updateSettings),
        upsertKeybinding: runs("bind-keys", services.bindKeys),
        removeKeybinding: runs("free-keys", services.freeKeys),
        upsertScheduledTask: runs("save-task", services.saveTask),
        setScheduledTaskEnabled: runs("switch-task", services.switchTask),
        deleteScheduledTask: runs("delete-task", services.deleteTask),
        lifecycleHookRuns: nothing,
        lifecycleHooksCancelRun: onScreen,
        runScheduledTaskNow: onScreen,
        scheduledTaskWebhookDeliveries: nothing,
      },
      magicComposer: { runs: nothing, assess: onScreen, backtest: onScreen, history: onScreen },
      // The apps of the owner carry a saved rule on to the other computers.
      magicComposerSync: { machinesAtom: of(() => [])(), saveTargets: () => [environmentId] },
      cameraTakes: { takes: nothing },
      canvases: {
        canvases: of((now) => AsyncResult.success(now.canvases)),
        put: runs("save-canvases", services.saveCanvases),
      },
      projects: {
        projectsAtom: of((now) => now.projects.map((project) => ({ ...project, environmentId })))(),
      },
      threads: {
        threadShellsAtom: of((now) =>
          now.threads.map((thread) => ({ ...thread, environmentId, archivedAt: null })),
        )(),
      },
      preferredEnvironment: () => environmentId,
      open: () => undefined,
      sound: "none",
    };
  let hear: ((message: ToStudio) => void) | undefined;
  const session = openStudioSession(host, (message) => hear?.(message)),
    close = () => {
      session.close();
      registry.dispose();
    };
  try {
    return {
      agent: await openStudioAgent({
        send: session.receive,
        hear: (on) => {
          hear = on;
        },
      }),
      /** What is saved now. A save works on this, so it has to be the newest. */
      set: (next: StudioNow) => registry.set(nowAtom, next),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
