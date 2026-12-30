import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import { TextGenerationError } from "@t3tools/contracts/git";
import type {
  MagicComposerAnswerEffect,
  MagicComposerFlow,
  MagicComposerAssessInput,
  MagicComposerQuestion,
  MagicComposerOverride,
  MagicComposerRotationEntry,
} from "@t3tools/contracts/magicComposer";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { QUICK_DICTATION_SOURCE_TAG } from "@t3tools/contracts/threadTags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { settingsFlags } from "../mcp/InProcessToolbox.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerConfig from "../config.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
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
const SITE = ProjectId.make("proj-site");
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

const project = (id: ProjectId, title: string, repository: string) => ({
  id,
  title,
  workspaceRoot: `/repos/${id}`,
  repositoryIdentity: { canonicalKey: repository, rootPath: `/repos/${id}` },
});
const PROJECTS = [
  project(CLINIC, "allaclinic", "github.com/acme/clinic"),
  project(T3, "T3 Code", "github.com/pingdotgg/t3code"),
  project(SITE, "Website", "github.com/acme/site"),
];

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
  /** What a model writes for a prompt, or nothing when it fails. */
  readonly write?: (prompt: string) => string | undefined;
  readonly recalls?: { count: number };
  readonly capture?: { dispatched: string[]; beads: Array<Record<string, unknown>> };
  /** Every launch a delivery asked for. The stub still fails each one. */
  readonly launched?: Array<ThreadLaunchService.ThreadLaunchInput>;
  readonly historyFiles?: Map<string, string>;
  readonly historyStateDir?: string;
  readonly policy?: ManagedPolicyDocument;
  readonly threadOverrides?: Map<string, MagicComposerOverride>;
  readonly beadsService?: BeadsService.BeadsService["Service"];
  readonly extraSettings?: Record<string, unknown>;
}) {
  const sent: Array<{ commandId: string; threadId: string; messageId: string; text: string }> = [];
  const settingsLayer = ServerSettings.layerTest({
    ...options.extraSettings,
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
      getShell: () => Effect.succeedSome({} as never),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Layer.succeed(ProjectService.ProjectService, {
      listShells: () => Effect.succeed(PROJECTS),
      getShell: (id: ProjectId) =>
        Effect.succeed(Option.fromUndefinedOr(PROJECTS.find((shell) => shell.id === id))),
    } as unknown as ProjectService.ProjectService["Service"]),
    Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (threadId: ThreadId) => {
        const found = SHELLS.find((candidate) => candidate.id === threadId);
        if (!found) return Effect.succeed(null);
        const override = options.threadOverrides?.get(threadId);
        return Effect.succeed(
          override === undefined ? found : { ...found, magicComposerOverride: override },
        );
      },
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
        launch: (input: ThreadLaunchService.ThreadLaunchInput) => {
          options.launched?.push(input);
          return Effect.fail(
            new ThreadLaunchService.ThreadLaunchError({
              operation: "create-thread",
              commandId: input.commandId,
              projectId: input.projectId,
              cause: "Magic Composer tests do not launch threads",
            }),
          );
        },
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
      Layer.succeed(GitVcsDriver.GitVcsDriver, {} as GitVcsDriver.GitVcsDriver["Service"]),
    ),
  );
  const withAgent =
    options.agent === undefined
      ? baseLayers
      : Layer.mergeAll(baseLayers, Layer.succeed(MagicComposerAgent, options.agent));
  const { write } = options;
  const withWriter =
    write === undefined
      ? withAgent
      : Layer.mergeAll(
          withAgent,
          Layer.succeed(TextGeneration.TextGeneration, {
            generateTranscriptionPostProcessing: ({ prompt }: { readonly prompt: string }) => {
              const transcription = write(prompt);
              return transcription === undefined
                ? Effect.fail(
                    new TextGenerationError({
                      operation: "generateTranscriptionPostProcessing",
                      detail: "It is down.",
                    }),
                  )
                : Effect.succeed({ transcription });
            },
          } as unknown as TextGeneration.TextGeneration["Service"]),
        );
  const withMemory =
    options.recalls === undefined
      ? withWriter
      : Layer.mergeAll(
          withWriter,
          Layer.succeed(ContinuityMemoryService, {
            recallForRouting: () => {
              options.recalls!.count += 1;
              return Effect.succeed("private memory");
            },
          } as unknown as ContinuityMemoryService["Service"]),
        );
  const provided =
    options.beadsService !== undefined
      ? Layer.mergeAll(withMemory, Layer.succeed(BeadsService.BeadsService, options.beadsService))
      : options.capture === undefined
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

/**
 * What an engine answers about a message whose later tasks start at these words. Nothing for a
 * question that is not about the split.
 */
const splitChoice = (
  request: DecisionEngineDecideInput,
  key: string,
  later: ReadonlyArray<number>,
  relations: Readonly<Record<number, string>> = {},
): string | undefined => {
  const question = request.questions[key];
  if (question?.type === "choice" && question.criteria["10"] === "Ten or more") {
    return String(later.length + 1);
  }
  const [kind, task] = key.split("_");
  if (kind === "start") return task === "1" ? "1" : String(later[Number(task) - 2]);
  return kind === "relation" ? (relations[Number(task)] ?? "independent") : undefined;
};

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
  it.effect("counts and places the tasks of a versioned user draft before it routes them", () => {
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
        creationSource: "mobile",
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
      assert.strictEqual(requests.length, 3);
      assert.include(requests[2]?.state ?? "", "Message source: mobile.");
      assert.strictEqual(result.outcome, "propose");
      assert.strictEqual(result.autoApply, true);
      assert.deepStrictEqual(
        result.tasks?.map((task) => task.text),
        ["תמשיך בתורים, ", "תתקן את ההקלטה ב־T3 ", "ותייצא את התורים לאקסל"],
      );
      assert.deepStrictEqual(
        result.decisions?.map((decision) => decision.stage),
        ["questions", "route"],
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
      assert.strictEqual(requests.length, 3);
      const changed = yield* Effect.exit(composer.assess({ ...input, text: `${text} ` }, caller));
      assert.strictEqual(changed._tag, "Failure");
      assert.strictEqual(requests.length, 3);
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
            if (request.questions.destination_0 === undefined) {
              for (const key of Object.keys(request.questions)) {
                const choice = splitChoice(request, key, [3, 7])!;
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
            if (request.questions.destination_0 === undefined) {
              for (const key of Object.keys(request.questions)) {
                const choice = splitChoice(request, key, [4, 6])!;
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
              const choice =
                splitChoice(request, key, []) ??
                (key.startsWith("destination_") ? `new:${T3}` : "m0");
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
              const choice =
                splitChoice(request, key, []) ??
                (key.startsWith("destination_") ? `new:${T3}` : "m0");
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
            if (request.questions.destination_0 === undefined) {
              for (const key of Object.keys(request.questions)) {
                const choice = splitChoice(request, key, [5, 7], { 2: groupedRelation })!;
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
            if (request.questions.destination_0 === undefined) {
              for (const key of Object.keys(request.questions)) {
                const choice = splitChoice(request, key, [])!;
                answers[key] = {
                  type: "choice",
                  choice,
                  probabilities: { [choice]: 0.95 },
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
                const choice =
                  splitChoice(request, key, []) ??
                  (key.startsWith("model_") ? "m0" : `new:${CLINIC}`);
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
      const choice =
        splitChoice(request, key, []) ??
        (key.startsWith("model_") ? "m0" : key.startsWith("workspace_") ? "local" : destination);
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

it.effect("marks a thread routed from a quick dictation, and no other", () => {
  const launched: Array<ThreadLaunchService.ThreadLaunchInput> = [];
  const caller = callerFor("session-quick");
  const send = Effect.fnUntraced(function* (entryPoint?: "quick-new-thread") {
    const composer = yield* MagicComposer.MagicComposer;
    const assessed = yield* composer.assess(
      {
        text: "Fix the badge\n on the phone",
        target: { kind: "new", projectId: CLINIC },
        intent: {
          actionId: `quick-${entryPoint ?? "none"}` as NonNullable<
            MagicComposerAssessInput["intent"]
          >["actionId"],
          revision: 1,
          environmentId: ENV,
          source: "user",
          ...(entryPoint ? { entryPoint } : {}),
        },
      },
      caller,
    );
    assert.ok(assessed.prepared);
    const delivery = {
      reference: assessed.prepared,
      taskIds: assessed.tasks!.map((task) => task.id),
      confirmed: true,
    } as const;
    yield* composer.deliver({ operation: "validate", ...delivery }, caller);
    yield* composer.deliver({ operation: "commit", ...delivery }, caller);
  });
  return Effect.gen(function* () {
    yield* send("quick-new-thread");
    yield* send();
    assert.deepStrictEqual(
      launched.map(({ tags, requestSummary }) => ({ tags, requestSummary })),
      [
        { tags: [QUICK_DICTATION_SOURCE_TAG], requestSummary: "Fix the badge on the phone" },
        { tags: undefined, requestSummary: undefined },
      ],
    );
  }).pipe(Effect.provide(makeTestLayer({ answer: answerEvery(`new:${T3}`), launched })));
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
                (mode === "many"
                  ? splitChoice(request, key, [2, 3, 4, 5, 6])
                  : splitChoice(request, key, [4, 8], { 2: "sequence", 3: "sequence" })) ??
                (key.startsWith("model_") ? "m0" : key === "destination_0" ? "here" : `new:${T3}`);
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

describe("the owner's questions", () => {
  const question = (effect: MagicComposerAnswerEffect, more: object = {}) =>
    ({
      _tag: "choice",
      id: "bug",
      before: 0,
      ask: "Is this a bug?",
      sure: 0.8,
      unsure: "continue",
      answers: [
        { text: "yes", effect },
        { text: "no", effect: { _tag: "nothing" } },
      ],
      ...more,
    }) as MagicComposerQuestion;
  /** Says yes, keeps the message whole, and routes to the first thing on offer. */
  const sayYes = (requests: DecisionEngineDecideInput[], certainty: { value: number }) =>
    makeTestLayer({
      requests,
      magicComposer: { systemProjectIds: [] },
      answer: (request) => ({
        engine: "gemini",
        model: "test",
        ms: 5,
        answers: Object.fromEntries(
          Object.entries(request.questions).map(([key, asked]) => {
            const own = asked.instructions === "Is this a bug?";
            const choice =
              splitChoice(request, key, []) ??
              (asked.type === "choice" ? Object.keys(asked.criteria)[0]! : "");
            const confidence = own ? certainty.value : 0.95;
            return [
              key,
              { type: "choice", choice, probabilities: { [choice]: confidence }, confidence },
            ];
          }),
        ),
      }),
    });
  const offered = (request: DecisionEngineDecideInput | undefined, key: string) => {
    const asked = request?.questions[key];
    return asked?.type === "choice" ? Object.keys(asked.criteria) : [];
  };

  it.effect("leave the next stage only what a sure answer says", () => {
    const requests: DecisionEngineDecideInput[] = [];
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const settings = yield* ServerSettings.ServerSettingsService;
      const route = Effect.fnUntraced(function* (...questions: MagicComposerQuestion[]) {
        yield* settings.updateSettings({ magicComposer: { questions } });
        requests.length = 0;
        const result = yield* composer.assess({ ...existing(BUG_PROMPT), dryRun: true });
        return { result, last: requests.at(-1) };
      });

      const plain = yield* route(question({ _tag: "nothing" }));
      // With no other project chosen, T3 Code is there by itself.
      assert.include(offered(plain.last, "destination_0"), `new:${T3}`);
      assert.notInclude(offered(plain.last, "destination_0"), `new:${SITE}`);
      assert.strictEqual(plain.result.disposition, "send");

      const kinds = yield* route(question({ _tag: "destinations", kinds: ["fork", "new"] }));
      assert.deepStrictEqual(offered(kinds.last, "destination_0"), [
        "fork",
        `new:${CLINIC}`,
        `new:${T3}`,
      ]);

      const only = yield* route(question({ _tag: "project", project: T3 }));
      assert.deepStrictEqual(offered(only.last, "destination_0"), [
        `new:${T3}`,
        `thread:${T3_THREAD}`,
      ]);
      // The other machines of the owner know the project by its repository, not by this id.
      const shared = yield* route(
        question({ _tag: "project", project: "repository:github.com/acme/site" }),
      );
      assert.deepStrictEqual(shared.result.tasks?.[0]?.destination, {
        _tag: "new",
        projectId: SITE,
      });

      const model = yield* route(
        question({
          _tag: "model",
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-haiku-5-5",
          },
        }),
      );
      assert.strictEqual(offered(plain.last, "model_0").length, 4);
      assert.strictEqual(offered(model.last, "model_0").length, 2);

      const told = yield* route(question({ _tag: "tell", text: "Bugs never stay here." }));
      assert.include(told.last?.state ?? "", "Bugs never stay here.");

      const asks = yield* route(
        question({ _tag: "confirm" }),
        question({ _tag: "nothing" }, { id: "b" }),
      );
      assert.strictEqual(asks.result.disposition, "review");
      // Two questions next to each other, and then the route.
      assert.strictEqual(requests.length, 2);
      assert.deepStrictEqual(
        asks.result.questions?.map(({ id, answer, outcome }) => [id, answer, outcome]),
        [
          ["bug", "yes", "used"],
          ["b", "yes", "used"],
        ],
      );
    }).pipe(Effect.provide(sayYes(requests, { value: 0.9 })));
  });

  it.effect("go on or wait for the owner when an answer is unsure or cannot be followed", () => {
    const requests: DecisionEngineDecideInput[] = [];
    const certainty = { value: 0.5 };
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const settings = yield* ServerSettings.ServerSettingsService;
      const route = Effect.fnUntraced(function* (asked: MagicComposerQuestion) {
        yield* settings.updateSettings({ magicComposer: { questions: [asked] } });
        const result = yield* composer.assess({ ...existing(BUG_PROMPT), dryRun: true });
        return {
          disposition: result.disposition,
          outcome: result.questions?.[0]?.outcome,
          kinds: offered(requests.at(-1), "destination_0"),
        };
      });
      const onlyNew = { _tag: "destinations", kinds: ["fork", "new"] } as const;

      const on = yield* route(question(onlyNew));
      assert.deepStrictEqual([on.disposition, on.outcome], ["send", "skipped"]);
      assert.include(on.kinds, "here");
      const waits = yield* route(question(onlyNew, { unsure: "confirm" }));
      assert.deepStrictEqual([waits.disposition, waits.outcome], ["review", "confirm"]);
      assert.notInclude(waits.kinds, "here");

      certainty.value = 0.9;
      const gone = { _tag: "project", project: "github.com/acme/elsewhere" } as const;
      const without = yield* route(question(gone));
      assert.deepStrictEqual([without.disposition, without.outcome], ["send", "skipped"]);
      const asks = yield* route(question(gone, { unsure: "confirm" }));
      assert.deepStrictEqual([asks.disposition, asks.outcome], ["review", "confirm"]);
      // After the last stage there is nothing left to limit.
      const late = yield* route(question(onlyNew, { before: null, unsure: "confirm" }));
      assert.deepStrictEqual([late.disposition, late.outcome], ["send", "skipped"]);
    }).pipe(Effect.provide(sayYes(requests, certainty)));
  });
});

describe("a way that its owner drew", () => {
  const HAIKU = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-haiku-5-5",
  };
  type Step = MagicComposerFlow["nodes"][number];
  /** `steps` by id with their params, and wires like `check.yes > send`. */
  const drawn = (
    steps: Record<string, readonly [type: string, params?: object]>,
    ...wires: ReadonlyArray<string>
  ): MagicComposerFlow => ({
    nodes: [
      ...["from-thread", "from-draft", "send", "straight", "stay"].map((id): Step => ({
        id,
        type: id,
        params: {},
      })),
      ...Object.entries(steps).map(([id, [type, params = {}]]): Step => ({
        id,
        type,
        params: params as Step["params"],
      })),
    ],
    wires: wires.map((wire) => {
      const [left = "", to = ""] = wire.split(" > ");
      const [from = "", out = "out"] = left.split(".");
      return { from, out, to, in: out === "know" ? "know" : "in" };
    }),
  });
  const known = {
    context: ["context"],
    projects: ["projects"],
    models: ["models", { list: ROTATION, efforts: ["low", "high"] }],
  } as const;
  const knows = ["from-thread > context", "projects.know > context", "models.know > context"];

  /** Every question gets its first answer, this sure. */
  const world = (flow: MagicComposerFlow, sure: number | null = 0.95) => {
    const requests: DecisionEngineDecideInput[] = [];
    const agents: string[] = [];
    const agent: MagicComposerAgent["Service"] = {
      runStage: (input) => {
        agents.push(input.selection.model);
        return Effect.succeed({
          tasks: input.tasks.map((task) => ({
            ...task,
            destination: input.destinations[0]!.destination,
            confidence: 0.99,
          })),
          confidence: 0.99,
          model: "mock/fast",
          latencyMs: 1,
          questionCount: 1,
          optionCount: 1,
          choices: [],
        });
      },
    };
    const layer = makeTestLayer({
      requests,
      agent,
      magicComposer: { flow },
      answer:
        sure === null
          ? null
          : (request) =>
              choose(
                Object.fromEntries(
                  Object.entries(request.questions).map(([key, asked]) => [
                    key,
                    asked.type === "choice" ? Object.keys(asked.criteria)[0]! : "",
                  ]),
                ),
                sure,
              )(request),
    });
    return { requests, agents, layer };
  };
  const assess = (input: MagicComposerAssessInput) =>
    Effect.flatMap(MagicComposer.MagicComposer, (composer) =>
      composer.assess({ dryRun: true, ...input }),
    );

  it.effect("sends a short message straight, and asks nothing for it", () => {
    const { requests, layer } = world(
      drawn(
        { short: ["check", { what: "short", words: 4 }], ...known, engine: ["engine"] },
        "from-thread > short",
        "short.yes > straight",
        "short.no > context",
        ...knows.slice(1),
        "context > engine",
        "engine > send",
      ),
    );
    return Effect.gen(function* () {
      const short = yield* assess(existing("Yes, please do."));
      assert.deepStrictEqual([short.disposition, short.reason], ["send", "straight"]);
      assert.deepStrictEqual(short.path, ["from-thread", "short", "straight"]);
      assert.strictEqual(requests.length, 0);
      const long = yield* assess(existing(BUG_PROMPT));
      assert.strictEqual(long.reason, "stays_here");
      assert.strictEqual(requests.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks a model only when the engine is not sure", () => {
    const flow = drawn(
      {
        ...known,
        engine: ["engine"],
        gate: ["gate", { sure: 0.8 }],
        agent: ["agent", { model: HAIKU }],
      },
      ...knows,
      "context > engine",
      "engine > gate",
      "gate > send",
      "gate.unsure > agent",
      "agent > send",
    );
    return Effect.gen(function* () {
      for (const { sure, asked } of [
        { sure: 0.95, asked: [] },
        { sure: 0.5, asked: [HAIKU.model] },
      ] satisfies ReadonlyArray<{ sure: number; asked: string[] }>) {
        const { agents, layer } = world(flow, sure);
        const result = yield* assess(existing(BUG_PROMPT)).pipe(Effect.provide(layer));
        assert.deepStrictEqual(agents, asked);
        assert.strictEqual(result.disposition, "send");
        assert.strictEqual(result.confidence, asked.length === 0 ? sure : 0.99);
      }
    });
  });

  it.effect("follows the wire of an answer, and needs no step that decides", () => {
    const answers = [
      { text: "yes", effect: { _tag: "nothing" } },
      { text: "no", effect: { _tag: "nothing" } },
    ];
    const { requests, layer } = world(
      drawn(
        {
          ...known,
          bug: ["question", { ask: "Is this a bug?", answers }],
          site: [
            "set",
            { effect: { _tag: "project", project: "repository:github.com/acme/site" } },
          ],
          haiku: ["set", { effect: { _tag: "model", modelSelection: HAIKU } }],
        },
        ...knows,
        "from-draft > context",
        "context > bug",
        "bug > stay",
        "bug.a1 > site",
        "site > haiku",
        "haiku > send",
      ),
    );
    return Effect.gen(function* () {
      const result = yield* assess({
        text: BUG_PROMPT,
        target: { kind: "new", projectId: CLINIC },
      });
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(result.disposition, "send");
      const [task] = result.tasks ?? [];
      assert.deepStrictEqual(task?.destination, { _tag: "new", projectId: SITE });
      assert.strictEqual(task?.modelSelection?.model, HAIKU.model);
      assert.strictEqual(task?.confidence, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("follows a limit only as far as this computer has a place for it", () => {
    const set = (effect: object) => ["set", { effect }] as const;
    const { layer } = world(
      drawn(
        {
          ...known,
          elsewhere: set({ _tag: "project", project: "repository:github.com/acme/elsewhere" }),
          haiku: set({ _tag: "model", modelSelection: HAIKU }),
          threads: set({ _tag: "destinations", kinds: ["thread"] }),
          engine: ["engine"],
        },
        "from-draft > elsewhere",
        "elsewhere > haiku",
        "haiku > send",
        "from-thread > threads",
        "threads > context",
        ...knows.slice(1),
        "context > engine",
        "engine > send",
      ),
    );
    return Effect.gen(function* () {
      const draft = yield* assess({ text: BUG_PROMPT, target: { kind: "new", projectId: CLINIC } });
      assert.deepStrictEqual(draft.tasks?.[0]?.destination, { _tag: "new", projectId: CLINIC });
      // No conversation is known yet where this limit stands.
      const moved = yield* assess(existing(BUG_PROMPT));
      assert.strictEqual(moved.tasks?.[0]?.destination?._tag, "thread");
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks before every message when the rule for it was turned on beside the way", () => {
    const flow = (always: boolean) =>
      drawn(
        { ...known, engine: ["engine"], gate: ["gate", { always }], short: ["check"] },
        ...knows,
        "context > engine",
        "engine > short",
        "short.no > send",
        "short.yes > gate",
        "gate > send",
      );
    return Effect.gen(function* () {
      for (const { always, disposition } of [
        { always: false, disposition: "review" },
        // A way that says itself when to ask is followed as it was drawn.
        { always: true, disposition: "send" },
      ] as const) {
        const layer = makeTestLayer({
          magicComposer: { flow: flow(always), requireConfirmation: true },
          answer: choose({ destination_0: "here" }, 0.95),
        });
        const result = yield* assess(existing(BUG_PROMPT)).pipe(Effect.provide(layer));
        assert.strictEqual(result.disposition, disposition);
      }
    });
  });

  it.effect("goes on to a second step after one that failed", () => {
    const { agents, layer } = world(
      drawn(
        { ...known, engine: ["engine"], agent: ["agent", { model: HAIKU }] },
        ...knows,
        "context > engine",
        "engine > send",
        "engine.failed > agent",
        "agent > send",
      ),
      null,
    );
    return Effect.gen(function* () {
      const result = yield* assess(existing(BUG_PROMPT));
      assert.strictEqual(agents.length, 1);
      assert.deepStrictEqual([result.disposition, result.reason], ["send", "stays_here"]);
      assert.deepStrictEqual(result.path, ["from-thread", "context", "engine", "agent", "send"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a message in the composer when its way leads nowhere", () => {
    const flows = [
      drawn({ ...known, engine: ["engine"] }, ...knows, "context > engine"),
      drawn(
        { ...known, engine: ["engine"], check: ["check", { what: "short", words: 1 }] },
        ...knows,
        "context > engine",
        "engine > check",
        "check.no > context",
      ),
    ];
    return Effect.gen(function* () {
      for (const flow of flows) {
        const { requests, layer } = world(flow);
        const result = yield* assess(existing(BUG_PROMPT)).pipe(Effect.provide(layer));
        assert.deepStrictEqual([result.disposition, result.reason], ["hold", "dead_end"]);
        assert.strictEqual(requests.length, 1);
      }
    });
  });

  it.effect("passes over a step that it does not know or cannot read", () => {
    const { layer } = world(
      drawn(
        { ...known, later: ["from-the-future"], broken: ["gate", { sure: "very" }], e: ["engine"] },
        ...knows,
        "context > later",
        "later > broken",
        "broken > e",
        "e > send",
      ),
    );
    return Effect.gen(function* () {
      const result = yield* assess(existing(BUG_PROMPT));
      assert.strictEqual(result.disposition, "send");
      assert.deepStrictEqual(result.path, ["from-thread", "context", "e", "send"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends the new words of a message, and nothing when no model wrote them", () => {
    const own = "fix teh login page";
    const caller = callerFor("session-rewrite");
    const input = (actionId: string): MagicComposerAssessInput => ({
      ...existing(own),
      intent: { actionId, revision: 1, environmentId: ENV, source: "user" },
    });
    const flow = drawn(
      { anew: ["rewrite", { ask: "Correct the spelling.", model: HAIKU }] },
      "from-thread > anew",
      "anew > straight",
    );
    return Effect.gen(function* () {
      for (const { written, texts } of [
        { written: "Fix the login page.", texts: ["Fix the login page."] },
        { written: undefined, texts: [] },
        { written: "/clear", texts: [] },
      ]) {
        const prompts: string[] = [];
        const capture = { dispatched: [] as string[], beads: [] as Array<Record<string, unknown>> };
        const layer = makeTestLayer({
          answer: null,
          capture,
          magicComposer: { flow, undoAction: "sendHere" },
          write: (prompt) => {
            prompts.push(prompt);
            return written;
          },
        });
        yield* Effect.gen(function* () {
          const composer = yield* MagicComposer.MagicComposer;
          // A client that would show and send the old words gets the old words.
          const older = yield* composer.assess(input("older"), caller);
          assert.deepStrictEqual([older.reason, older.text], ["straight", undefined]);
          assert.strictEqual(prompts.length, 0);

          const result = yield* composer.assess({ ...input("anew"), rewrites: true }, caller);
          assert.strictEqual(prompts.length, 1);
          assert.include(prompts[0], own);
          if (texts.length === 0) {
            assert.deepStrictEqual([result.disposition, result.reason], ["hold", "not_rewritten"]);
            assert.isUndefined(result.prepared);
            return;
          }
          assert.strictEqual(result.text, written);
          assert.strictEqual(result.undoAction, "keepDraft");
          assert.ok(result.prepared);
          const taskIds = result.tasks!.map(({ id }) => id);
          for (const operation of ["validate", "commit"] as const) {
            yield* composer.deliver({ operation, reference: result.prepared, taskIds }, caller);
          }
          assert.deepStrictEqual(capture.beads, []);
        }).pipe(Effect.provide(layer));
        assert.deepStrictEqual(capture.dispatched, texts);
      }
    });
  });

  it.effect("sends new words that all stay in the chat as one message", () => {
    const written = "Fix the login page. Then write the release notes.";
    const caller = callerFor("session-whole");
    const capture = { dispatched: [] as string[], beads: [] as Array<Record<string, unknown>> };
    const layer = makeTestLayer({
      answer: null,
      capture,
      magicComposer: {
        flow: drawn(
          {
            anew: ["rewrite", { ask: "Correct the spelling.", model: HAIKU }],
            idle: ["rewrite", { ask: "Make it shorter.", model: null }],
            reader: ["agent", { model: HAIKU }],
          },
          "from-thread > anew",
          "anew > idle",
          "idle > reader",
          "reader > send",
        ),
      },
      write: () => written,
      agent: {
        runStage: ({ tasks: [task] }) =>
          Effect.succeed({
            tasks: [
              [0, 20],
              [20, written.length],
            ].map(([start, end], index) => ({
              ...task!,
              id: `task-${index + 1}`,
              text: written.slice(start, end),
              start: start!,
              end: end!,
              destination: { _tag: "here" as const },
              confidence: 0.99,
            })),
            confidence: 0.99,
            model: "mock/fast",
            latencyMs: 1,
            questionCount: 2,
            optionCount: 1,
            choices: [],
          }),
      },
    });
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(
        {
          ...existing("fix teh login page, then write teh release notes"),
          intent: { actionId: "whole", revision: 1, environmentId: ENV, source: "user" },
          rewrites: true,
        },
        caller,
      );
      assert.deepStrictEqual([result.disposition, result.reason], ["send", "stays_here"]);
      assert.ok(result.prepared);
      const taskIds = result.tasks!.map(({ id }) => id);
      for (const operation of ["validate", "commit"] as const) {
        yield* composer.deliver({ operation, reference: result.prepared, taskIds }, caller);
      }
      assert.deepStrictEqual(capture.dispatched, [written]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells the steps only what is wired into the context before them", () => {
    const { requests, layer } = world(
      drawn(
        { ...known, context: ["context", { threads: 0, previews: false }], engine: ["engine"] },
        "from-thread > context",
        "models.know > context",
        "context > engine",
        "engine > send",
      ),
    );
    return Effect.gen(function* () {
      yield* assess(existing(BUG_PROMPT));
      const [request] = requests;
      const asked = request?.questions.destination_0;
      assert.deepStrictEqual(asked?.type === "choice" ? Object.keys(asked.criteria) : [], [
        "here",
        "fork",
        "sideChat",
        `new:${CLINIC}`,
      ]);
      assert.notInclude(request?.state ?? "", "Add slots");
    }).pipe(Effect.provide(layer));
  });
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
        const replaysOfT3 = requests.filter((request) => request.state?.includes(BUG_PROMPT));
        assert.isAbove(replaysOfT3.length, 1);
        assert.notOk(replaysOfT3.some((request) => request.state?.includes("Composer drafts")));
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

describe("scoped overrides (project and thread)", () => {
  it.effect(
    "applies project and thread overrides consistently across assess, delivery validation, and toolbox flags",
    () => {
      const threadOverrides = new Map<string, MagicComposerOverride>();
      const caller = callerFor("session-scoped");
      const agentFlow: MagicComposerFlow = {
        nodes: [
          { id: "from-thread", type: "from-thread", params: {} },
          {
            id: "agent",
            type: "agent",
            params: { model: { instanceId: "codex", model: "gpt-5" } },
          },
          { id: "send", type: "send", params: {} },
        ],
        wires: [
          { from: "from-thread", out: "out", to: "agent", in: "in" },
          { from: "agent", out: "out", to: "send", in: "in" },
        ],
      };
      const layer = makeTestLayer({
        answer: choose({ destination_0: `new:${T3}`, model_0: "m1" }, 0.9),
        threadOverrides,
      });
      return Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const composer = yield* MagicComposer.MagicComposer;

        // Project disables new-thread routing.
        yield* settings.updateSettings({
          projectSettingsOverrides: {
            [CLINIC]: { magicComposer: { newThreadEnabled: false } },
          },
        });
        const blocked = yield* composer.assess(
          {
            text: BUG_PROMPT,
            target: { kind: "new", projectId: CLINIC },
            intent: { actionId: "proj-off", revision: 1, environmentId: ENV, source: "user" },
          },
          caller,
        );
        assert.strictEqual(blocked.reason, "disabled");

        // Project turns confirmation off; thread override forces confirmation on.
        yield* settings.updateSettings({
          projectSettingsOverrides: {
            [CLINIC]: {
              magicComposer: {
                requireConfirmation: false,
                allowedDestinations: ["here", "new"],
              },
            },
          },
        });
        threadOverrides.set(CLINIC_THREAD, { requireConfirmation: true });
        const assessed = yield* composer.assess(
          {
            ...existing(BUG_PROMPT),
            intent: {
              actionId: "thread-override",
              revision: 1,
              environmentId: ENV,
              source: "user",
            },
          },
          caller,
        );
        assert.strictEqual(assessed.disposition, "review");
        assert.ok(assessed.prepared);

        // Changing the thread override invalidates the prepared plan on validate.
        threadOverrides.set(CLINIC_THREAD, { requireConfirmation: false });
        const stale = yield* composer.deliver(
          {
            operation: "validate",
            reference: assessed.prepared,
            taskIds: assessed.tasks!.map(({ id }) => id),
            confirmed: true,
          },
          caller,
        );
        assert.strictEqual(stale.reason, "stale_action");

        // Clearing thread and project overrides reverts back to global rules.
        threadOverrides.delete(CLINIC_THREAD);
        yield* settings.updateSettings({ projectSettingsOverrides: { [CLINIC]: null } });
        const backToGlobal = yield* composer.assess(
          { text: BUG_PROMPT, target: { kind: "new", projectId: CLINIC }, dryRun: true },
          caller,
        );
        assert.notStrictEqual(backToGlobal.reason, "disabled");

        // InProcessToolbox respects drawn agent-only flows and scoped enabled overrides.
        yield* settings.updateSettings({
          decisionEngine: { engine: "jev", jevKey: "", geminiKey: "" },
          magicComposer: { enabled: true, flow: agentFlow },
        });
        assert.strictEqual(
          (yield* settingsFlags(settings, { projectId: CLINIC })).magicComposer,
          true,
        );
        assert.strictEqual(
          (yield* settingsFlags(settings, {
            projectId: CLINIC,
            threadOverride: { enabled: false },
          })).magicComposer,
          false,
        );
      }).pipe(Effect.provide(layer));
    },
  );
});

describe("shadow mode and short follow-up skip", () => {
  it.effect(
    "evaluates Shadow Mode without blocking active off sends, records agreement and divergence, and skips when active is on",
    () => {
      const requests: DecisionEngineDecideInput[] = [];
      let pickedDestination = "here";
      const layer = makeTestLayer({
        requests,
        enabled: false,
        newThreadEnabled: false,
        answer: (input) => {
          const answers: Record<string, DecisionEngineDecideResult["answers"][string]> = {};
          for (const [key, question] of Object.entries(input.questions)) {
            if (question.type !== "choice") continue;
            const choice = key.startsWith("destination_")
              ? pickedDestination in question.criteria
                ? pickedDestination
                : Object.keys(question.criteria)[0]!
              : Object.keys(question.criteria)[0]!;
            answers[key] = {
              type: "choice",
              choice,
              probabilities: { [choice]: 0.9 },
              confidence: 0.9,
            };
          }
          return { engine: "jev", model: "jev-test", ms: 8, answers };
        },
      });
      return Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const composer = yield* MagicComposer.MagicComposer;

        // Shadow mode off records nothing.
        yield* composer.evaluateShadow({
          text: BUG_PROMPT,
          target: { kind: "existing", threadId: CLINIC_THREAD, messageId: MessageId.make("m-off") },
        });
        assert.strictEqual((yield* composer.history({})).entries.length, 0);

        yield* settings.updateSettings({ magicComposer: { shadowMode: true } });

        // Existing thread agreement.
        pickedDestination = "here";
        yield* composer.evaluateShadow({
          text: "Continue checking the patient booking API response.",
          target: { kind: "existing", threadId: CLINIC_THREAD, messageId: MessageId.make("m-1") },
        });
        // Existing thread divergence.
        pickedDestination = `new:${T3}`;
        yield* composer.evaluateShadow({
          text: BUG_PROMPT,
          target: { kind: "existing", threadId: CLINIC_THREAD, messageId: MessageId.make("m-2") },
        });
        // New thread agreement (excludes newly launched thread from open candidates).
        pickedDestination = `new:${CLINIC}`;
        yield* composer.evaluateShadow({
          text: "Add patient intake form validation in Clinic.",
          target: { kind: "new", projectId: CLINIC, threadId: CLINIC_THREAD },
        });

        // Turning active existing-thread routing on suppresses duplicate shadow observations for existing threads.
        yield* settings.updateSettings({ magicComposer: { enabled: true } });
        const requestsBeforeActive = requests.length;
        yield* composer.evaluateShadow({
          text: BUG_PROMPT,
          target: { kind: "existing", threadId: CLINIC_THREAD, messageId: MessageId.make("m-3") },
        });
        assert.strictEqual(requests.length, requestsBeforeActive);

        const { entries } = yield* composer.history({});
        assert.strictEqual(entries.length, 3);
        assert.deepStrictEqual(
          entries.map((entry) => [entry.targetKind, entry.shadow?.agreement]),
          [
            ["new", "agree"],
            ["existing", "diverge"],
            ["existing", "agree"],
          ],
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "skips short replies on existing threads when skipShortFollowUpWords is set while still assessing new drafts",
    () => {
      const requests: DecisionEngineDecideInput[] = [];
      const layer = makeTestLayer({
        requests,
        answer: choose({ destination_0: `new:${T3}`, model_0: "m1" }, 0.9),
      });
      return Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const composer = yield* MagicComposer.MagicComposer;

        yield* settings.updateSettings({ magicComposer: { skipShortFollowUpWords: 6 } });
        const shortReply = yield* composer.assess(existing("שלח גם הודעה קולית"));
        assert.deepStrictEqual([shortReply.reason, requests.length], ["straight", 0]);

        const shortDraft = yield* composer.assess({
          text: "Fix sidebar bug",
          target: { kind: "new", projectId: CLINIC },
        });
        assert.notStrictEqual(shortDraft.reason, "straight");
        assert.isAbove(requests.length, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "keeps legacy createMagicComposerTask behavior when unified hooks are off, and creates distinct follow-up Beads when on",
    () =>
      Effect.gen(function* () {
        // 1. Unified hooks OFF (default) with a full BeadsService mock that already has an open Bead on CLINIC_THREAD.
        const offRequests: DecisionEngineDecideInput[] = [];
        const offBeadHttpCalls: Array<string> = [];
        const offCreated: Array<Record<string, unknown>> = [];
        const offCapture = { dispatched: [] as string[], beads: offCreated };
        const makeFullBeads = (httpCalls: Array<string>, created: Array<Record<string, unknown>>) =>
          ({
            canServe: () => Effect.succeed(true),
            request: (_projectId: ProjectId, req: BeadsService.BeadsHttpRequest) => {
              httpCalls.push(`${req.method} ${req.path}`);
              if (req.method === "GET" && req.path === "/issues") {
                const statuses = req.query?.status;
                if (Array.isArray(statuses) && statuses.includes("closed")) {
                  return Effect.succeed({ has_more: false, items: [] });
                }
                return Effect.succeed({
                  has_more: false,
                  items: [
                    {
                      id: "bd-existing-1",
                      title: "Earlier unrelated clinic task",
                      status: "in_progress",
                      priority: 1,
                      assignee: `t3:${CLINIC_THREAD}`,
                      metadata: { t3_thread: CLINIC_THREAD, t3_message: "msg-earlier" },
                    },
                  ],
                });
              }
              return Effect.succeed({});
            },
            createMagicComposerTask: (input: Record<string, unknown>) => {
              created.push(input);
              return Effect.succeed({ status: "created" as const, issueId: "bd-new-2" });
            },
          }) as unknown as BeadsService.BeadsService["Service"];

        const offLayer = makeTestLayer({
          requests: offRequests,
          capture: offCapture,
          beadsService: makeFullBeads(offBeadHttpCalls, offCreated),
          answer: answerEvery("here"),
          magicComposer: { requireConfirmation: true, recordTasks: true },
          extraSettings: {
            beads: { enabled: true },
            decisionEngine: { engine: "jev", jevKey: "test-key" },
          },
        });
        yield* Effect.gen(function* () {
          const composer = yield* MagicComposer.MagicComposer;
          const caller = callerFor("session-unified-off");
          const assessed = yield* composer.assess(
            {
              text: "Add a second distinct clinic billing export.",
              target: { kind: "existing", threadId: CLINIC_THREAD },
              intent: {
                actionId: "beads-off-1" as NonNullable<
                  MagicComposerAssessInput["intent"]
                >["actionId"],
                revision: 1,
                environmentId: ENV,
                source: "user",
              },
            },
            caller,
          );
          assert.ok(assessed.prepared);
          const taskIds = assessed.tasks!.map((task) => task.id);
          yield* composer.deliver(
            { operation: "validate", reference: assessed.prepared, taskIds, confirmed: true },
            caller,
          );
          const commit = yield* composer.deliver(
            { operation: "commit", reference: assessed.prepared, taskIds, confirmed: true },
            caller,
          );
          assert.strictEqual(commit.status, "committed");
          assert.strictEqual(offCreated.length, 1);
          assert.strictEqual(commit.tasks[0]?.beadsOutcome?.status, "created");
          assert.strictEqual(commit.tasks[0]?.beadsOutcome?.issueId, "bd-new-2");
          assert.deepStrictEqual(offBeadHttpCalls, []);
          assert.strictEqual(
            offRequests.some((req) => "match" in req.questions),
            false,
          );
        }).pipe(Effect.provide(offLayer));

        // 2. Unified hooks ON: a second distinct task on CLINIC_THREAD still creates bd-new-2
        //    instead of silently reusing bd-existing-1 via thread-level already-linked.
        const onRequests: DecisionEngineDecideInput[] = [];
        const onBeadHttpCalls: Array<string> = [];
        const onCreated: Array<Record<string, unknown>> = [];
        const onCapture = { dispatched: [] as string[], beads: onCreated };
        const onLayer = makeTestLayer({
          requests: onRequests,
          capture: onCapture,
          beadsService: makeFullBeads(onBeadHttpCalls, onCreated),
          answer: (input) => {
            if ("match" in input.questions) {
              return {
                engine: "jev",
                model: "jev-test",
                ms: 5,
                answers: {
                  match: {
                    type: "choice",
                    choice: "none",
                    confidence: 0.92,
                    probabilities: { none: 0.92 },
                  },
                },
              };
            }
            return answerEvery("here")(input);
          },
          magicComposer: { requireConfirmation: true, recordTasks: true },
          extraSettings: {
            beads: { enabled: true },
            decisionEngine: { engine: "jev", jevKey: "test-key" },
            lifecycleHooks: { unified: { enabled: true } },
          },
        });
        yield* Effect.gen(function* () {
          const composer = yield* MagicComposer.MagicComposer;
          const caller = callerFor("session-unified-on");
          const assessed = yield* composer.assess(
            {
              text: "Add a second distinct clinic billing export.",
              target: { kind: "existing", threadId: CLINIC_THREAD },
              intent: {
                actionId: "beads-on-1" as NonNullable<
                  MagicComposerAssessInput["intent"]
                >["actionId"],
                revision: 1,
                environmentId: ENV,
                source: "user",
              },
            },
            caller,
          );
          assert.ok(assessed.prepared);
          const taskIds = assessed.tasks!.map((task) => task.id);
          yield* composer.deliver(
            { operation: "validate", reference: assessed.prepared, taskIds, confirmed: true },
            caller,
          );
          const commit = yield* composer.deliver(
            { operation: "commit", reference: assessed.prepared, taskIds, confirmed: true },
            caller,
          );
          assert.strictEqual(commit.status, "committed");
          assert.strictEqual(onCreated.length, 1);
          assert.strictEqual(commit.tasks[0]?.beadsOutcome?.status, "created");
          assert.strictEqual(commit.tasks[0]?.beadsOutcome?.issueId, "bd-new-2");
          assert.isTrue(onRequests.some((req) => "match" in req.questions));
        }).pipe(Effect.provide(onLayer));
      }),
  );
});
