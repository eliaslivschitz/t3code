import { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { canvasKey, type Canvases } from "@t3tools/shared/studioCanvases";
import type { StudioAnswer, StudioEdit, StudioStep } from "@t3tools/sound-studio/agent";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ContinuityMemory from "../continuityMemory/ContinuityMemoryService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Keybindings from "../keybindings.ts";
import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import * as McpServerOAuth from "../mcp/McpServerOAuth.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SkillLibrary from "../skills/SkillLibrary.ts";
import * as StallWatchdog from "../stallWatchdog/StallWatchdog.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as StudioCanvases from "./StudioCanvases.ts";

/** Why it cannot be done, with what is possible instead. Written for an agent. */
export class AgentStudioError extends Schema.TaggedError<AgentStudioError>()("AgentStudioError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export interface AgentStudioEdit extends Omit<StudioEdit, "save"> {
  /** Saves it on top of what is saved by then, by the same rules as a save on the page. */
  readonly save: Effect.Effect<Awaited<ReturnType<StudioEdit["save"]>>, AgentStudioError>;
}

/**
 * The canvases of the studio for an agent, which has no screen. Everything they say comes from
 * the page's own code, which runs here on what this server knows. That code is loaded when the
 * first agent asks.
 */
export class AgentStudio extends Context.Service<
  AgentStudio,
  {
    readonly list: (feature?: string) => Effect.Effect<StudioAnswer, AgentStudioError>;
    readonly read: (input: {
      readonly feature: string;
      readonly canvas?: string | undefined;
      readonly cards?: readonly string[] | undefined;
    }) => Effect.Effect<StudioAnswer, AgentStudioError>;
    /** Does the steps on a canvas and tells what they would change. Nothing is saved by it. */
    readonly edit: (input: {
      readonly feature: string;
      readonly canvas?: string | undefined;
      readonly steps: readonly StudioStep[];
    }) => Effect.Effect<AgentStudioEdit, AgentStudioError, Scope.Scope>;
  }
>()("t3/studio/AgentStudio") {}

const refused = (cause: unknown) =>
  new AgentStudioError({
    message: cause instanceof Error ? cause.message : "The studio could not answer.",
    cause,
  });
const decodeCanvases = Schema.decodeUnknownEffect(Schema.Array(StudioCanvas));
/** The page's code says `undefined` for what is not there, and a tool cannot send that. */
const asJson = (answer: StudioAnswer) => JSON.parse(JSON.stringify(answer)) as StudioAnswer;
const promised = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: refused });

const make = Effect.gen(function* () {
  const context = yield* Effect.context<never>();
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const keybindings = yield* Keybindings.Keybindings;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const tasks = yield* ScheduledTasks.ScheduledTaskService;
  const skills = yield* SkillLibrary.SkillLibrary;
  const memory = yield* ContinuityMemory.ContinuityMemoryService;
  const watchdog = yield* StallWatchdog.StallWatchdog;
  const workflows = yield* Workflows.Workflows;
  const canvases = yield* StudioCanvases.StudioCanvases;
  const signIns = yield* Effect.serviceOption(McpServerOAuth.McpServerOAuth);
  const agentServers = yield* Effect.serviceOption(AgentMcpServers.AgentMcpServers);

  const shown = (value: Effect.Success<typeof settings.getSettings>) =>
    ServerSettings.redactServerSettingsForClient(value, { secretReferences: true });
  const now = Effect.all(
    {
      environment: environment.getDescriptor,
      settings: Effect.map(settings.getSettings, shown),
      providers: Effect.zipWith(
        providers.getProviders,
        mcpSessions.startupFailures,
        McpProviderSessions.withStartupFailures,
      ),
      keybindings: Effect.map(keybindings.getSnapshot, (state) => state.keybindings),
      projects: projects.listShells(),
      threads: Effect.map(threads.listProjectThreads({ includeSubagents: true }), (list) =>
        list.map(({ id, projectId, title, updatedAt }) => ({
          id,
          projectId,
          title,
          updatedAt: DateTime.formatIso(updatedAt),
        })),
      ),
      tasks: tasks.list(),
      canvases: Stream.runHead(canvases.changes).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.map(
          (event): Canvases => new Map(event.canvases.map((canvas) => [canvasKey(canvas), canvas])),
        ),
      ),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map((found) => ({
      ...found,
      ...(policy.summary ? { managedPolicy: policy.summary } : {}),
    })),
    Effect.mapError(refused),
  );
  // The studio runs these by itself, outside the fiber of a call.
  const here = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError(refused), Effect.provideContext(context));
  const services = {
    skills: here(skills.list),
    signIns: here(
      Option.match(signIns, {
        onNone: () => Effect.succeed({ servers: [] }),
        onSome: (service) => service.listStatuses({}),
      }),
    ),
    agentServers: here(
      Option.match(agentServers, {
        onNone: () => Effect.succeed({ servers: [] }),
        onSome: (service) => service.list,
      }),
    ),
    memory: here(memory.diagnostics()),
    workflows: here(
      Stream.runHead(Workflows.wholeLists(workflows.watch)).pipe(Effect.flatMap(Effect.fromOption)),
    ),
    watchdog: here(watchdog.status),
    updateSettings: ({
      patch,
    }: {
      readonly patch: Parameters<typeof settings.updateSettings>[0];
    }) => here(Effect.map(settings.updateSettings(patch), shown)),
    bindKeys: (rule: Parameters<typeof keybindings.upsertKeybindingRule>[0]) =>
      here(keybindings.upsertKeybindingRule(rule)),
    freeKeys: (rule: Parameters<typeof keybindings.removeKeybindingRule>[0]) =>
      here(keybindings.removeKeybindingRule(rule)),
    saveTask: (input: Parameters<typeof tasks.upsert>[0]) =>
      here(
        tasks.upsert(
          input.requireExisting ? input : { ...input, createdBy: "agent", creationSource: "mcp" },
        ),
      ),
    switchTask: (input: Parameters<typeof tasks.setEnabled>[0]) => here(tasks.setEnabled(input)),
    deleteTask: (input: Parameters<typeof tasks.delete>[0]) => here(tasks.delete(input)),
    saveCanvases: (input: { readonly canvases: unknown }) =>
      here(Effect.flatMap(decodeCanvases(input.canvases), canvases.put)),
  };

  const open = Effect.acquireRelease(
    Effect.gen(function* () {
      const current = yield* now;
      const { openAgentStudio } = yield* promised(() => import("./agentStudioHost.ts"));
      return yield* promised(() => openAgentStudio(current, services));
    }),
    (studio) => Effect.sync(studio.close),
  );

  const list: AgentStudio["Service"]["list"] = Effect.fn("AgentStudio.list")(function* (feature) {
    const { agent } = yield* open;
    return asJson(yield* promised(() => agent.list(feature)));
  }, Effect.scoped);

  const read: AgentStudio["Service"]["read"] = Effect.fn("AgentStudio.read")(function* (input) {
    const { agent } = yield* open;
    return asJson(yield* promised(() => agent.read(input.feature, input.canvas, input.cards)));
  }, Effect.scoped);

  const edit: AgentStudio["Service"]["edit"] = Effect.fn("AgentStudio.edit")(function* (input) {
    const studio = yield* open;
    const done = yield* promised(() => studio.agent.edit(input.feature, input.canvas, input.steps));
    return {
      ...done,
      save: Effect.gen(function* () {
        studio.set(yield* now);
        return yield* promised(() => done.save());
      }).pipe(Effect.uninterruptible, Effect.withSpan("AgentStudio.save")),
    };
  });

  return AgentStudio.of({ list, read, edit });
});

export const layer = Layer.effect(AgentStudio, make);
