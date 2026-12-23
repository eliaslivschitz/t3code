import { assert, describe, it } from "@effect/vitest";
import {
  DecisionEngineError,
  EnvironmentId,
  type MagicComposerAssessInput,
  type ServerProvider,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  type MagicComposerRotationEntry,
  type ManagedPolicyDocument,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as BeadsService from "../beads/BeadsService.ts";
import { ContinuityMemoryService } from "../continuityMemory/ContinuityMemoryService.ts";
import { MagicComposerAgent } from "./agent.ts";
import * as MagicComposer from "./MagicComposer.ts";
import {
  buildExecOptions,
  buildRoutePlan,
  publicRouteChoices,
  rankExecModels,
  readRouteAnswers,
  type ExecOption,
  type RouteProject,
} from "./routing.ts";

const CLINIC = ProjectId.make("proj-clinic");
const T3 = ProjectId.make("proj-t3");
const CLINIC_THREAD = ThreadId.make("thread-clinic-booking");
const T3_THREAD = ThreadId.make("thread-t3-composer");
const ENV = EnvironmentId.make("env-local");

const BUG_PROMPT =
  "While booking I noticed the T3 composer drops my draft when I switch threads, please look into it.";

const ROTATION: ReadonlyArray<MagicComposerRotationEntry> = [
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-5-5",
    note: "Planning and debugging.",
    effort: "high",
  },
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-haiku-5-5",
    note: "Small quick fixes.",
    effort: null,
  },
];

const shell = (input: {
  id: ThreadId;
  projectId: ProjectId;
  title: string;
  preview?: string;
  subagent?: boolean;
}) => ({
  id: input.id,
  projectId: input.projectId,
  title: input.title,
  createdBy: "user",
  forkedFrom: null,
  archivedAt: null,
  deletedAt: null,
  settledAt: null,
  settledOverride: null,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  lineage: {
    parentThreadId: null,
    relationshipToParent: input.subagent === true ? "subagent" : null,
    rootThreadId: input.id,
  },
  latestVisibleMessage:
    input.preview === undefined
      ? null
      : { id: "m1", role: "user", text: input.preview, updatedAt: DateTime.makeUnsafe(0) },
  updatedAt: DateTime.makeUnsafe(0),
});

const SHELLS = [
  shell({ id: CLINIC_THREAD, projectId: CLINIC, title: "Booking calendar", preview: "Add slots" }),
  shell({ id: ThreadId.make("sub"), projectId: CLINIC, title: "Subagent work", subagent: true }),
  shell({ id: T3_THREAD, projectId: T3, title: "Composer drafts" }),
];

const OPENINGS: Record<string, string> = {
  [CLINIC_THREAD]: "Add Saturday morning booking slots to the clinic calendar for the new doctor.",
  [T3_THREAD]: BUG_PROMPT,
};

const effortModel = (slug: string, name: string) => ({
  slug,
  name,
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "effort",
        label: "Effort",
        type: "select",
        options: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
          { id: "ultra", label: "Ultra" },
        ],
      },
    ],
  },
});

function makeTestLayer(options: {
  readonly enabled?: boolean;
  readonly newThreadEnabled?: boolean;
  readonly answer: ((request: DecisionEngineDecideInput) => DecisionEngineDecideResult) | null;
  readonly requests?: DecisionEngineDecideInput[];
  readonly modelRotation?: ReadonlyArray<MagicComposerRotationEntry>;
  readonly magicComposer?: Record<string, unknown>;
  readonly agent?: MagicComposerAgent["Service"];
  readonly recalls?: { count: number };
  readonly capture?: { dispatched: string[]; beads: Array<Record<string, unknown>> };
  readonly historyFiles?: Map<string, string>;
  readonly historyStateDir?: string;
  readonly policy?: ManagedPolicyDocument;
}) {
  const sent: Array<{ commandId: string; threadId: string; messageId: string; text: string }> = [];
  const settingsLayer = ServerSettings.layerTest({
    magicComposer: {
      enabled: options.enabled ?? true,
      newThreadEnabled: options.newThreadEnabled ?? true,
      autoConfidence: 0.85,
      systemProjectIds: [T3],
      modelRotation: options.modelRotation ?? ROTATION,
      allowedEfforts: ["low", "high"],
      ...options.magicComposer,
    },
  });
  const baseLayers = Layer.mergeAll(
    settingsLayer,
    ManagedPolicy.layerTest(options.policy),
    Layer.succeed(
      DecisionEngine.DecisionEngine,
      DecisionEngine.DecisionEngine.of({
        decide: (request) => {
          options.requests?.push(request);
          const answer = options.answer;
          return answer === null
            ? Effect.fail(
                new DecisionEngineError({
                  engine: "jev",
                  reason: "not_configured",
                  message: "Set the jev key in Settings -> Decision Engine",
                }),
              )
            : Effect.succeed(answer(request));
        },
      }),
    ),
    Layer.succeed(ProjectStore.ProjectStoreV2, {
      listShells: () =>
        Effect.succeed([
          { id: CLINIC, title: "allaclinic", workspaceRoot: "/repos/clinic" },
          { id: T3, title: "T3 Code", workspaceRoot: "/repos/t3code" },
        ]),
      getShell: () => Effect.succeedSome({} as never),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (threadId: ThreadId) =>
        Effect.succeed(SHELLS.find((candidate) => candidate.id === threadId) ?? null),
      getThreadRecords: (
        threadId: ThreadId,
        _kinds?: ReadonlyArray<string>,
        query?: { readonly messageIds?: ReadonlyArray<string> },
      ) => {
        if (query?.messageIds !== undefined) {
          return Effect.succeed({
            messages: sent
              .filter(
                (item) => item.threadId === threadId && query.messageIds?.includes(item.messageId),
              )
              .map((item) => ({ id: item.messageId, role: "user", text: item.text })),
            runs: [],
          });
        }
        return Effect.succeed({
          messages: [
            {
              role: "user",
              createdBy: "user",
              text: OPENINGS[threadId] ?? "",
              createdAt: DateTime.makeUnsafe(0),
            },
          ],
        });
      },
      getShellSnapshot: (input: { projectId: ProjectId }) =>
        Effect.succeed({
          threads: SHELLS.filter((candidate) => candidate.projectId === input.projectId),
        }),
      ...(options.capture === undefined
        ? {}
        : {
            dispatch: (command: {
              readonly type: string;
              readonly commandId: string;
              readonly threadId: string;
              readonly messageId: string;
              readonly text: string;
            }) => {
              if (command.type === "message.dispatch") {
                sent.push({
                  commandId: command.commandId,
                  threadId: command.threadId,
                  messageId: command.messageId,
                  text: command.text,
                });
                options.capture?.dispatched.push(command.text);
              }
              return Effect.succeed({ sequence: 1, storedEvents: [] });
            },
          }),
    } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
    Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([
        {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: "claudeAgent",
          auth: { status: "authenticated" },
          displayName: "Claude",
          enabled: true,
          installed: true,
          status: "ready",
          models: [
            effortModel("claude-opus-5-5", "Opus 5.5"),
            effortModel("claude-haiku-5-5", "Haiku 5.5"),
          ],
        },
      ]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    Layer.mergeAll(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(ENV),
        getDescriptor: Effect.die(new Error("Unused in Magic Composer unit tests")),
      }),
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(ENV),
      }),
      Layer.succeed(CommandReceiptStore.CommandReceiptStoreV2, {
        insertIfAbsent: () => Effect.succeed(true),
        upsert: () => Effect.void,
        getByCommandId: (commandId: string) => {
          const hit = sent.find((item) => item.commandId === commandId);
          return hit === undefined || options.capture === undefined
            ? Effect.succeedNone
            : Effect.succeedSome({
                commandId,
                threadId: hit.threadId,
                commandType: "message.dispatch",
                acceptedAt: DateTime.makeUnsafe(0),
                resultSequence: 1,
                status: "accepted",
                error: null,
              });
        },
        getProjectByCommandId: () => Effect.succeedNone,
      } as unknown as CommandReceiptStore.CommandReceiptStoreV2["Service"]),
      Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
        launch: (input: { readonly commandId: string; readonly projectId: string }) =>
          Effect.fail(
            new ThreadLaunchService.ThreadLaunchError({
              operation: "create-thread",
              commandId: input.commandId as never,
              projectId: input.projectId as never,
              cause: "Magic Composer tests do not launch threads",
            }),
          ),
        checkWorktreeBase: () => Effect.void,
        isNonGitProject: () => Effect.succeed(false),
      } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
      Layer.succeed(ServerRuntimeStartup.ServerRuntimeStartup, {
        awaitCommandReady: Effect.void,
        markHttpListening: Effect.void,
        enqueueCommand: <A, E>(effect: Effect.Effect<A, E>) => effect,
      } as unknown as ServerRuntimeStartup.ServerRuntimeStartup["Service"]),
      Path.layer,
      Layer.succeed(FileSystem.FileSystem, {
        exists: () => Effect.succeed(false),
        makeDirectory: () => Effect.void,
        readFileString: (filePath: string) => {
          const hit = options.historyFiles?.get(filePath.replaceAll("\\", "/"));
          return hit === undefined ? Effect.fail("ENOENT") : Effect.succeed(hit);
        },
        writeFileString: (filePath: string, content: string) =>
          Effect.sync(() => {
            options.historyFiles?.set(filePath.replaceAll("\\", "/"), content);
          }),
        rename: (oldPath: string, newPath: string) =>
          Effect.sync(() => {
            if (options.historyFiles === undefined) return;
            const from = oldPath.replaceAll("\\", "/");
            const to = newPath.replaceAll("\\", "/");
            const value = options.historyFiles.get(from);
            if (value !== undefined) {
              options.historyFiles.set(to, value);
              options.historyFiles.delete(from);
            }
          }),
      } as unknown as FileSystem.FileSystem),
      Layer.succeed(ServerConfig.ServerConfig, {
        stateDir: options.historyStateDir ?? "",
      } as ServerConfig.ServerConfig["Service"]),
      Layer.succeed(DocumentText.DocumentText, {
        ensure: () => Effect.undefined,
      }),
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
        getAvailable: (workspaceRoot: string) =>
          Effect.succeed({
            repositoryIdentity:
              workspaceRoot === "/repos/t3code"
                ? { canonicalKey: "github.com/pingdotgg/t3code", rootPath: workspaceRoot }
                : null,
            faviconPath: null,
            repositoryIdentityResolved: true,
          }),
      } as unknown as ProjectEnrichmentService.ProjectEnrichmentService["Service"]),
      Layer.succeed(GitVcsDriver.GitVcsDriver, {} as GitVcsDriver.GitVcsDriver["Service"]),
    ),
  );
  const withAgent =
    options.agent === undefined
      ? baseLayers
      : Layer.mergeAll(baseLayers, Layer.succeed(MagicComposerAgent, options.agent));
  const withMemory =
    options.recalls === undefined
      ? withAgent
      : Layer.mergeAll(
          withAgent,
          Layer.succeed(ContinuityMemoryService, {
            recallForRouting: () => {
              options.recalls!.count += 1;
              return Effect.succeed("private memory");
            },
          } as unknown as ContinuityMemoryService["Service"]),
        );
  const provided =
    options.capture === undefined
      ? withMemory
      : Layer.mergeAll(
          withMemory,
          Layer.succeed(BeadsService.BeadsService, {
            createMagicComposerTask: (input: Record<string, unknown>) => {
              options.capture?.beads.push(input);
              return Effect.succeed({ status: "created", issueId: "bd-1" });
            },
          } as unknown as BeadsService.BeadsService["Service"]),
        );
  return MagicComposer.layer.pipe(Layer.provide(provided), Layer.provideMerge(settingsLayer));
}

const choose = (choices: Record<string, string>, confidence: number) =>
  ((): DecisionEngineDecideResult => ({
    engine: "jev",
    model: "jev-test",
    ms: 5,
    answers: Object.fromEntries(
      Object.entries(choices).map(([key, choice]) => [
        key,
        { type: "choice" as const, choice, probabilities: { [choice]: confidence }, confidence },
      ]),
    ),
  })) as unknown as (request: DecisionEngineDecideInput) => DecisionEngineDecideResult;

const existing = (text: string) => ({
  text,
  target: { kind: "existing" as const, threadId: CLINIC_THREAD },
});

describe("rankExecModels", () => {
  const TASK = [{ id: "task-1", title: "t", text: "t" }];
  const exec = (model: string): ExecOption => ({
    label: model,
    note: "",
    selection: { instanceId: ProviderInstanceId.make("codex"), model },
  });
  const modelAnswer = (
    choice: string,
    probabilities: Record<string, number>,
  ): DecisionEngineDecideResult => ({
    engine: "gemini",
    model: "gemini-test",
    ms: 5,
    answers: { model_0: { type: "choice", choice, probabilities, confidence: 0.7 } },
  });
  const models = (ranking: ReturnType<typeof rankExecModels>) =>
    ranking.map((entry) => [entry.modelSelection.model, entry.probability]);

  it("leads with the engine's pick, then the best rated models up to the limit", () => {
    const four = ["a", "b", "c", "d"].map(exec);
    assert.deepStrictEqual(
      models(rankExecModels(TASK, four, modelAnswer("m1", { m0: 0.1, m1: 0.4, m2: 0.2, m3: 0.3 }))),
      [
        ["b", 0.4],
        ["d", 0.3],
        ["c", 0.2],
      ],
    );
    assert.deepStrictEqual(
      models(rankExecModels(TASK, four, modelAnswer("m1", { m0: 0, m1: 0.9 }))),
      [["b", 0.9]],
    );
    assert.deepStrictEqual(models(rankExecModels(TASK, four, modelAnswer("m2", { m2: 0 }))), [
      ["c", 0.7],
    ]);
    // The pick the plan applies leads even when another model's efforts sum higher.
    const efforts = [exec("x"), exec("x"), exec("y")];
    assert.deepStrictEqual(
      models(rankExecModels(TASK, efforts, modelAnswer("m2", { m0: 0.3, m1: 0.3, m2: 0.4 }))),
      [
        ["y", 0.4],
        ["x", 0.6],
      ],
    );
    assert.deepStrictEqual(
      models(rankExecModels(TASK, four, modelAnswer("m3", { m0: 0.6, m1: 0.4 }))),
      [
        ["d", 0.7],
        ["a", 0.6],
        ["b", 0.4],
      ],
    );
    // One rotation option asks no model question.
    const unasked = { ...modelAnswer("m0", {}), answers: {} };
    assert.deepStrictEqual(models(rankExecModels(TASK, [exec("solo")], unasked)), [["solo", 1]]);
    assert.deepStrictEqual(rankExecModels(TASK, four, unasked), []);
  });
});

describe("MagicComposer route choice limits", () => {
  it("omits only models with a known active exhausted usage window", () => {
    const provider = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: "claudeAgent",
      auth: { status: "authenticated" },
      enabled: true,
      installed: true,
      status: "ready",
      models: [
        effortModel("claude-opus-5-5", "Opus 5.5"),
        effortModel("claude-haiku-5-5", "Haiku 5.5"),
      ],
    } as unknown as ServerProvider;
    const unknown = buildExecOptions({
      rotation: ROTATION,
      providers: [provider],
      allowedEfforts: ["low", "high"],
      now: 1_000,
    });
    const exhausted = buildExecOptions({
      rotation: ROTATION,
      providers: [
        {
          ...provider,
          usageLimits: {
            checkedAt: "1970-01-01T00:00:00.000Z",
            windows: [{ id: "primary", usedPercent: 100 }],
          },
        } as unknown as ServerProvider,
      ],
      allowedEfforts: ["low", "high"],
      now: 1_000,
    });
    assert.strictEqual(unknown.length, 4);
    assert.strictEqual(exhausted.length, 0);

    const aliasedProvider = {
      ...provider,
      models: [{ ...effortModel("claude-opus-5-5", "Opus 5.5"), aliases: ["opus-current"] }],
    } as unknown as ServerProvider;
    const aliasRotation = [{ ...ROTATION[0]!, model: "opus-current" }];
    const aliasAvailable = buildExecOptions({
      rotation: aliasRotation,
      providers: [aliasedProvider],
      allowedEfforts: ["high"],
      now: 1_000,
    });
    const aliasExhausted = buildExecOptions({
      rotation: aliasRotation,
      providers: [
        {
          ...aliasedProvider,
          usageLimits: {
            checkedAt: "1970-01-01T00:00:00.000Z",
            windows: [{ id: "primary", usedPercent: 100, modelIds: ["claude-opus-5-5"] }],
          },
        } as unknown as ServerProvider,
      ],
      allowedEfforts: ["high"],
      now: 1_000,
    });
    assert.strictEqual(aliasAvailable.length, 1);
    assert.strictEqual(aliasExhausted.length, 0);
  });

  it("keeps 97, 98, and 120 thread inventories within Jev's 100-option limit", () => {
    for (const threadCount of [97, 98, 120]) {
      const projects: RouteProject[] = Array.from({ length: 3 }, (_, projectIndex) => {
        const projectSize = Math.ceil((threadCount - projectIndex) / 3);
        const id = ProjectId.make(`proj-${threadCount}-${projectIndex}`);
        return {
          id,
          title: `Project ${threadCount}-${projectIndex}`,
          isSystem: false,
          threads: Array.from({ length: projectSize }, (_, index) => ({
            id: ThreadId.make(`thread-${threadCount}-${projectIndex}-${index}`),
            title: `Thread ${index}`,
            preview: "",
          })),
        };
      });
      const plan = buildRoutePlan(
        "Review the project",
        [{ id: "task-1", title: "Review", text: "Review the project" }],
        {
          currentProjectId: projects[0]!.id,
          currentThread: null,
          projects,
          memory: "",
          instructions: "",
          projectInstructions: "",
          modelInstructions: "",
          execOptions: [],
        },
      );
      assert.isAtMost(plan.destinations.size, 100);
      assert.strictEqual(
        Object.keys(plan.request.questions.destination_0?.criteria ?? {}).length,
        plan.destinations.size,
      );
      assert.strictEqual(plan.destinations.size, 100);
    }
  });

  it("represents projects fairly when the shared route-choice budget is full", () => {
    const projects: RouteProject[] = Array.from({ length: 3 }, (_, projectIndex) => {
      const id = ProjectId.make(`proj-fair-${projectIndex}`);
      return {
        id,
        title: `Project ${projectIndex}`,
        isSystem: false,
        threads: Array.from({ length: 120 }, (_, index) => ({
          id: ThreadId.make(`thread-fair-${projectIndex}-${index}`),
          title: `Thread ${index}`,
          preview: "",
        })),
      };
    });
    const plan = buildRoutePlan(
      "Review the projects",
      [{ id: "task-1", title: "Review", text: "Review the projects" }],
      {
        currentProjectId: projects[0]!.id,
        currentThread: null,
        projects,
        memory: "",
        instructions: "",
        projectInstructions: "",
        modelInstructions: "",
        execOptions: [],
      },
    );
    const threadCounts = projects.map(
      (project) =>
        [...plan.destinations.values()].filter(
          (destination) =>
            destination._tag === "thread" &&
            project.threads.some((thread) => thread.id === destination.threadId),
        ).length,
    );
    assert.isAtMost(plan.destinations.size, 100);
    assert.strictEqual(
      threadCounts.reduce((total, count) => total + count, 0),
      97,
    );
    assert.isAtMost(Math.max(...threadCounts) - Math.min(...threadCounts), 1);
  });

  it("rejects model answer keys with non-canonical indices", () => {
    const task = { id: "task-1", title: "Review", text: "Review the project" };
    const projects = [
      { id: CLINIC, title: "Clinic", isSystem: false, threads: [] },
      { id: T3, title: "T3 Code", isSystem: true, threads: [] },
    ];
    const context = {
      currentProjectId: CLINIC,
      currentThread: null,
      projects,
      memory: "",
      instructions: "",
      projectInstructions: "",
      modelInstructions: "",
      execOptions: [
        {
          label: "opus",
          note: "",
          selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" },
        },
        {
          label: "haiku",
          note: "",
          selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "haiku" },
        },
      ],
    };
    const plan = buildRoutePlan(task.text, [task], context);
    const answer = choose({ destination_0: `new:${CLINIC}`, model_0: "m02" }, 0.95)(plan.request);
    assert.isNull(readRouteAnswers(plan, [task], context, answer));
  });

  it("describes destinations without a routing preference and can withhold every destination", () => {
    const task = { id: "task-1", title: "Review", text: "Review the project" };
    const context = {
      currentProjectId: CLINIC,
      currentThread: { id: CLINIC_THREAD, title: "Booking", preview: "" },
      projects: [{ id: CLINIC, title: "Clinic", isSystem: false, threads: [] }],
      memory: "",
      instructions: "",
      projectInstructions: "",
      modelInstructions: "",
      execOptions: [],
    };
    const plan = buildRoutePlan(task.text, [task], context);
    const encoded = JSON.stringify(plan.request.questions);
    assert.notInclude(encoded, "Keep it where it is unless");
    assert.notInclude(encoded, "Prefer here");
    const choices = publicRouteChoices(plan, choose({ destination_0: "here" }, 0.9)(plan.request));
    assert.ok(choices.some((choice) => choice.selected === "Here"));
    assert.notInclude(choices.map((choice) => choice.question).join(" "), task.text);
    const none = buildRoutePlan(task.text, [task], { ...context, allowedDestinations: [] });
    assert.strictEqual(none.destinations.size, 0);
    const forkOnly = buildRoutePlan(task.text, [task], {
      ...context,
      allowedDestinations: ["fork"],
    });
    assert.deepStrictEqual([...forkOnly.destinations.keys()], ["fork"]);
    const workspace = buildRoutePlan(task.text, [task], {
      ...context,
      includeWorkspaceChoice: true,
      execOptions: [
        {
          label: "opus",
          note: "",
          selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" },
        },
        {
          label: "haiku",
          note: "",
          selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "haiku" },
        },
      ],
    });
    assert.ok(workspace.request.questions.workspace_0);
    const routed = readRouteAnswers(
      workspace,
      [task],
      {
        ...context,
        includeWorkspaceChoice: true,
        execOptions: [
          {
            label: "opus",
            note: "",
            selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" },
          },
          {
            label: "haiku",
            note: "",
            selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "haiku" },
          },
        ],
      },
      choose(
        { destination_0: `new:${CLINIC}`, model_0: "m0", workspace_0: "worktree" },
        0.9,
      )(workspace.request),
    );
    assert.deepStrictEqual(routed?.tasks[0]?.workspaceStrategy, {
      type: "worktree",
      baseRef: "HEAD",
    });
  });
});
describe("MagicComposer.assess", () => {
  it.effect("uses one boundary decision and one route decision for a versioned user draft", () => {
    const requests: DecisionEngineDecideInput[] = [];
    const text = "תמשיך בתורים, תתקן את ההקלטה ב־T3 ותייצא את התורים לאקסל";
    const input: MagicComposerAssessInput = {
      text,
      target: { kind: "new", projectId: CLINIC },
      intent: {
        actionId: "action-1" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
        revision: 2,
        environmentId: ENV,
        source: "user",
      },
    };
    const caller = {
      _tag: "user" as const,
      sessionId: "session-test",
      environmentId: ENV,
      managesProviders: false,
      creationSource: "web" as const,
    };
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(input, caller);
      assert.strictEqual(requests.length, 2);
      assert.strictEqual(result.outcome, "propose");
      assert.strictEqual(result.autoApply, true);
      assert.deepStrictEqual(
        result.tasks?.map((task) => task.text),
        ["תמשיך בתורים, ", "תתקן את ההקלטה ב־T3 ", "ותייצא את התורים לאקסל"],
      );
      assert.deepStrictEqual(
        result.decisions?.map((decision) => decision.stage),
        ["boundaries", "route"],
      );
      assert.strictEqual(result.actionId, "action-1");
      assert.strictEqual(result.revision, 2);
      assert.strictEqual(result.environmentId, ENV);
      assert.ok(result.prepared);
      const validated = yield* composer.deliver(
        {
          operation: "validate",
          reference: result.prepared,
          taskIds: result.tasks!.map((task) => task.id),
        },
        caller,
      );
      assert.strictEqual(validated.status, "valid");
      assert.deepStrictEqual(
        validated.tasks.map((task) => task.environmentId),
        [ENV, ENV, ENV],
      );
      const repeated = yield* composer.assess(input, caller);
      assert.strictEqual(repeated.prepared?.preparedId, result.prepared.preparedId);
      assert.strictEqual(requests.length, 2);
      const changed = yield* Effect.exit(composer.assess({ ...input, text: `${text} ` }, caller));
      assert.strictEqual(changed._tag, "Failure");
      assert.strictEqual(requests.length, 2);
      const foreign = yield* composer.deliver(
        { operation: "status", reference: result.prepared },
        { ...caller, sessionId: "another-session" },
      );
      assert.strictEqual(foreign.status, "unavailable");
    }).pipe(
      Effect.provide(
        makeTestLayer({
          requests,
          answer: (request) => {
            const answers: Record<
              string,
              {
                type: "choice";
                choice: string;
                probabilities: Record<string, number>;
                confidence: number;
              }
            > = {};
            if (request.questions.gap_0 !== undefined) {
              for (const key of Object.keys(request.questions)) {
                if (!key.startsWith("gap_")) continue;
                const choice = key === "gap_1" || key === "gap_5" ? "independent" : "same";
                answers[key] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                };
              }
            } else {
              for (const [index, destination] of [CLINIC, T3, T3].entries()) {
                answers[`destination_${index}`] = {
                  type: "choice",
                  choice: `new:${destination}`,
                  probabilities: {},
                  confidence: 0.95,
                };
                answers[`model_${index}`] = {
                  type: "choice",
                  choice: index === 0 ? "m1" : "m0",
                  probabilities: {},
                  confidence: 0.95,
                };
              }
            }
            return { engine: "jev", model: "jev-test", ms: 5, answers };
          },
        }),
      ),
    );
  });

  it.effect("keeps explicit models on new tasks and reviews splits without a viable model", () => {
    const requests: DecisionEngineDecideInput[] = [];
    const text = "Fix the parser, add regression tests, and update the guide.";
    const selection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-haiku-5-5",
      options: [{ id: "effort", value: "low" }],
    };
    const intent = {
      actionId: "existing-explicit-model" as NonNullable<
        MagicComposerAssessInput["intent"]
      >["actionId"],
      revision: 1,
      environmentId: ENV,
      source: "user" as const,
      modelSelection: selection,
      effort: "low",
    };
    const unpinnedIntent = {
      actionId: "existing-unpinned" as typeof intent.actionId,
      revision: 2,
      environmentId: ENV,
      source: "user" as const,
    };
    const caller = {
      _tag: "user" as const,
      sessionId: "session-existing-model",
      environmentId: ENV,
      managesProviders: false,
      creationSource: "web" as const,
    };
    let newDestinationAvailable = false;
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const pinned = yield* composer.assess(
        { text, target: { kind: "existing", threadId: CLINIC_THREAD }, intent },
        caller,
      );
      assert.strictEqual(newDestinationAvailable, true);
      assert.deepStrictEqual(
        pinned.tasks?.map(({ destination }) => destination._tag),
        ["here", "thread", "new"],
      );
      assert.strictEqual(pinned.tasks?.[0]?.modelSelection, undefined);
      assert.strictEqual(pinned.tasks?.[1]?.modelSelection, undefined);
      assert.deepStrictEqual(pinned.tasks?.[2]?.modelSelection, selection);

      const unpinned = yield* composer.assess(
        {
          text,
          target: { kind: "existing", threadId: CLINIC_THREAD },
          intent: unpinnedIntent,
        },
        caller,
      );
      assert.strictEqual(newDestinationAvailable, false);
      assert.strictEqual(unpinned.outcome, "propose");
      assert.strictEqual(unpinned.needsConfirmation, true);
      assert.strictEqual(unpinned.autoApply, false);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          requests,
          modelRotation: [],
          answer: (request) => {
            const answers: Record<
              string,
              {
                type: "choice";
                choice: string;
                probabilities: Record<string, number>;
                confidence: number;
              }
            > = {};
            if (request.questions.gap_0 !== undefined) {
              for (const key of Object.keys(request.questions)) {
                if (!key.startsWith("gap_")) continue;
                const choice = key === "gap_2" || key === "gap_4" ? "independent" : "same";
                answers[key] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                };
              }
            } else {
              const third = request.questions.destination_2;
              newDestinationAvailable =
                third?.type === "choice" && Object.hasOwn(third.criteria, `new:${T3}`);
              for (const [index, choice] of [
                "here",
                `thread:${T3_THREAD}`,
                newDestinationAvailable ? `new:${T3}` : "here",
              ].entries()) {
                answers[`destination_${index}`] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                };
              }
            }
            return { engine: "jev", model: "jev-test", ms: 5, answers };
          },
        }),
      ),
    );
  });

  it.effect("re-assesses an expired uncommitted version with a fresh prepared reference", () => {
    const requests: DecisionEngineDecideInput[] = [];
    const input: MagicComposerAssessInput = {
      text: "Please prepare an updated clinic schedule for next week.",
      target: { kind: "new", projectId: CLINIC },
      intent: {
        actionId: "expiry-reassess" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
        revision: 1,
        environmentId: ENV,
        source: "user",
      },
    };
    const caller = {
      _tag: "user" as const,
      sessionId: "session-expiry",
      environmentId: ENV,
      managesProviders: false,
      creationSource: "web" as const,
    };
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const first = yield* composer.assess(input, caller);
      assert.ok(first.prepared);
      yield* TestClock.adjust("330 seconds");
      const second = yield* composer.assess(input, caller);
      assert.ok(second.prepared);
      assert.notStrictEqual(second.prepared.preparedId, first.prepared.preparedId);
      assert.strictEqual(requests.length, 4);
      const oldApproval = yield* composer.deliver(
        {
          operation: "validate",
          reference: first.prepared!,
          taskIds: first.tasks!.map(({ id }) => id),
        },
        caller,
      );
      assert.strictEqual(oldApproval.status, "unavailable");
      assert.strictEqual(oldApproval.reason, "not_prepared");
    }).pipe(
      Effect.provide(
        makeTestLayer({
          requests,
          answer: (request) => {
            const answers: Record<
              string,
              {
                type: "choice";
                choice: string;
                probabilities: Record<string, number>;
                confidence: number;
              }
            > = {};
            for (const key of Object.keys(request.questions)) {
              const choice = key.startsWith("gap_")
                ? "same"
                : key.startsWith("destination_")
                  ? `new:${T3}`
                  : key.startsWith("model_")
                    ? "m0"
                    : "same";
              answers[key] = {
                type: "choice",
                choice,
                probabilities: { [choice]: 0.95 },
                confidence: 0.95,
              };
            }
            return { engine: "jev", model: "jev-test", ms: 5, answers };
          },
        }),
      ),
    );
  });

  it.effect("reconciles delivery status during the bounded grace after plan expiry", () => {
    const input: MagicComposerAssessInput = {
      text: "Please prepare an updated clinic schedule for next week.",
      target: { kind: "new", projectId: CLINIC },
      intent: {
        actionId: "expiry-status" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
        revision: 1,
        environmentId: ENV,
        source: "user",
      },
    };
    const caller = {
      _tag: "user" as const,
      sessionId: "session-status",
      environmentId: ENV,
      managesProviders: false,
      creationSource: "web" as const,
    };
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const assessment = yield* composer.assess(input, caller);
      assert.ok(assessment.prepared);
      const taskIds = assessment.tasks!.map(({ id }) => id);
      const validated = yield* composer.deliver(
        { operation: "validate", reference: assessment.prepared, taskIds },
        caller,
      );
      assert.strictEqual(validated.status, "valid");
      const commit = yield* composer.deliver(
        { operation: "commit", reference: assessment.prepared, taskIds },
        caller,
      );
      assert.strictEqual(commit.status, "unavailable");
      yield* TestClock.adjust("330 seconds");
      const status = yield* composer.deliver(
        { operation: "status", reference: assessment.prepared },
        caller,
      );
      assert.strictEqual(status.status, "unavailable");
      assert.strictEqual(status.reason, undefined);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          answer: (request) => {
            const answers: Record<
              string,
              {
                type: "choice";
                choice: string;
                probabilities: Record<string, number>;
                confidence: number;
              }
            > = {};
            for (const key of Object.keys(request.questions)) {
              const choice = key.startsWith("gap_")
                ? "same"
                : key.startsWith("destination_")
                  ? `new:${T3}`
                  : key.startsWith("model_")
                    ? "m0"
                    : "same";
              answers[key] = {
                type: "choice",
                choice,
                probabilities: { [choice]: 0.95 },
                confidence: 0.95,
              };
            }
            return { engine: "jev", model: "jev-test", ms: 5, answers };
          },
        }),
      ),
    );
  });

  it.effect("assesses a one-word reply instead of treating it as a control skip", () => {
    const requests: DecisionEngineDecideInput[] = [];
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const skipped = yield* composer.assess(existing("/help"));
      assert.strictEqual(skipped.reason, "short_text");
      assert.strictEqual(requests.length, 0);
      const result = yield* composer.assess(existing("המשך"));
      assert.notStrictEqual(result.reason, "short_text");
      assert.strictEqual(requests.length, 1);
    }).pipe(
      Effect.provide(makeTestLayer({ requests, answer: choose({ destination_0: "here" }, 1) })),
    );
  });

  it.effect("keeps condition steps inside one task beside an independent request", () => {
    const requests: DecisionEngineDecideInput[] = [];
    let groupedRelation: "condition" | "result" = "condition";
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const assess = (actionId: string) =>
        composer.assess({
          text: "Fix, test and build if successful, then report quota.",
          target: { kind: "new", projectId: CLINIC },
          intent: {
            actionId: actionId as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
            revision: 1,
            environmentId: ENV,
            source: "user",
          },
        });
      const text = "Fix, test and build if successful, then report quota.";
      const result = yield* assess("dependent-action");
      assert.strictEqual(result.tasks?.map(({ text: taskText }) => taskText).join(""), text);
      assert.ok(result.tasks?.some((task) => task.relation === "condition"));
      assert.ok(result.tasks?.some((task) => (task.dependsOn?.length ?? 0) > 0));
      assert.strictEqual(result.confidence, 0.95);
      assert.strictEqual(result.needsConfirmation, true);
      assert.strictEqual(result.autoApply, false);

      groupedRelation = "result";
      const resultRelation = yield* assess("dependent-result-action");
      assert.ok(resultRelation.tasks?.some((task) => task.relation === "result"));
      assert.ok(resultRelation.tasks?.some((task) => (task.dependsOn?.length ?? 0) > 0));
      assert.strictEqual(
        resultRelation.tasks?.map(({ text: taskText }) => taskText).join(""),
        text,
      );
      assert.strictEqual(resultRelation.confidence, 0.95);
      assert.strictEqual(resultRelation.needsConfirmation, true);
      assert.strictEqual(resultRelation.autoApply, false);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          requests,
          answer: (request) => {
            const answers: Record<
              string,
              {
                type: "choice";
                choice: string;
                probabilities: Record<string, number>;
                confidence: number;
              }
            > = {};
            if (request.questions.gap_0 !== undefined) {
              for (const key of Object.keys(request.questions)) {
                if (!key.startsWith("gap_")) continue;
                const choice =
                  key === "gap_3" ? groupedRelation : key === "gap_5" ? "independent" : "same";
                answers[key] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                };
              }
            } else {
              for (const key of Object.keys(request.questions)) {
                const choice = key.startsWith("destination_")
                  ? key === "destination_0"
                    ? `new:${CLINIC}`
                    : `new:${T3}`
                  : key.startsWith("model_")
                    ? "m0"
                    : "same";
                answers[key] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                };
              }
            }
            return { engine: "jev", model: "jev-test", ms: 5, answers };
          },
        }),
      ),
    );
  });

  it.effect("offers only the current project and system projects, without subagents", () =>
    // T3 Code by its id here, by its repository, and on its own when nothing is picked.
    Effect.forEach([[T3], ["repository:github.com/pingdotgg/t3code"], []], (systemProjectIds) => {
      const requests: DecisionEngineDecideInput[] = [];
      return Effect.gen(function* () {
        const composer = yield* MagicComposer.MagicComposer;
        yield* composer.assess(existing(BUG_PROMPT));
        const criteria = requests[0]?.questions.destination_0;
        assert.ok(criteria?.type === "choice");
        assert.deepStrictEqual(Object.keys(criteria.criteria).toSorted(), [
          "fork",
          "here",
          `new:${CLINIC}`,
          `new:${T3}`,
          "sideChat",
          `thread:${T3_THREAD}`,
        ]);
        assert.ok(requests[0]?.state?.includes("Composer drafts"));
        assert.notOk(requests[0]?.state?.includes("Subagent work"));
        yield* composer.assess({
          text: BUG_PROMPT,
          target: { kind: "existing", threadId: ThreadId.make("sub") },
        });
        const subagent = requests[1]?.questions.destination_0;
        assert.ok(subagent?.type === "choice");
        assert.notProperty(subagent.criteria, "sideChat");
      }).pipe(
        Effect.provide(
          makeTestLayer({
            requests,
            answer: choose({ destination_0: "here" }, 0.9),
            magicComposer: { systemProjectIds },
          }),
        ),
      );
    }),
  );

  it.effect("sends as-is when every task stays in the current thread, still ranking models", () =>
    Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(existing(BUG_PROMPT));
      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(result.reason, "stays_here");
      assert.strictEqual(result.tasks?.[0]?.destination._tag, "here");
      // m0/m1 are Opus low/high, m2/m3 Haiku low/high: Haiku wins on its summed efforts.
      assert.deepStrictEqual(result.modelRanking, [
        {
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-haiku-5-5",
            options: [{ id: "effort", value: "low" }],
          },
          probability: 0.6,
        },
        {
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "high" }],
          },
          probability: 0.4,
        },
      ]);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          answer: () => ({
            engine: "jev",
            model: "jev-test",
            ms: 5,
            answers: {
              destination_0: {
                type: "choice",
                choice: "here",
                probabilities: { here: 0.95 },
                confidence: 0.95,
              },
              model_0: {
                type: "choice",
                choice: "m2",
                probabilities: { m0: 0.1, m1: 0.3, m2: 0.5, m3: 0.1 },
                confidence: 0.5,
              },
            },
          }),
        }),
      ),
    ),
  );

  it.effect(
    "routes a T3 bug found in the clinic thread to a new T3 thread with model and effort",
    () =>
      Effect.gen(function* () {
        const composer = yield* MagicComposer.MagicComposer;
        const result = yield* composer.assess(existing(BUG_PROMPT));
        assert.strictEqual(result.outcome, "propose");
        assert.strictEqual(result.autoApply, true);
        const [task] = result.tasks ?? [];
        assert.deepStrictEqual(task?.destination, { _tag: "new", projectId: T3 });
        assert.deepStrictEqual(task?.modelSelection, {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "high" }],
        });
      }).pipe(
        Effect.provide(
          makeTestLayer({ answer: choose({ destination_0: `new:${T3}`, model_0: "m1" }, 0.9) }),
        ),
      ),
  );

  it.effect("asks first when confidence is between the minimum and auto thresholds", () =>
    Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(existing(BUG_PROMPT));
      assert.strictEqual(result.outcome, "propose");
      assert.strictEqual(result.autoApply, false);
      assert.strictEqual(result.tasks?.[0]?.destination._tag, "thread");
    }).pipe(
      Effect.provide(
        makeTestLayer({ answer: choose({ destination_0: `thread:${T3_THREAD}` }, 0.75) }),
      ),
    ),
  );

  it.effect("fails open to send when the Decision Engine is not configured", () =>
    Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(existing(BUG_PROMPT));
      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(result.reason, "not_configured");
    }).pipe(Effect.provide(makeTestLayer({ answer: null }))),
  );

  it.effect("fills only the model of a new-thread draft that stays in its project", () =>
    Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess({
        text: "Add a reminder email the day before each booking",
        target: { kind: "new", projectId: CLINIC },
      });
      assert.strictEqual(result.outcome, "propose");
      assert.strictEqual(result.reason, "draft_fill");
      assert.deepStrictEqual(result.fill, {
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-haiku-5-5",
          options: [{ id: "effort", value: "low" }],
        },
      });
    }).pipe(
      Effect.provide(
        makeTestLayer({ answer: choose({ destination_0: `new:${CLINIC}`, model_0: "m2" }, 0.9) }),
      ),
    ),
  );

  it.effect("skips routing entirely when the split check is off", () =>
    Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(existing(BUG_PROMPT));
      assert.strictEqual(result.reason, "disabled");
    }).pipe(Effect.provide(makeTestLayer({ enabled: false, answer: choose({}, 1) }))),
  );

  it.effect("echoes versioned identity when disabled and allows only a user one-off override", () =>
    Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const input = {
        ...existing(BUG_PROMPT),
        intent: {
          actionId: "disabled-action" as NonNullable<
            MagicComposerAssessInput["intent"]
          >["actionId"],
          revision: 1,
          environmentId: EnvironmentId.make("env-local"),
          source: "user" as const,
        },
      };
      const disabled = yield* composer.assess(input);
      assert.strictEqual(disabled.reason, "disabled");
      assert.strictEqual(disabled.actionId, "disabled-action");
      assert.strictEqual(disabled.revision, 1);

      const overridden = yield* composer.assess(
        {
          ...input,
          intent: { ...input.intent, source: "user", wandOverride: true },
        },
        {
          _tag: "user",
          sessionId: "session-test",
          environmentId: ENV,
          managesProviders: false,
          creationSource: "mobile",
        },
      );
      assert.strictEqual(overridden.reason, "stays_here");
      assert.strictEqual(overridden.actionId, "disabled-action");

      const agentOverride = yield* composer.assess({
        ...input,
        intent: { ...input.intent, source: "agent", wandOverride: true },
      });
      assert.strictEqual(agentOverride.reason, "disabled");
    }).pipe(
      Effect.provide(
        makeTestLayer({
          enabled: false,
          answer: (request) => {
            const answers: Record<
              string,
              {
                type: "choice";
                choice: string;
                probabilities: Record<string, number>;
                confidence: number;
              }
            > = {};
            if (request.questions.gap_0 !== undefined) {
              for (const key of Object.keys(request.questions)) {
                answers[key] = {
                  type: "choice",
                  choice: "same",
                  probabilities: { same: 0.95 },
                  confidence: 0.95,
                };
              }
            } else {
              answers.destination_0 = {
                type: "choice",
                choice: "here",
                probabilities: { here: 0.95 },
                confidence: 0.95,
              };
            }
            return { engine: "jev", model: "jev-test", ms: 5, answers };
          },
        }),
      ),
    ),
  );

  it.effect(
    "keeps an explicit effort without an explicit model, and reviews an unavailable effort",
    () =>
      Effect.gen(function* () {
        const composer = yield* MagicComposer.MagicComposer;
        const base = {
          text: "Improve the clinic booking calendar integration for the new appointment flow",
          target: { kind: "new" as const, projectId: CLINIC, explicitProject: true },
          intent: {
            actionId: "effort-action" as NonNullable<
              MagicComposerAssessInput["intent"]
            >["actionId"],
            revision: 1,
            environmentId: EnvironmentId.make("env-local"),
            source: "user" as const,
          },
        };
        const high = yield* composer.assess({
          ...base,
          intent: { ...base.intent, effort: "high" },
        });
        assert.strictEqual(high.outcome, "propose");
        assert.deepStrictEqual(high.tasks?.[0]?.modelSelection, {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "high" }],
        });

        const unavailable = yield* composer.assess({
          ...base,
          intent: { ...base.intent, effort: "ultra" },
        });
        assert.strictEqual(unavailable.outcome, "propose");
        assert.strictEqual(unavailable.autoApply, false);
        assert.isTrue(unavailable.needsConfirmation);
        assert.isUndefined(unavailable.tasks?.[0]?.modelSelection);
      }).pipe(
        Effect.provide(
          makeTestLayer({
            answer: (request) => {
              const answers: Record<
                string,
                {
                  type: "choice";
                  choice: string;
                  probabilities: Record<string, number>;
                  confidence: number;
                }
              > = {};
              for (const key of Object.keys(request.questions)) {
                const choice = key.startsWith("gap_")
                  ? "same"
                  : key.startsWith("model_")
                    ? "m0"
                    : `new:${CLINIC}`;
                answers[key] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                };
              }
              return { engine: "jev", model: "jev-test", ms: 5, answers };
            },
          }),
        ),
      ),
  );
});

const callerFor = (sessionId: string) => ({
  _tag: "user" as const,
  sessionId,
  environmentId: ENV,
  managesProviders: false,
  creationSource: "web" as const,
});

const answerEvery = (destination: string) => (request: DecisionEngineDecideInput) => {
  const answers = Object.fromEntries(
    Object.keys(request.questions).map((key) => {
      const choice = key.startsWith("gap_")
        ? "same"
        : key.startsWith("model_")
          ? "m0"
          : key.startsWith("workspace_")
            ? "local"
            : destination;
      return [
        key,
        { type: "choice" as const, choice, probabilities: { [choice]: 0.95 }, confidence: 0.95 },
      ];
    }),
  );
  return { engine: "jev" as const, model: "jev-test", ms: 5, answers };
};

it.effect("requireConfirmation flips disposition and the rules revision", () =>
  Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const settings = yield* ServerSettings.ServerSettingsService;
    const text = BUG_PROMPT;
    const open = yield* composer.assess({ ...existing(text), dryRun: true });
    assert.strictEqual(open.disposition, "send");
    assert.strictEqual(open.tasks?.map((task) => task.text).join(""), text);
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({
      magicComposer: { ...current.magicComposer, requireConfirmation: true },
    });
    const closed = yield* composer.assess({ ...existing(text), dryRun: true });
    assert.strictEqual(closed.disposition, "review");
    assert.strictEqual(closed.needsConfirmation, true);
    assert.strictEqual(closed.autoApply, false);
    assert.notStrictEqual(closed.rulesRevision, open.rulesRevision);
    assert.strictEqual(closed.tasks?.map((task) => task.text).join(""), text);
  }).pipe(Effect.provide(makeTestLayer({ answer: answerEvery("here") }))),
);

it.effect("rejects commit when rules change after validate and dispatches nothing", () => {
  const capture = { dispatched: [] as string[], beads: [] as Array<Record<string, unknown>> };
  const caller = callerFor("session-stale");
  const text = "Send this clinic note onward.";
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const settings = yield* ServerSettings.ServerSettingsService;
    const assessed = yield* composer.assess(
      {
        text,
        target: { kind: "existing", threadId: CLINIC_THREAD },
        intent: {
          actionId: "stale-rules" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
          revision: 1,
          environmentId: ENV,
          source: "user",
        },
      },
      caller,
    );
    assert.ok(assessed.prepared);
    const taskIds = assessed.tasks!.map((task) => task.id);
    const validated = yield* composer.deliver(
      { operation: "validate", reference: assessed.prepared, taskIds, confirmed: true },
      caller,
    );
    assert.strictEqual(validated.status, "valid");
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({
      magicComposer: { ...current.magicComposer, allowedDestinations: [] },
    });
    const commit = yield* composer.deliver(
      { operation: "commit", reference: assessed.prepared, taskIds, confirmed: true },
      caller,
    );
    assert.strictEqual(commit.status, "invalid");
    assert.strictEqual(commit.reason, "stale_action");
    assert.strictEqual(capture.dispatched.length, 0);
  }).pipe(Effect.provide(makeTestLayer({ answer: answerEvery(`new:${T3}`), capture })));
});

it.effect(
  "keeps plain stays-here sends unprepared, replays accepted commits after rule edits, and records redacted history",
  () => {
    const capture = { dispatched: [] as string[], beads: [] as Array<Record<string, unknown>> };
    const caller = callerFor("session-history-replay");
    const secretPrompt = "PRIVATE-SECRET-TOKEN keep this stays-here note";
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const settings = yield* ServerSettings.ServerSettingsService;
      const staysHere = yield* composer.assess(
        {
          text: secretPrompt,
          target: { kind: "existing", threadId: CLINIC_THREAD },
          intent: {
            actionId: "stays-here-1" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
            revision: 1,
            environmentId: ENV,
            source: "user",
          },
        },
        caller,
      );
      assert.strictEqual(staysHere.outcome, "send");
      assert.strictEqual(staysHere.disposition, "send");
      assert.strictEqual(staysHere.prepared, undefined);

      const dry = yield* composer.assess({ ...existing("Dry run sample"), dryRun: true });
      assert.strictEqual(dry.outcome, "send");
      // Passive live-fill / picker ranking sends no intent and must not pollute history.
      const passive = yield* composer.assess(existing("Passive picker ranking sample"));
      assert.strictEqual(passive.outcome, "send");

      const current = yield* settings.getSettings;
      yield* settings.updateSettings({
        magicComposer: { ...current.magicComposer, requireConfirmation: true },
      });
      const confirmedPlan = yield* composer.assess(
        {
          text: "Confirm then change rules",
          target: { kind: "existing", threadId: CLINIC_THREAD },
          intent: {
            actionId: "replay-1" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
            revision: 1,
            environmentId: ENV,
            source: "user",
          },
        },
        caller,
      );
      assert.ok(confirmedPlan.prepared);
      const taskIds = confirmedPlan.tasks!.map((task) => task.id);
      yield* composer.deliver(
        { operation: "validate", reference: confirmedPlan.prepared, taskIds, confirmed: true },
        caller,
      );
      const committed = yield* composer.deliver(
        { operation: "commit", reference: confirmedPlan.prepared, taskIds, confirmed: true },
        caller,
      );
      assert.strictEqual(committed.status, "committed");
      // Changing rules after commit must still replay the accepted receipt instead of hiding it.
      yield* settings.updateSettings({
        magicComposer: { ...current.magicComposer, allowedDestinations: [] },
      });
      const replayed = yield* composer.deliver(
        { operation: "commit", reference: confirmedPlan.prepared, taskIds, confirmed: true },
        caller,
      );
      assert.strictEqual(replayed.status, "committed");
      assert.strictEqual(replayed.replayed, true);

      const history = yield* composer.history({ limit: 10 });
      assert.strictEqual(history.entries.length, 2);
      assert.notOk(JSON.stringify(history.entries).includes("PRIVATE-SECRET-TOKEN"));
      assert.notOk(JSON.stringify(history.entries).includes("Dry run sample"));
      assert.ok(history.entries[0]?.rulesRevision);
    }).pipe(Effect.provide(makeTestLayer({ answer: answerEvery("here"), capture })));
  },
);

it.effect("requires confirmation, then commits the exact text and records a Beads task", () => {
  const capture = { dispatched: [] as string[], beads: [] as Array<Record<string, unknown>> };
  const caller = callerFor("session-beads");
  const text = "Record this clinic note exactly.";
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const assessed = yield* composer.assess(
      {
        text,
        target: { kind: "existing", threadId: CLINIC_THREAD },
        intent: {
          actionId: "confirm-beads" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
          revision: 1,
          environmentId: ENV,
          source: "user",
        },
      },
      caller,
    );
    assert.ok(assessed.prepared);
    const taskIds = assessed.tasks!.map((task) => task.id);
    const rejected = yield* composer.deliver(
      { operation: "validate", reference: assessed.prepared, taskIds },
      caller,
    );
    assert.notStrictEqual(rejected.status, "valid");
    const validated = yield* composer.deliver(
      { operation: "validate", reference: assessed.prepared, taskIds, confirmed: true },
      caller,
    );
    assert.strictEqual(validated.status, "valid");
    const commit = yield* composer.deliver(
      { operation: "commit", reference: assessed.prepared, taskIds, confirmed: true },
      caller,
    );
    assert.strictEqual(commit.status, "committed");
    assert.deepStrictEqual(capture.dispatched, [text]);
    assert.strictEqual(capture.beads.length, 1);
    assert.strictEqual(capture.beads[0]?.threadId, CLINIC_THREAD);
    assert.strictEqual(capture.beads[0]?.messageId, commit.tasks[0]?.messageId);
    const replay = yield* composer.deliver(
      { operation: "commit", reference: assessed.prepared, taskIds, confirmed: true },
      caller,
    );
    assert.strictEqual(replay.status, "committed");
    assert.strictEqual(replay.replayed, true);
    assert.strictEqual(capture.beads.length, 1);
    assert.strictEqual(capture.dispatched.length, 1);
  }).pipe(
    Effect.provide(
      makeTestLayer({
        answer: answerEvery("here"),
        capture,
        magicComposer: { requireConfirmation: true, recordTasks: true },
      }),
    ),
  );
});

it.effect("blocks a forbidden destination from the engine and from the agent", () => {
  const caller = callerFor("session-block");
  const agent: MagicComposerAgent["Service"] = {
    runStage: (input) =>
      Effect.succeed({
        tasks: [
          {
            id: "task-1",
            title: "Task",
            text: input.originalText,
            start: 0,
            end: input.originalText.length,
            destination: { _tag: "new", projectId: T3 },
            confidence: 0.99,
          },
        ],
        confidence: 0.99,
        model: "mock/fast",
        latencyMs: 1,
        questionCount: 1,
        optionCount: 1,
        choices: [{ question: "Destination", options: ["New thread"], selected: "New thread" }],
      }),
  };
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const settings = yield* ServerSettings.ServerSettingsService;
    const intent = {
      actionId: "block-rules" as NonNullable<MagicComposerAssessInput["intent"]>["actionId"],
      revision: 1,
      environmentId: ENV,
      source: "user" as const,
    };
    const blockedEngine = yield* composer.assess({ ...existing(BUG_PROMPT), intent }, caller);
    assert.strictEqual(blockedEngine.disposition, "hold");
    assert.strictEqual(blockedEngine.prepared, undefined);
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({
      magicComposer: {
        ...current.magicComposer,
        pipeline: ["agent"],
        agentModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-haiku-5-5",
        },
      },
    });
    const blockedAgent = yield* composer.assess(
      {
        ...existing(BUG_PROMPT),
        intent: { ...intent, actionId: "block-agent" as typeof intent.actionId, revision: 2 },
      },
      caller,
    );
    assert.strictEqual(blockedAgent.disposition, "hold");
    assert.strictEqual(blockedAgent.prepared, undefined);
  }).pipe(
    Effect.provide(
      makeTestLayer({
        answer: answerEvery(`new:${T3}`),
        agent,
        magicComposer: { allowedDestinations: ["here", "thread"] },
      }),
    ),
  );
});

it.effect("runs the same assess API for every pipeline order and keeps the rules", () => {
  const text = "Prepare the clinic schedule for tomorrow morning.";
  const agent: MagicComposerAgent["Service"] = {
    runStage: (input) =>
      Effect.succeed({
        tasks: [
          {
            id: "task-1",
            title: "Schedule",
            text: input.originalText,
            start: 0,
            end: input.originalText.length,
            destination: { _tag: "here" },
            confidence: 0.99,
          },
        ],
        confidence: 0.99,
        model: "mock/fast",
        latencyMs: 2,
        questionCount: 1,
        optionCount: 1,
        choices: [{ question: "Destination", options: ["Here"], selected: "Here" }],
      }),
  };
  const pipelines = [
    ["engine"],
    ["agent"],
    ["agent", "engine"],
    ["engine", "agent", "engine"],
  ] as const;
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const settings = yield* ServerSettings.ServerSettingsService;
    for (const pipeline of pipelines) {
      const current = yield* settings.getSettings;
      yield* settings.updateSettings({
        magicComposer: {
          ...current.magicComposer,
          pipeline: [...pipeline],
          autoConfidence: 0.5,
          requireConfirmation: false,
          allowedDestinations: ["here"],
          agentModelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-haiku-5-5",
          },
        },
      });
      const result = yield* composer.assess({ ...existing(text), dryRun: true });
      assert.strictEqual(result.tasks?.map((task) => task.text).join(""), text);
      assert.ok(result.rulesRevision);
      assert.notStrictEqual(result.disposition, "hold");
      const participants = result.decisions?.map((decision) => decision.participant) ?? [];
      if (pipeline.some((stage) => stage === "agent")) {
        assert.ok(participants.includes("agent"));
      }
      if (pipeline.some((stage) => stage === "engine")) {
        assert.ok(participants.includes("engine"));
      }
      const choices = result.decisions?.flatMap((decision) => decision.choices ?? []) ?? [];
      assert.ok(choices.length > 0);
      assert.ok(
        choices.every(
          (choice) =>
            !choice.question.includes(text) &&
            choice.options.every((option) => !option.includes(text)) &&
            choice.options.includes(choice.selected),
        ),
      );
    }
  }).pipe(Effect.provide(makeTestLayer({ answer: answerEvery("here"), agent })));
});

it.effect("keeps dependent camera tasks, five tasks, and dependency policy", () => {
  const many = "one two three four five six";
  const camera = "Capture the scene, write the hooks, and add the captions.";
  let mode: "split" | "many" = "split";
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const settings = yield* ServerSettings.ServerSettingsService;
    const split = yield* composer.assess({ ...existing(camera), dryRun: true });
    assert.strictEqual(split.tasks?.map((task) => task.text).join(""), camera);
    assert.ok((split.tasks?.length ?? 0) >= 3);
    assert.ok(split.tasks?.some((task) => (task.dependsOn?.length ?? 0) > 0));
    mode = "many";
    const wide = yield* composer.assess({ ...existing(many), dryRun: true });
    assert.ok((wide.tasks?.length ?? 0) >= 5);
    assert.strictEqual(wide.tasks?.map((task) => task.text).join(""), many);
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({
      magicComposer: { ...current.magicComposer, onDependency: "hold" },
    });
    mode = "split";
    const held = yield* composer.assess({ ...existing(camera), dryRun: true });
    assert.strictEqual(held.disposition, "hold");
    yield* settings.updateSettings({
      magicComposer: { ...current.magicComposer, onDependency: "review" },
    });
    const review = yield* composer.assess({ ...existing(camera), dryRun: true });
    assert.strictEqual(review.disposition, "review");
    assert.strictEqual(review.needsConfirmation, true);
    yield* settings.updateSettings({
      magicComposer: { ...current.magicComposer, onDependency: "together" },
    });
    const together = yield* composer.assess({ ...existing(camera), dryRun: true });
    assert.ok(
      together.tasks?.every(
        (task) => task.destination._tag === together.tasks?.[0]?.destination._tag,
      ),
    );
  }).pipe(
    Effect.provide(
      makeTestLayer({
        answer: (request) => {
          const answers = Object.fromEntries(
            Object.keys(request.questions).map((key) => {
              const choice =
                mode === "many" && key.startsWith("gap_")
                  ? "independent"
                  : key === "gap_2" || key === "gap_6"
                    ? "sequence"
                    : key.startsWith("gap_")
                      ? "same"
                      : key.startsWith("model_")
                        ? "m0"
                        : key === "destination_0"
                          ? "here"
                          : `new:${T3}`;
              return [
                key,
                {
                  type: "choice" as const,
                  choice,
                  probabilities: { [choice]: 0.95 },
                  confidence: 0.95,
                },
              ];
            }),
          );
          return { engine: "jev", model: "jev-test", ms: 5, answers };
        },
      }),
    ),
  );
});

it.effect("follows onNoDecision and skips memory when useMemory is false", () => {
  const recalls = { count: 0 };
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const settings = yield* ServerSettings.ServerSettingsService;
    const held = yield* composer.assess({ ...existing("המשך"), dryRun: true });
    assert.strictEqual(held.outcome, "propose");
    assert.strictEqual(held.disposition, "hold");
    assert.strictEqual(recalls.count, 0);
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({
      magicComposer: { ...current.magicComposer, onNoDecision: "continue", useMemory: true },
    });
    const continued = yield* composer.assess({ ...existing("המשך"), dryRun: true });
    assert.strictEqual(continued.outcome, "send");
    assert.strictEqual(continued.disposition, "send");
    assert.strictEqual(continued.allowSendHere, true);
    assert.strictEqual(recalls.count, 1);
    yield* settings.updateSettings({
      magicComposer: {
        ...current.magicComposer,
        onNoDecision: "continue",
        allowedDestinations: ["new"],
        useMemory: false,
      },
    });
    const blocked = yield* composer.assess({ ...existing("המשך"), dryRun: true });
    assert.strictEqual(blocked.disposition, "hold");
    assert.strictEqual(blocked.allowSendHere, false);
    assert.strictEqual(recalls.count, 1);
    yield* settings.updateSettings({
      magicComposer: {
        ...current.magicComposer,
        allowedDestinations: null,
        onNoDecision: "continue",
        requireConfirmation: true,
        useMemory: false,
      },
    });
    const confirmedContinue = yield* composer.assess({ ...existing("המשך"), dryRun: true });
    assert.strictEqual(confirmedContinue.disposition, "hold");
    assert.strictEqual(confirmedContinue.needsConfirmation, true);
    assert.strictEqual(confirmedContinue.allowSendHere, true);
  }).pipe(
    Effect.provide(
      makeTestLayer({
        answer: null,
        recalls,
        magicComposer: { onNoDecision: "hold", useMemory: false },
      }),
    ),
  );
});

it.effect("refuses to try a setting that the organization's policy locks", () => {
  const requests: DecisionEngineDecideInput[] = [];
  return Effect.gen(function* () {
    const composer = yield* MagicComposer.MagicComposer;
    const attempt = { ...existing(BUG_PROMPT), dryRun: true };
    const refused = yield* composer
      .assess({ ...attempt, settings: { pipeline: ["engine", "agent"] } })
      .pipe(Effect.flip);
    assert.include(refused.message, "magicComposer.pipeline");
    assert.strictEqual(requests.length, 0);
    yield* composer.assess({ ...attempt, settings: { requireConfirmation: true } });
    assert.isAbove(requests.length, 0);
  }).pipe(
    Effect.provide(
      makeTestLayer({
        answer: answerEvery("here"),
        requests,
        policy: {
          schemaVersion: 1,
          organization: "Example Corp",
          settings: { "magicComposer.pipeline": { value: ["engine"], locked: true } },
        },
      }),
    ),
  );
});

describe("history persistence", () => {
  it.effect("persists redacted history entries across service restarts", () => {
    const historyFiles = new Map<string, string>();
    const historyStateDir = "/virtual-magic-state";
    const historyPath = `${historyStateDir}/magic-composer-history.json`;
    const secretPrompt = "PRIVATE_HISTORY_PROMPT_DO_NOT_PERSIST";
    return Effect.gen(function* () {
      const first = yield* Effect.gen(function* () {
        const composer = yield* MagicComposer.MagicComposer;
        yield* composer.assess({
          text: secretPrompt,
          target: { kind: "new", projectId: CLINIC },
          intent: {
            actionId: "history-persist-1",
            revision: 0,
            environmentId: ENV,
            source: "user",
          },
        });
        return yield* composer.history({});
      }).pipe(
        Effect.provide(
          makeTestLayer({
            answer: choose({ destination_0: `new:${T3}`, model_0: "m1" }, 0.9),
            historyFiles,
            historyStateDir,
          }),
        ),
      );
      assert.strictEqual(first.entries.length, 1);
      const saved = historyFiles.get(historyPath);
      assert.isDefined(saved);
      assert.notInclude(saved!, secretPrompt);
      assert.notInclude(saved!, "T3 Code");

      const second = yield* Effect.gen(function* () {
        const composer = yield* MagicComposer.MagicComposer;
        return yield* composer.history({});
      }).pipe(
        Effect.provide(
          makeTestLayer({
            answer: choose({ destination_0: `new:${T3}`, model_0: "m1" }, 0.9),
            historyFiles,
            historyStateDir,
          }),
        ),
      );
      assert.deepStrictEqual(second.entries, first.entries);
    });
  });
});

describe("backtest", () => {
  it.effect(
    "replays openings from the calling project and scores the project each landed in",
    () => {
      const requests: DecisionEngineDecideInput[] = [];
      return Effect.gen(function* () {
        const composer = yield* MagicComposer.MagicComposer;
        const result = yield* composer.backtest({ projectId: CLINIC });
        assert.strictEqual(result.replayed, 2);
        assert.strictEqual(result.answered, 2);
        assert.strictEqual(result.matched, 1);
        const t3 = result.samples.find((sample) => sample.threadId === T3_THREAD);
        assert.strictEqual(t3?.match, true);
        assert.deepStrictEqual(t3?.routedProjectIds, [T3]);
        const replayOfT3 = requests.find((request) => request.state?.includes(BUG_PROMPT));
        assert.notOk(replayOfT3?.state?.includes("Composer drafts"));
      }).pipe(
        Effect.provide(
          makeTestLayer({
            requests,
            answer: choose({ destination_0: `new:${T3}`, model_0: "m1" }, 0.9),
          }),
        ),
      );
    },
  );
});
