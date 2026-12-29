import { assert, describe, it, vi } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MagicComposerSubmitSource,
  type MagicComposerAssessResult,
  type MagicComposerAssessInput,
  type MagicComposerDraftFill,
  type MagicComposerSettings,
} from "@t3tools/contracts/magicComposer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomCommandResult } from "./runtime.ts";

import {
  createMagicComposerDeliveryController,
  createMagicComposerFinalSendController,
  createMagicLiveFillController,
  type MagicComposerDeliveryOutcome,
  isMagicAssessAnswer,
  MAGIC_ROUTE_UNDO_MS,
  magicModelRecommendations,
  magicRotationCacheKey,
  planMagicComposerDestinations,
  mergeDraftFillWithExplicitChoices,
} from "./magicComposer.ts";
import {
  createMagicComposerSession,
  magicComposerRemainingDraft,
  magicComposerSessionDisplay,
} from "./magicComposerSession.ts";

describe("magicComposer client helpers", () => {
  it("plans a matching remote candidate with its own project ID", () => {
    const source = EnvironmentId.make("env-source");
    const target = EnvironmentId.make("env-target");
    const sourceProject = ProjectId.make("project-source");
    const targetProject = ProjectId.make("project-target");
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    const proof = (environmentId: EnvironmentId, projectId: ProjectId) => ({
      candidateId: "candidate-000000000000000000000000000000",
      environmentId,
      projectId,
      modelSelection,
      repositoryKeyHash: "a".repeat(64),
      branch: "main",
      head: "b".repeat(40),
      checkedAt: 10_000,
      quotaState: "available" as const,
      available: true,
    });
    const task = {
      id: "task-a",
      title: "Task",
      text: "Complete this task",
      destination: { _tag: "new" as const, projectId: sourceProject },
      modelSelection,
      confidence: 0.9,
    };
    const plan = planMagicComposerDestinations({
      tasks: [task],
      proofs: {
        [task.id]: {
          source: proof(source, sourceProject),
          sourceProofReceivedAt: 10_000,
          sourceAuthorized: true,
          expectedProjectId: sourceProject,
          expectedModelSelection: modelSelection,
          candidates: [
            {
              proof: proof(target, targetProject),
              proofReceivedAt: 10_000,
              resourceReceivedAt: 10_000,
              resources: {
                sampledAt: 10_000,
                cpuUtilization: 0.1,
                cpuCount: 8,
                availableMemoryBytes: 8,
                totalMemoryBytes: 10,
              },
              weight: 1,
              authorized: true,
              directlyConnected: true,
            },
          ],
        },
      },
      automatic: true,
      enabled: true,
      now: 10_000,
    });
    assert.strictEqual(plan.tasks[0]?.environmentId, target);
    assert.deepStrictEqual(plan.tasks[0]?.destination, { _tag: "new", projectId: targetProject });
    assert.strictEqual(plan.destinations[0]?.reason, "balanced");
  });

  it("balances independent tasks while retaining grouped and unknown tasks", () => {
    const source = EnvironmentId.make("env-source");
    const target = EnvironmentId.make("env-target");
    const projectId = ProjectId.make("project");
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    const proof = (environmentId: EnvironmentId) => ({
      candidateId: "candidate-000000000000000000000000000000",
      environmentId,
      projectId,
      modelSelection,
      repositoryKeyHash: "a".repeat(64),
      branch: "main",
      head: "b".repeat(40),
      checkedAt: 10_000,
      quotaState: "available" as const,
      available: true,
    });
    const tasks = ["independent", "sequence", undefined].map((relation, index) => ({
      id: `task-${index}`,
      title: `Task ${index}`,
      text: `Task ${index}`,
      destination: { _tag: "new" as const, projectId },
      ...(relation ? { relation: relation as "independent" | "sequence" } : {}),
      modelSelection,
      confidence: 0.9,
    }));
    const plan = planMagicComposerDestinations({
      tasks,
      proofs: {
        "task-0": {
          source: proof(source),
          sourceProofReceivedAt: 10_000,
          sourceAuthorized: true,
          expectedProjectId: projectId,
          expectedModelSelection: modelSelection,
          candidates: [
            {
              proof: proof(target),
              proofReceivedAt: 10_000,
              resourceReceivedAt: 10_000,
              resources: {
                sampledAt: 10_000,
                cpuUtilization: 0.1,
                cpuCount: 8,
                availableMemoryBytes: 8,
                totalMemoryBytes: 10,
              },
              weight: 1,
              authorized: true,
              directlyConnected: true,
            },
          ],
        },
      },
      automatic: true,
      enabled: true,
      now: 10_000,
    });
    assert.strictEqual(plan.tasks[0]?.environmentId, target);
    assert.strictEqual(plan.destinations[0]?.reason, "balanced");
    assert.deepStrictEqual(
      plan.destinations.slice(1).map(({ reason }) => reason),
      ["kept-together", "kept-together"],
    );
  });

  it("validates a manual remote choice without load telemetry and rejects mismatched proof", () => {
    const source = EnvironmentId.make("env-source");
    const target = EnvironmentId.make("env-target");
    const sourceProject = ProjectId.make("project-source");
    const targetProject = ProjectId.make("project-target");
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const proof = (
      environmentId: EnvironmentId,
      projectId: ProjectId,
      branch = "main",
      selectedModel = modelSelection,
    ) => ({
      candidateId: "candidate-000000000000000000000000000000",
      environmentId,
      projectId,
      modelSelection: selectedModel,
      repositoryKeyHash: "a".repeat(64),
      branch,
      head: "b".repeat(40),
      checkedAt: 10_000,
      quotaState: "available" as const,
      available: true,
    });
    const task = {
      id: "manual-task",
      title: "Task",
      text: "Complete this task",
      destination: { _tag: "new" as const, projectId: sourceProject },
      environmentId: target,
      modelSelection,
      confidence: 0.9,
    };
    const candidate = (branch = "main", selectedModel = modelSelection) => ({
      proof: proof(target, targetProject, branch, selectedModel),
      proofReceivedAt: 10_000,
      resourceReceivedAt: 0,
      resources: null,
      weight: 0,
      authorized: true,
      directlyConnected: true,
    });
    const makePlan = (targetProof: ReturnType<typeof candidate>) =>
      planMagicComposerDestinations({
        tasks: [task],
        proofs: {
          [task.id]: {
            source: proof(source, sourceProject),
            sourceProofReceivedAt: 10_000,
            sourceAuthorized: true,
            expectedProjectId: sourceProject,
            expectedModelSelection: modelSelection,
            candidates: [targetProof],
          },
        },
        automatic: false,
        enabled: true,
        explicitEnvironment: true,
        now: 10_000,
      });
    const manual = makePlan(candidate());
    const manualTask = manual.tasks[0];
    assert.isTrue(manualTask?.destination._tag === "new");
    if (manualTask?.destination._tag === "new") {
      assert.strictEqual(manualTask.destination.projectId, targetProject);
    }
    assert.strictEqual(manual.destinations[0]?.reason, "manual");
    assert.deepStrictEqual(manual.destinations[0]?.targetProof, candidate().proof);
    const mismatch = makePlan(candidate("other"));
    const mismatchTask = mismatch.tasks[0];
    assert.isTrue(mismatchTask?.destination._tag === "new");
    if (mismatchTask?.destination._tag === "new") {
      assert.strictEqual(mismatchTask.destination.projectId, sourceProject);
    }
    assert.isUndefined(mismatch.destinations[0]?.targetProof);
    const differentOptions = makePlan(
      candidate("main", {
        ...modelSelection,
        options: [{ id: "reasoningEffort", value: "low" }],
      }),
    );
    assert.isUndefined(differentOptions.destinations[0]?.targetProof);
  });

  it("keeps unsent text to the selected task when the reviewed plan omits another task", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const prepared = {
      actionId: "action-subset",
      revision: 1,
      environmentId,
      preparedId: "prepared-subset-000000000000000000000000",
    };
    const rawTasks = [
      {
        id: "first",
        title: "First",
        text: "First task. ",
        start: 0,
        end: 12,
        destination: { _tag: "here" as const },
        confidence: 0.9,
      },
      {
        id: "dependent",
        title: "Dependent",
        text: "Dependent task.",
        start: 12,
        end: 27,
        relation: "sequence" as const,
        destination: { _tag: "here" as const },
        confidence: 0.9,
      },
    ];
    const review = {
      _tag: "review" as const,
      draftKey: "draft-subset",
      revision: 1,
      actionId: "action-subset",
      environmentId,
      text: "First task. Dependent task.",
      tasks: [rawTasks[1]!],
      rawTasks,
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks: rawTasks,
        latencyMs: 1,
        actionId: "action-subset",
        revision: 1,
        environmentId,
        prepared,
      },
      launchContext: {},
      needsConfirmation: false,
      autoApply: false,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    const outcome = await createMagicComposerDeliveryController().deliver({
      review,
      groups: [{ reference: prepared, taskIds: ["dependent"] }],
      isCurrent: () => true,
      deliver: async (_target, input) => {
        if (input.operation === "validate") {
          return {
            reference: prepared,
            operation: "validate",
            status: "valid",
            replayed: false,
            tasks: [{ taskId: "dependent", status: "not-sent" as const, replayed: false }],
          };
        }
        return {
          reference: prepared,
          operation: "commit",
          status: "committed",
          replayed: false,
          tasks: [{ taskId: "dependent", status: "not-sent" as const, replayed: false }],
        };
      },
    });
    assert.deepStrictEqual(outcome.unsentText, ["Dependent task."]);
  });

  it("returns exact held text only after selected tasks are accepted", () => {
    const environmentId = EnvironmentId.make("env-held");
    const text = "Shared. First. Second. Third.";
    const firstEnd = text.indexOf("Second.");
    const secondEnd = text.indexOf("Third.");
    const rawTasks = [
      {
        id: "first",
        title: "First",
        text: text.slice(0, firstEnd),
        start: 0,
        end: firstEnd,
        destination: { _tag: "new" as const, projectId: ProjectId.make("project") },
        confidence: 0.95,
      },
      {
        id: "second",
        title: "Second",
        text: text.slice(firstEnd, secondEnd),
        start: firstEnd,
        end: secondEnd,
        sharedRanges: [{ start: 0, end: "Shared. ".length }],
        destination: { _tag: "new" as const, projectId: ProjectId.make("project") },
        confidence: 0.95,
      },
      {
        id: "third",
        title: "Third",
        text: text.slice(secondEnd),
        start: secondEnd,
        end: text.length,
        sharedRanges: [{ start: 0, end: "Shared. ".length }],
        destination: { _tag: "new" as const, projectId: ProjectId.make("project") },
        confidence: 0.95,
      },
    ];
    const review = {
      _tag: "review" as const,
      draftKey: "draft-held",
      revision: 3,
      actionId: "action-held",
      environmentId,
      text,
      tasks: [rawTasks[0]!],
      rawTasks,
      launchContext: {},
      needsConfirmation: true,
      autoApply: false,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    const delivery: MagicComposerDeliveryOutcome = {
      review,
      receipts: [{ taskId: "first", status: "accepted" }],
      unsentText: [],
      unresolvedText: [],
      preparedGroups: [],
    };
    assert.strictEqual(magicComposerRemainingDraft(delivery), "Shared. Second. Third.");
    const writtenAnew = { outcome: "propose" as const, segments: [], latencyMs: 1, text };
    assert.strictEqual(
      magicComposerRemainingDraft({
        ...delivery,
        review: { ...review, text: "own words", assessment: writtenAnew },
      }),
      "Shared. Second. Third.",
    );
    assert.strictEqual(
      magicComposerRemainingDraft({
        ...delivery,
        review: { ...review, tasks: rawTasks },
        receipts: rawTasks.map(({ id }) => ({ taskId: id, status: "accepted" as const })),
      }),
      "",
    );

    assert.isUndefined(magicComposerRemainingDraft({ ...delivery, receipts: [] }));
    assert.isUndefined(
      magicComposerRemainingDraft({
        ...delivery,
        receipts: [...delivery.receipts, { taskId: "missing", status: "accepted" }],
      }),
    );
    assert.isUndefined(
      magicComposerRemainingDraft({
        ...delivery,
        receipts: [delivery.receipts[0]!, delivery.receipts[0]!],
      }),
    );
    assert.isUndefined(
      magicComposerRemainingDraft({
        ...delivery,
        receipts: [{ taskId: "first", status: "unresolved" }],
      }),
    );
    assert.isUndefined(magicComposerRemainingDraft({ ...delivery, unsentText: ["First"] }));
    assert.isUndefined(magicComposerRemainingDraft({ ...delivery, unresolvedText: ["First"] }));
    assert.isUndefined(
      magicComposerRemainingDraft({ ...delivery, review: { ...review, tasks: [] } }),
    );
    assert.isUndefined(
      magicComposerRemainingDraft({ ...delivery, review: { ...review, text: `${text}!` } }),
    );
  });

  it("reconstructs interleaved held text and refuses duplicate or mismatched tasks", () => {
    const environmentId = EnvironmentId.make("env-held");
    const projectId = ProjectId.make("project");
    const text = "AAzzBB";
    const task = (fields: {
      readonly id: string;
      readonly text: string;
      readonly sourceRanges?: ReadonlyArray<{ readonly start: number; readonly end: number }>;
      readonly sharedRanges?: ReadonlyArray<{ readonly start: number; readonly end: number }>;
      readonly start?: number;
      readonly end?: number;
    }) =>
      ({
        title: fields.id,
        destination: { _tag: "new" as const, projectId },
        confidence: 0.95,
        ...fields,
      }) as MagicComposerDeliveryOutcome["review"]["rawTasks"][number];
    const rawTasks = [
      task({
        id: "ends",
        text: "AABB",
        sourceRanges: [
          { start: 0, end: 2 },
          { start: 4, end: 6 },
        ],
      }),
      task({
        id: "middle",
        text: "zz",
        sourceRanges: [{ start: 2, end: 4 }],
        sharedRanges: [{ start: 0, end: 2 }],
      }),
    ];
    const review = {
      _tag: "review" as const,
      draftKey: "draft-ranges",
      revision: 1,
      actionId: "action-ranges",
      environmentId,
      text,
      tasks: [rawTasks[0]!],
      rawTasks,
      launchContext: {},
      needsConfirmation: true,
      autoApply: false,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    assert.strictEqual(
      magicComposerRemainingDraft({
        review,
        receipts: [{ taskId: "ends", status: "accepted" }],
        unsentText: [],
        unresolvedText: [],
        preparedGroups: [],
      }),
      "AAzz",
    );

    const letters = "abcde";
    const many = [...letters].map((letter, index) =>
      task({ id: `part-${letter}`, text: letter, start: index, end: index + 1 }),
    );
    assert.strictEqual(
      magicComposerRemainingDraft({
        review: { ...review, text: letters, tasks: many.slice(0, 4), rawTasks: many },
        receipts: many
          .slice(0, 4)
          .map((item) => ({ taskId: item.id, status: "accepted" as const })),
        unsentText: [],
        unresolvedText: [],
        preparedGroups: [],
      }),
      "e",
    );
    assert.isUndefined(
      magicComposerRemainingDraft({
        review: { ...review, rawTasks: [rawTasks[0]!, { ...rawTasks[0]! }] },
        receipts: [{ taskId: "ends", status: "accepted" }],
        unsentText: [],
        unresolvedText: [],
        preparedGroups: [],
      }),
    );
    assert.isUndefined(
      magicComposerRemainingDraft({
        review: { ...review, tasks: [{ ...rawTasks[0]!, text: "nope" }] },
        receipts: [{ taskId: "ends", status: "accepted" }],
        unsentText: [],
        unresolvedText: [],
        preparedGroups: [],
      }),
    );
  });

  it("lists recommended models best first, falling back to the plan's pick on older servers", () => {
    const pick = (model: string, effort?: string) => ({
      instanceId: ProviderInstanceId.make("codex"),
      model,
      ...(effort !== undefined ? { options: [{ id: "effort", value: effort }] } : {}),
    });
    const base = { outcome: "send" as const, segments: [], latencyMs: 1 };
    const ranked = magicModelRecommendations({
      ...base,
      modelRanking: [
        { modelSelection: pick("b", "low"), probability: 0.2 },
        { modelSelection: pick("a"), probability: 0.5 },
        { modelSelection: pick("b", "high"), probability: 0.25 },
        { modelSelection: pick("c"), probability: 0.15 },
        { modelSelection: pick("d"), probability: 0.1 },
      ],
    });
    assert.deepStrictEqual(
      ranked.map((entry) => [entry.modelSelection.model, entry.probability]),
      [
        ["a", 0.5],
        ["b", 0.25],
        ["c", 0.15],
      ],
    );
    assert.deepStrictEqual(
      magicModelRecommendations({
        ...base,
        tasks: [
          {
            id: "1",
            title: "t",
            text: "t",
            destination: { _tag: "new", projectId: ProjectId.make("p") },
            modelSelection: pick("a"),
            confidence: 0.8,
          },
        ],
      }),
      [{ modelSelection: pick("a"), probability: 0.8 }],
    );
    assert.deepStrictEqual(magicModelRecommendations(null), []);
    assert.isFalse(isMagicAssessAnswer({ ...base, reason: "timeout_or_error" }));
    assert.isTrue(isMagicAssessAnswer({ ...base, engine: "gemini", reason: "stays_here" }));
  });

  it("keys the assess cache on every routing instruction and model choice", () => {
    const entry = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
      note: "Big refactors.",
      effort: null,
    };
    const settings = (overrides: Partial<MagicComposerSettings> = {}) => ({
      magicComposer: { ...DEFAULT_MAGIC_COMPOSER_SETTINGS, modelRotation: [entry], ...overrides },
    });
    const key = magicRotationCacheKey(settings());
    assert.strictEqual(magicRotationCacheKey(settings()), key);
    assert.notStrictEqual(
      magicRotationCacheKey(settings({ instructions: "Route bugs to T3." })),
      key,
    );
    assert.notStrictEqual(
      magicRotationCacheKey(settings({ projectInstructions: "Keep project work local." })),
      key,
    );
    assert.notStrictEqual(
      magicRotationCacheKey(settings({ systemProjectIds: [ProjectId.make("t3")] })),
      key,
    );
    assert.notStrictEqual(
      magicRotationCacheKey(settings({ modelRotation: [{ ...entry, note: "Small fixes." }] })),
      key,
    );
    assert.notStrictEqual(magicRotationCacheKey(settings({ allowedEfforts: ["high"] })), key);
    assert.notStrictEqual(
      magicRotationCacheKey(settings({ modelInstructions: "Prefer Codex." })),
      key,
    );
    assert.notStrictEqual(magicRotationCacheKey(settings({ enabled: true })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ newThreadEnabled: true })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ autoConfidence: 0.4 })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ pipeline: ["agent", "engine"] })), key);
    assert.notStrictEqual(
      magicRotationCacheKey(
        settings({
          agentModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
        }),
      ),
      key,
    );
    assert.notStrictEqual(magicRotationCacheKey(settings({ requireConfirmation: true })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ undoMs: 0 })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ undoAction: "keepDraft" })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ useMemory: false })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ recordTasks: true })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ openDestination: false })), key);
    assert.notStrictEqual(
      magicRotationCacheKey(settings({ allowedDestinations: ["here", "new"] })),
      key,
    );
    assert.notStrictEqual(magicRotationCacheKey(settings({ onNoDecision: "hold" })), key);
    assert.notStrictEqual(magicRotationCacheKey(settings({ onDependency: "together" })), key);
    assert.strictEqual(magicRotationCacheKey(settings({ detailLevel: "expanded" })), key);
    assert.strictEqual(magicRotationCacheKey(null), "");
  });

  it("preserves explicit user selections when merging draft fill", () => {
    const fill = {
      projectId: ProjectId.make("proj-api"),
      envMode: "worktree" as const,
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
        options: [
          { id: "reasoningEffort", value: "medium" },
          { id: "userOption", value: true },
        ],
      },
      effort: "high",
    };

    const merged = mergeDraftFillWithExplicitChoices(fill, {
      project: true,
      model: true,
      effort: true,
    });
    assert.deepStrictEqual(merged, { envMode: "worktree" });

    const pinnedEffort = mergeDraftFillWithExplicitChoices(fill, {
      effort: true,
      effortValue: "high",
    });
    assert.deepStrictEqual(pinnedEffort, {
      projectId: ProjectId.make("proj-api"),
      envMode: "worktree",
      modelSelection: {
        ...fill.modelSelection,
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "userOption", value: true },
        ],
      },
    });
    assert.deepStrictEqual(mergeDraftFillWithExplicitChoices(fill, { effort: true }), {
      projectId: ProjectId.make("proj-api"),
      envMode: "worktree",
    });

    const allExplicit = mergeDraftFillWithExplicitChoices(fill, {
      project: true,
      envMode: true,
      model: true,
      effort: true,
    });
    assert.isNull(allExplicit);
  });

  it("guards duplicate final submits and returns a versioned review with the full text", async () => {
    const controller = createMagicComposerFinalSendController();
    const environmentId = EnvironmentId.make("env-final");
    const projectId = ProjectId.make("project-a");
    const text = "Please route this complete final prompt without losing its original wording";
    const task = (id: string) => ({
      id,
      title: id,
      text: id,
      destination: { _tag: "new" as const, projectId },
      confidence: 0.9,
    });
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const assess = async ({ input }: { readonly input: MagicComposerAssessInput }) => {
      await waiting;
      return AsyncResult.success({
        outcome: "propose" as const,
        segments: [],
        tasks: [task("one"), task("two")],
        latencyMs: 5,
        actionId: input.intent!.actionId,
        revision: input.intent!.revision,
        environmentId: input.intent!.environmentId,
        autoApply: true,
      });
    };
    const request = {
      draftKey: "draft-a",
      revision: 4,
      text,
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      projectId,
      assess,
    };
    const submitted = controller.submit(request);
    assert.deepStrictEqual(await controller.submit(request), { _tag: "ignored" });
    release();
    const result = await submitted;
    assert.strictEqual(result._tag, "review");
    if (result._tag !== "review") return;
    assert.strictEqual(result.text, text);
    assert.strictEqual(result.autoApply, true);
    assert.strictEqual(result.undoMs, MAGIC_ROUTE_UNDO_MS);
    assert.deepStrictEqual(
      result.tasks.map((item) => item.destination._tag),
      ["new", "new"],
    );
  });

  it("sends the approved full text once on cancel and ignores a late assessment", async () => {
    const controller = createMagicComposerFinalSendController();
    const environmentId = EnvironmentId.make("env-final");
    const text = "Please route this complete final prompt without losing its original wording";
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const submitted = controller.submit({
      draftKey: "thread-a",
      revision: 8,
      text,
      environmentId,
      target: { kind: "existing", threadId: ThreadId.make("thread-a") },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async ({ input }) => {
        await waiting;
        return AsyncResult.success({
          outcome: "send" as const,
          segments: [],
          latencyMs: 1,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
        });
      },
    });
    assert.deepStrictEqual(controller.cancelAndSendHere(), {
      _tag: "send-here",
      text,
      reason: "cancelled",
    });
    assert.deepStrictEqual(controller.cancelAndSendHere(), { _tag: "ignored" });
    release();
    assert.deepStrictEqual(await submitted, { _tag: "stale" });
  });

  it("bypasses disabled, attachment and command sends before assessment", async () => {
    const controller = createMagicComposerFinalSendController();
    const assess = vi.fn(async () =>
      AsyncResult.success({ outcome: "send" as const, segments: [], latencyMs: 1 }),
    );
    const base = {
      draftKey: "draft-a",
      revision: 0,
      text: "Please route this complete final prompt without losing its original wording",
      environmentId: EnvironmentId.make("env-final"),
      target: { kind: "new" as const },
      settingsKey: "settings-v1",
      enabled: false,
      canAssess: true,
      source: "user" as const,
      assess,
    };
    assert.strictEqual((await controller.submit(base))._tag, "bypass");
    assert.strictEqual(
      (await controller.submit({ ...base, enabled: true, hasAttachments: true }))._tag,
      "bypass",
    );
    assert.strictEqual(
      (
        await controller.submit({
          ...base,
          enabled: true,
          text: "/run a sufficiently long slash command now",
        })
      )._tag,
      "bypass",
    );
    assert.strictEqual(assess.mock.calls.length, 0);
  });

  it("assesses a one-word prompt and still bypasses an empty draft", async () => {
    const controller = createMagicComposerFinalSendController();
    const environmentId = EnvironmentId.make("env-final");
    let calls = 0;
    const sent = await controller.submit({
      draftKey: "draft-short",
      revision: 1,
      text: "Refactor",
      environmentId,
      target: { kind: "new" },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async ({ input }) => {
        calls += 1;
        return AsyncResult.success({
          outcome: "send",
          segments: [],
          latencyMs: 1,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
        });
      },
    });
    assert.strictEqual(sent._tag, "send-here");
    assert.strictEqual(calls, 1);
    const empty = await controller.submit({
      draftKey: "draft-short",
      revision: 2,
      text: "   ",
      environmentId,
      target: { kind: "new" },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async () => {
        calls += 1;
        throw new Error("empty text must not be assessed");
      },
    });
    assert.deepStrictEqual(empty, { _tag: "bypass", text: "   ", reason: "short" });
    assert.strictEqual(calls, 1);
  });

  it("never auto-sends a result that needs confirmation", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const cases = [
      { outcome: "send" as const, tasks: undefined, disposition: undefined, undoMs: undefined },
      {
        outcome: "propose" as const,
        disposition: undefined,
        undoMs: undefined,
        tasks: [
          {
            id: "here",
            title: "Here",
            text: "Keep this here",
            destination: { _tag: "here" as const },
            confidence: 0.9,
          },
        ],
      },
      {
        outcome: "send" as const,
        disposition: "send" as const,
        undoMs: 0,
        tasks: undefined,
      },
    ];
    for (const [index, item] of cases.entries()) {
      const controller = createMagicComposerFinalSendController();
      const result = await controller.submit({
        draftKey: `draft-${index}`,
        revision: 1,
        text: "Please keep the full final prompt available for explicit confirmation",
        environmentId,
        target: { kind: "existing", threadId: ThreadId.make("thread-a") },
        settingsKey: "settings-v1",
        enabled: true,
        canAssess: true,
        source: "user",
        assess: async ({ input }) =>
          AsyncResult.success({
            outcome: item.outcome,
            segments: [],
            ...(item.tasks === undefined ? {} : { tasks: item.tasks }),
            latencyMs: 1,
            actionId: input.intent!.actionId,
            revision: input.intent!.revision,
            environmentId: input.intent!.environmentId,
            needsConfirmation: true,
            autoApply: true,
            ...(item.disposition !== undefined ? { disposition: item.disposition } : {}),
            ...(item.undoMs !== undefined ? { undoMs: item.undoMs } : {}),
          } as MagicComposerAssessResult),
      });
      assert.strictEqual(result._tag, "review");
      if (result._tag === "review") {
        assert.strictEqual(result.needsConfirmation, true);
        assert.strictEqual(result.autoApply, false);
        if (item.undoMs !== undefined) assert.strictEqual(result.undoMs, item.undoMs);
        assert.strictEqual(
          result.text,
          "Please keep the full final prompt available for explicit confirmation",
        );
      }
    }
  });

  it("preserves the action identity across explicit retries", async () => {
    const controller = createMagicComposerFinalSendController();
    const actionIds: string[] = [];
    let attempts = 0;
    const input = {
      draftKey: "draft-retry",
      revision: 3,
      text: "Please retry this long final prompt when the server recovers",
      environmentId: EnvironmentId.make("env-final"),
      target: { kind: "existing" as const, threadId: ThreadId.make("thread-a") },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) => {
        actionIds.push(request.intent!.actionId);
        attempts += 1;
        return attempts === 1
          ? (AsyncResult.failure<MagicComposerAssessResult, string>(
              Cause.fail("offline"),
            ) as AtomCommandResult<MagicComposerAssessResult, string>)
          : AsyncResult.success({
              outcome: "send" as const,
              segments: [],
              latencyMs: 1,
              actionId: request.intent!.actionId,
              revision: request.intent!.revision,
              environmentId: request.intent!.environmentId,
            });
      },
    };
    assert.strictEqual((await controller.submit(input))._tag, "retry");
    assert.strictEqual(controller.getState()._tag, "retry");
    assert.strictEqual((await controller.submit(input))._tag, "send-here");
    assert.strictEqual(actionIds.length, 2);
    assert.strictEqual(actionIds[0], actionIds[1]);
  });

  it("returns a retry choice when the server does not echo the intent identity", async () => {
    const controller = createMagicComposerFinalSendController();
    const text = "Please keep the complete prompt when the server lacks v2 routing support";
    const result = await controller.submit({
      draftKey: "draft-old-server",
      revision: 2,
      text,
      environmentId: EnvironmentId.make("env-final"),
      target: { kind: "existing", threadId: ThreadId.make("thread-a") },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async () =>
        AsyncResult.success({ outcome: "send" as const, segments: [], latencyMs: 1 }),
    });
    assert.deepStrictEqual(result, { _tag: "retry", text, reason: "incompatible-server" });
  });

  it("per-draft disable bypasses when global routing is enabled", async () => {
    const controller = createMagicComposerFinalSendController();
    let assessed = false;
    const result = await controller.submit({
      draftKey: "draft-disabled",
      revision: 1,
      text: "Please do not route this draft",
      environmentId: EnvironmentId.make("env-final"),
      target: { kind: "existing", threadId: ThreadId.make("thread-a") },
      settingsKey: "settings-v1",
      enabled: true,
      wandOverride: false,
      canAssess: true,
      source: "user",
      assess: async () => {
        assessed = true;
        return AsyncResult.success({ outcome: "send" as const, segments: [], latencyMs: 1 });
      },
    });
    assert.deepStrictEqual(result, {
      _tag: "bypass",
      reason: "disabled",
      text: "Please do not route this draft",
    });
    assert.strictEqual(assessed, false);
  });

  it("sends manual picks as locks only when their explicit flags are set", async () => {
    const controller = createMagicComposerFinalSendController();
    const requests: MagicComposerAssessInput[] = [];
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    };
    const base = {
      draftKey: "draft-locks",
      revision: 1,
      text: "Please assess these choices only when they were picked manually",
      environmentId: EnvironmentId.make("env-final"),
      target: { kind: "new" as const },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      wandOverride: true,
      projectId: ProjectId.make("project-a"),
      envMode: "worktree" as const,
      modelSelection,
      effort: "high",
      assess: async ({ input }: { readonly input: MagicComposerAssessInput }) => {
        requests.push(input);
        return AsyncResult.success({
          outcome: "send" as const,
          segments: [],
          latencyMs: 1,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
        });
      },
    };
    await controller.submit(base);
    assert.deepStrictEqual(requests[0]?.target, {
      kind: "new",
      projectId: base.projectId,
      envMode: "worktree",
    });
    assert.strictEqual(requests[0]?.intent?.envMode, "worktree");
    assert.strictEqual(requests[0]?.intent?.wandOverride, true);
    assert.isUndefined(requests[0]?.intent?.projectId);
    assert.isUndefined(requests[0]?.intent?.modelSelection);
    assert.isUndefined(requests[0]?.intent?.effort);
    await controller.submit({
      ...base,
      revision: 2,
      explicitProject: true,
      explicitModel: true,
      explicitEffort: true,
    });
    assert.strictEqual(requests[1]?.intent?.projectId, base.projectId);
    assert.deepStrictEqual(requests[1]?.intent?.modelSelection, modelSelection);
    assert.strictEqual(requests[1]?.intent?.effort, "high");
    await controller.submit({ ...base, revision: 3, source: "agent" });
    assert.isUndefined(requests[2]?.intent?.wandOverride);

    assert.deepStrictEqual(requests[0]?.intent?.composerModel, modelSelection);
    // A draft that has no model yet holds a blank one, and the server refuses the whole check for it.
    const undecided = { ...base, modelSelection: { ...modelSelection, model: "" } };
    await controller.submit({ ...undecided, revision: 4 });
    assert.isUndefined(requests[3]?.intent?.composerModel);
    await controller.submit({ ...undecided, revision: 5, composerModel: modelSelection });
    assert.deepStrictEqual(requests[4]?.intent?.composerModel, modelSelection);
  });

  it("returns the authenticated assessment with sends and review", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const projectId = ProjectId.make("project-a");
    const fill = {
      projectId,
      envMode: "local" as const,
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        options: [
          { id: "reasoningEffort", value: "medium" },
          { id: "someSupportedOption", value: true },
        ],
      },
      effort: "high",
    };
    const decisions = [{ stage: "route" as const, latencyMs: 3, questionCount: 1, optionCount: 2 }];
    const input = {
      draftKey: "draft-result",
      revision: 1,
      text: "Please preserve this complete prompt alongside the assessment metadata",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-v1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
    };
    const assess =
      (outcome: "send" | "propose") =>
      async ({ input: request }: { readonly input: MagicComposerAssessInput }) =>
        AsyncResult.success({
          outcome,
          segments: [],
          fill,
          decisions,
          ...(outcome === "propose"
            ? {
                tasks: [
                  {
                    id: "task-1",
                    title: "Route task",
                    text: "Route task",
                    destination: {
                      _tag: "thread" as const,
                      threadId: ThreadId.make("thread-b"),
                      projectId,
                      title: "Thread B",
                    },
                    confidence: 0.9,
                  },
                ],
              }
            : {}),
          latencyMs: 4,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
        });
    const sent = await createMagicComposerFinalSendController().submit({
      ...input,
      envMode: "worktree",
      projectId,
      modelSelection: fill.modelSelection,
      effort: "low",
      explicitProject: true,
      explicitModel: true,
      explicitEffort: true,
      assess: assess("send"),
    });
    assert.strictEqual(sent._tag, "send-here");
    if (sent._tag === "send-here") {
      assert.deepStrictEqual(sent.assessment?.decisions, decisions);
      assert.isUndefined(sent.assessment?.fill);
    }

    const reviewed = await createMagicComposerFinalSendController().submit({
      ...input,
      explicitEffort: true,
      effort: "high",
      assess: assess("propose"),
    });
    assert.strictEqual(reviewed._tag, "review");
    if (reviewed._tag === "review") {
      assert.deepStrictEqual(reviewed.assessment?.decisions, decisions);
      assert.deepStrictEqual(reviewed.assessment?.fill, {
        projectId,
        envMode: "local",
        modelSelection: {
          ...fill.modelSelection,
          options: [
            { id: "reasoningEffort", value: "high" },
            { id: "someSupportedOption", value: true },
          ],
        },
      });
    }
  });

  it("debounces live-fill, drops stale responses, and respects explicit picks", async () => {
    vi.useFakeTimers();
    try {
      const calls: MagicComposerAssessInput[] = [];
      const applied: MagicComposerDraftFill[] = [];
      const assess = async ({ input }: { readonly input: MagicComposerAssessInput }) => {
        calls.push(input);
        return AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          fill: {
            projectId: ProjectId.make("proj-api"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-opus-5-5",
            },
          },
          latencyMs: 12,
        });
      };
      const controller = createMagicLiveFillController({ delayMs: 900 });

      // Replaced before the pause, so this prompt never reaches assess.
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "hi",
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });

      // Rapid updates coalesce into the second prompt.
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "First draft prompt that gets replaced",
        projectId: ProjectId.make("proj-web"),
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "Refactor the Postgres connection pool in API server",
        projectId: ProjectId.make("proj-web"),
        explicit: { effort: true },
        wandOverride: true,
        assess,
        onApply: (fill) => applied.push(fill),
      });

      await vi.advanceTimersByTimeAsync(900);

      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0]?.text, "Refactor the Postgres connection pool in API server");
      assert.strictEqual(calls[0]?.dryRun, true);
      assert.isUndefined(calls[0]?.intent);
      assert.deepStrictEqual(applied, [{ projectId: ProjectId.make("proj-api") }]);

      // Cancelling before debounce fires prevents any request.
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "Another long prompt that gets cancelled immediately",
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });
      controller.cancel();
      await vi.advanceTimersByTimeAsync(900);
      assert.strictEqual(calls.length, 1);

      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "Refactor",
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });
      await vi.advanceTimersByTimeAsync(900);
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[1]?.text, "Refactor");
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates every prepared group before committing any routed task", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const prepared = {
      actionId: "action-a",
      revision: 2,
      environmentId,
      preparedId: "prepared-000000000000000000000000000000",
    };
    const task = (id: string) => ({
      id,
      title: id,
      text: `Task ${id}`,
      destination: { _tag: "here" as const },
      confidence: 0.9,
    });
    const tasks = [task("one"), task("two")];
    const review = {
      _tag: "review" as const,
      draftKey: "draft-a",
      revision: 2,
      actionId: "action-a",
      environmentId,
      text: "Do both tasks",
      tasks,
      rawTasks: tasks,
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks,
        latencyMs: 1,
        actionId: "action-a",
        revision: 2,
        environmentId,
        prepared,
      },
      launchContext: {},
      needsConfirmation: false,
      autoApply: true,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    const calls: string[] = [];
    const outcome = await createMagicComposerDeliveryController().deliver({
      review,
      groups: [
        { reference: prepared, taskIds: ["one"] },
        { reference: prepared, taskIds: ["two"] },
      ],
      isCurrent: () => true,
      deliver: async (_target, input) => {
        calls.push(`${input.operation}:${input.taskIds?.[0] ?? ""}`);
        if (input.operation === "validate") {
          return {
            reference: prepared,
            operation: "validate",
            status: "valid",
            replayed: false,
            tasks: input.taskIds!.map((taskId) => ({
              taskId,
              status: "not-sent" as const,
              replayed: false,
            })),
          };
        }
        return {
          reference: prepared,
          operation: "commit",
          status: "committed",
          replayed: false,
          tasks: input.taskIds!.map((taskId) => ({
            taskId,
            status: "accepted" as const,
            replayed: false,
          })),
        };
      },
    });
    assert.deepStrictEqual(calls, ["validate:one", "validate:two", "commit:one", "commit:two"]);
    assert.deepStrictEqual(
      outcome.receipts.map(({ status }) => status),
      ["accepted", "accepted"],
    );
    assert.deepStrictEqual(outcome.unsentText, []);
  });

  it("keeps the task unsent when the repository head changes after review", async () => {
    const source = EnvironmentId.make("env-source");
    const target = EnvironmentId.make("env-target");
    const projectId = ProjectId.make("project-a");
    const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    const proof = (environmentId: EnvironmentId, head: string) => ({
      candidateId: "candidate-000000000000000000000000000000",
      environmentId,
      projectId,
      modelSelection: selection,
      repositoryKeyHash: "a".repeat(64),
      branch: "main",
      head,
      checkedAt: 10,
      quotaState: "available" as const,
      available: true,
    });
    const sourceProof = proof(source, "b".repeat(40));
    const targetProof = proof(target, "b".repeat(40));
    const task = {
      id: "task-a",
      title: "Task A",
      text: "Keep this exact task unsent",
      destination: { _tag: "new" as const, projectId },
      environmentId: target,
      modelSelection: selection,
      confidence: 0.9,
    };
    const prepared = {
      actionId: "action-a",
      revision: 2,
      environmentId: source,
      preparedId: "prepared-000000000000000000000000000000",
    };
    const review = {
      _tag: "review" as const,
      draftKey: "draft-a",
      revision: 2,
      actionId: "action-a",
      environmentId: source,
      text: task.text,
      tasks: [task],
      rawTasks: [task],
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks: [task],
        latencyMs: 1,
        actionId: "action-a",
        revision: 2,
        environmentId: source,
        prepared,
      },
      destinationPlan: {
        tasks: [task],
        destinations: [
          {
            taskId: task.id,
            environmentId: target,
            reason: "balanced" as const,
            sourceProof,
            targetProof,
          },
        ],
      },
      launchContext: {
        modelSelection: selection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        workspaceStrategy: { type: "root" as const },
        creationSource: "web" as const,
      },
      needsConfirmation: true,
      autoApply: false,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    let prepareCalls = 0;
    let deliverCalls = 0;
    const outcome = await createMagicComposerDeliveryController().deliver({
      review,
      isCurrent: () => true,
      candidate: async (environmentId) =>
        environmentId === source ? proof(source, "c".repeat(40)) : proof(target, "b".repeat(40)),
      prepareNew: async () => {
        prepareCalls += 1;
        throw new Error("stale proof must prevent remote text");
      },
      deliver: async () => {
        deliverCalls += 1;
        throw new Error("stale proof must prevent commit");
      },
    });
    assert.strictEqual(prepareCalls, 0);
    assert.strictEqual(deliverCalls, 0);
    assert.deepStrictEqual(outcome.unsentText, [task.text]);
  });

  it("retries only a not-sent group with its original ordered IDs and no revalidation", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const prepared = {
      actionId: "action-a",
      revision: 2,
      environmentId,
      preparedId: "prepared-000000000000000000000000000000",
    };
    const tasks = ["one", "two"].map((id) => ({
      id,
      title: id,
      text: `Task ${id}`,
      destination: { _tag: "here" as const },
      confidence: 0.9,
    }));
    const review = {
      _tag: "review" as const,
      draftKey: "draft-a",
      revision: 2,
      actionId: "action-a",
      environmentId,
      text: "Do both tasks",
      tasks,
      rawTasks: tasks,
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks,
        latencyMs: 1,
        actionId: "action-a",
        revision: 2,
        environmentId,
        prepared,
      },
      launchContext: {},
      needsConfirmation: false,
      autoApply: true,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    const groups = [{ reference: prepared, taskIds: ["one", "two"] }];
    const originalDelivery = {
      taskId: "one",
      status: "accepted" as const,
      replayed: false,
      threadId: ThreadId.make("thread-one"),
    };
    const controller = createMagicComposerDeliveryController();
    const previous = await controller.deliver({
      review,
      groups,
      isCurrent: () => true,
      deliver: async (_target, input) => {
        if (input.operation === "validate") {
          return {
            reference: prepared,
            operation: "validate",
            status: "valid",
            replayed: false,
            tasks: input.taskIds!.map((taskId) => ({
              taskId,
              status: "not-sent" as const,
              replayed: false,
            })),
          };
        }
        return {
          reference: prepared,
          operation: "commit",
          status: "committed",
          replayed: false,
          tasks: [
            originalDelivery,
            {
              taskId: "two",
              status: "not-sent" as const,
              replayed: false,
            },
          ],
        };
      },
    });
    const calls: string[] = [];
    const result = await controller.retry(
      {
        review,
        groups,
        isCurrent: () => true,
        deliver: async (_target, input) => {
          calls.push(`${input.operation}:${input.taskIds?.join(",")}`);
          return {
            reference: prepared,
            operation: "commit",
            status: "committed",
            replayed: true,
            tasks: input.taskIds!.map((taskId) => ({
              taskId,
              status: "not-sent" as const,
              replayed: true,
            })),
          };
        },
      },
      previous,
    );
    assert.deepStrictEqual(calls, ["commit:one,two"]);
    assert.deepStrictEqual(
      result.receipts.map(({ status }) => status),
      ["accepted", "not-sent"],
    );
    assert.strictEqual(result.receipts[0]?.delivery, originalDelivery);

    let current = true;
    const lateCalls: string[] = [];
    const late = await controller.retry(
      {
        review,
        groups,
        isCurrent: () => current,
        deliver: async (_target, input) => {
          lateCalls.push(input.operation);
          if (input.operation === "commit") {
            current = false;
            throw new Error("commit reply was lost after dispatch");
          }
          return {
            reference: prepared,
            operation: "status",
            status: "committed",
            replayed: true,
            tasks: input.taskIds!.map((taskId) => ({
              taskId,
              status: "accepted" as const,
              replayed: true,
            })),
          };
        },
      },
      result,
    );
    assert.deepStrictEqual(lateCalls, ["commit", "status"]);
    assert.deepStrictEqual(
      late.receipts.map(({ status }) => status),
      ["accepted", "accepted"],
    );

    let staleCalls = 0;
    const stale = await controller.retry(
      {
        review: { ...review, text: "Changed draft" },
        isCurrent: () => true,
        deliver: async () => {
          staleCalls += 1;
          throw new Error("stale review must not dispatch");
        },
      },
      result,
    );
    assert.strictEqual(staleCalls, 0);
    assert.deepStrictEqual(stale, result);
  });

  it("refreshes only unresolved receipts and preserves accepted proof if status fails", async () => {
    const environmentId = EnvironmentId.make("env-status");
    const prepared = {
      actionId: "action-status",
      revision: 1,
      environmentId,
      preparedId: "prepared-status-000000000000000000000000",
    };
    const tasks = ["accepted", "unsent", "uncertain"].map((id) => ({
      id,
      title: id,
      text: `${id} text`,
      destination: { _tag: "here" as const },
      confidence: 0.9,
    }));
    const review = {
      _tag: "review" as const,
      draftKey: "draft-status",
      revision: 1,
      actionId: "action-status",
      environmentId,
      text: "Both tasks",
      tasks,
      rawTasks: tasks,
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks,
        latencyMs: 1,
        actionId: "action-status",
        revision: 1,
        environmentId,
        prepared,
      },
      launchContext: {},
      needsConfirmation: false,
      autoApply: true,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    const accepted = {
      taskId: "accepted",
      status: "accepted" as const,
      replayed: false,
      threadId: ThreadId.make("thread-accepted"),
    };
    const controller = createMagicComposerDeliveryController();
    const previous = await controller.deliver({
      review,
      groups: [{ reference: prepared, taskIds: ["accepted", "unsent", "uncertain"] }],
      isCurrent: () => true,
      deliver: async (_target, input) => {
        if (input.operation === "validate") {
          return {
            reference: prepared,
            operation: "validate",
            status: "valid",
            replayed: false,
            tasks: input.taskIds!.map((taskId) => ({
              taskId,
              status: "not-sent" as const,
              replayed: false,
            })),
          };
        }
        return {
          reference: prepared,
          operation: "commit",
          status: "committed",
          replayed: false,
          tasks: [
            accepted,
            {
              taskId: "unsent",
              status: "not-sent" as const,
              replayed: false,
            },
            {
              taskId: "uncertain",
              status: "uncertain" as const,
              replayed: false,
            },
          ],
        };
      },
    });
    let statusIds: ReadonlyArray<string> = [];
    const refreshed = await controller.status(
      {
        review,
        isCurrent: () => true,
        deliver: async (_target, input) => {
          statusIds = input.taskIds ?? [];
          throw new Error("server unavailable");
        },
      },
      previous,
    );
    assert.deepStrictEqual(statusIds, ["accepted", "unsent", "uncertain"]);
    assert.strictEqual(refreshed.receipts[0], previous.receipts[0]);
    assert.strictEqual(refreshed.receipts[0]?.delivery, accepted);
    assert.strictEqual(refreshed.receipts[1]?.status, "not-sent");
    assert.strictEqual(refreshed.receipts[2]?.status, "unresolved");
    assert.deepStrictEqual(refreshed.unsentText, ["unsent text"]);
    assert.deepStrictEqual(refreshed.unresolvedText, ["uncertain text"]);
  });

  it("does not dispatch blocked, stale, or duplicate tasks", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const prepared = {
      actionId: "action-dep",
      revision: 1,
      environmentId,
      preparedId: "prepared-dep-00000000000000000000000000",
    };
    const task = (id: string, dependsOn?: readonly string[]) =>
      ({
        id,
        title: id,
        text: id,
        destination: { _tag: "here" as const },
        confidence: 0.9,
        ...(dependsOn === undefined ? {} : { dependsOn }),
      }) as MagicComposerDeliveryOutcome["review"]["tasks"][number];
    const tasks = [task("root"), task("next", ["root"])];
    const review = {
      _tag: "review" as const,
      draftKey: "draft-dep",
      revision: 1,
      actionId: "action-dep",
      environmentId,
      text: "root next",
      tasks,
      rawTasks: tasks,
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks,
        latencyMs: 1,
        actionId: "action-dep",
        revision: 1,
        environmentId,
        prepared,
      },
      launchContext: {},
      needsConfirmation: false,
      autoApply: false,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    };
    const deliverFor = (acceptRoot: boolean) => {
      const calls: string[] = [];
      return {
        calls,
        deliver: async (
          _target: EnvironmentId,
          input: { operation: string; taskIds?: ReadonlyArray<string> },
        ) => {
          calls.push(`${input.operation}:${input.taskIds?.join(",")}`);
          const accepted = input.operation === "commit" && acceptRoot;
          return {
            reference: prepared,
            operation: input.operation === "validate" ? ("validate" as const) : ("commit" as const),
            status: input.operation === "validate" ? ("valid" as const) : ("committed" as const),
            replayed: false,
            tasks: (input.taskIds ?? []).map((taskId) => ({
              taskId,
              status: (accepted ? "accepted" : "not-sent") as "accepted" | "not-sent",
              replayed: false,
            })),
          };
        },
      };
    };
    const blocked = deliverFor(false);
    await createMagicComposerDeliveryController().deliver({
      review,
      isCurrent: () => true,
      deliver: blocked.deliver,
    });
    assert.deepStrictEqual(blocked.calls, ["validate:root,next", "commit:root,next"]);

    const ready = deliverFor(true);
    const delivered = await createMagicComposerDeliveryController().deliver({
      review,
      isCurrent: () => true,
      deliver: ready.deliver,
    });
    assert.deepStrictEqual(ready.calls, ["validate:root,next", "commit:root,next"]);
    assert.deepStrictEqual(
      delivered.receipts.map((receipt) => receipt.status),
      ["accepted", "accepted"],
    );

    let staleCalls = 0;
    const stale = await createMagicComposerDeliveryController().deliver({
      review: { ...review, actionId: "stale-action" },
      isCurrent: () => true,
      deliver: async () => {
        staleCalls += 1;
        throw new Error("stale action must not dispatch");
      },
    });
    assert.strictEqual(staleCalls, 0);
    assert.deepStrictEqual(
      stale.receipts.map((receipt) => receipt.status),
      ["not-sent", "not-sent"],
    );

    let duplicateCalls = 0;
    const duplicate = await createMagicComposerDeliveryController().deliver({
      review: {
        ...review,
        tasks: [task("root"), task("root")],
        rawTasks: [task("root"), task("root")],
      },
      isCurrent: () => true,
      deliver: async () => {
        duplicateCalls += 1;
        throw new Error("duplicate tasks must not dispatch");
      },
    });
    assert.strictEqual(duplicateCalls, 0);
    assert.deepStrictEqual(
      duplicate.receipts.map((receipt) => receipt.status),
      ["not-sent", "not-sent"],
    );
  });

  it("rejects a forward or missing dependency before delivery", async () => {
    const environmentId = EnvironmentId.make("env-final");
    const prepared = {
      actionId: "action-bad-dep",
      revision: 1,
      environmentId,
      preparedId: "prepared-bad-dep-0000000000000000000000",
    };
    const task = (id: string, dependsOn?: readonly string[]) => ({
      id,
      title: id,
      text: id,
      destination: { _tag: "here" as const },
      confidence: 0.9,
      ...(dependsOn === undefined ? {} : { dependsOn: [...dependsOn] }),
    });
    const reviewFor = (tasks: ReturnType<typeof task>[]) => ({
      _tag: "review" as const,
      draftKey: "draft-bad-dep",
      revision: 1,
      actionId: prepared.actionId,
      environmentId,
      text: "bad dependency",
      tasks,
      rawTasks: tasks,
      assessment: {
        outcome: "propose" as const,
        segments: [],
        tasks,
        latencyMs: 1,
        prepared,
        actionId: prepared.actionId,
        revision: prepared.revision,
        environmentId,
      },
      launchContext: {},
      needsConfirmation: false,
      autoApply: false,
      undoMs: MAGIC_ROUTE_UNDO_MS,
    });
    for (const tasks of [
      [task("t1", ["t2"]), task("t2")],
      [task("t1"), task("t2", ["missing"])],
    ]) {
      let calls = 0;
      const outcome = await createMagicComposerDeliveryController().deliver({
        review: reviewFor(tasks),
        isCurrent: () => true,
        deliver: async () => {
          calls += 1;
          throw new Error("invalid dependencies must not dispatch");
        },
      });
      assert.strictEqual(calls, 0);
      assert.deepStrictEqual(outcome.preflightRefusal, {});
      assert.deepStrictEqual(
        outcome.receipts.map((receipt) => receipt.status),
        ["not-sent", "not-sent"],
      );
    }
  });
});

describe("magicComposer session", () => {
  it("guards repeated normal sends while an accepted handoff is pending", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let count = 0;
    let started!: () => void;
    let finish!: () => void;
    const startedPromise = new Promise<void>((resolve) => (started = resolve));
    const pendingSend = new Promise<"handed-off">(
      (resolve) => (finish = () => resolve("handed-off")),
    );
    const session = createMagicComposerSession({
      sendHere: async () => {
        count += 1;
        started();
        return pendingSend;
      },
      transport: {
        deliver: async () => {
          throw new Error("unused");
        },
      },
    });
    const input = {
      draftKey: "draft-session",
      revision: 1,
      text: "A long prompt that should be handed to the existing thread once",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: false,
      source: "user" as const,
      assess: async () => {
        throw new Error("assessment must be bypassed");
      },
    };

    const first = session.submit(input);
    await startedPromise;
    assert.strictEqual(session.cancel(), false);
    await session.submit(input);
    assert.strictEqual(count, 1);
    finish();
    await first;
    assert.strictEqual(session.getSnapshot().status, "handed-off");
    session.dispose();
  });

  it("keeps the latest send decision on the same draft and environment only", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    const session = createMagicComposerSession({
      sendHere: async () => "handed-off" as const,
      transport: {
        deliver: async () => {
          throw new Error("unused");
        },
      },
    });
    const input = {
      draftKey: "draft-latest-decision",
      revision: 1,
      text: "A request that receives a direct engine decision",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) =>
        AsyncResult.success({
          outcome: "send" as const,
          segments: [],
          decisions: [{ stage: "route" as const, latencyMs: 7, questionCount: 1, optionCount: 2 }],
          latencyMs: 9,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
        }),
    };

    await session.submit(input);
    session.sync({ ...input, revision: 2, text: "" });
    const display = magicComposerSessionDisplay(session.getSnapshot());
    assert.strictEqual(display.decisions[0]?.latencyMs, 7);
    assert.strictEqual(display.detachedSendReceipt?.environmentId, environmentId);
    assert.strictEqual(display.detachedSendReceipt?.draftKey, input.draftKey);

    session.sync({ ...input, draftKey: "another-draft", revision: 1 });
    assert.deepStrictEqual(magicComposerSessionDisplay(session.getSnapshot()).decisions, []);
    session.dispose();
  });

  it("keeps showStatus false while a bypassed send is in flight", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let showStatusDuringSend: boolean | undefined;
    let session!: ReturnType<typeof createMagicComposerSession>;
    session = createMagicComposerSession({
      sendHere: async () => {
        showStatusDuringSend = magicComposerSessionDisplay(session.getSnapshot()).showStatus;
        return "accepted" as const;
      },
      transport: {
        deliver: async () => {
          throw new Error("delivery must not run");
        },
      },
    });
    await session.submit({
      draftKey: "draft-bypass-sending",
      revision: 1,
      text: "Hello from disabled magic composer",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: false,
      canAssess: true,
      source: "user" as const,
      assess: async () => {
        throw new Error("assessment must not run");
      },
    });
    assert.strictEqual(showStatusDuringSend, false);
    assert.strictEqual(magicComposerSessionDisplay(session.getSnapshot()).showStatus, false);
    session.dispose();
  });

  it("sets the undo guard before publishing and preserves the current text on undo", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let timerCallback: (() => void) | undefined;
    let sentText = "";
    let session!: ReturnType<typeof createMagicComposerSession>;
    session = createMagicComposerSession({
      sendHere: async (outcome) => {
        sentText = outcome.text;
        return "handed-off" as const;
      },
      transport: {
        deliver: async () => {
          throw new Error("unused");
        },
      },
      setTimer: (callback) => {
        timerCallback = callback;
        return {} as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {},
    });
    const input = {
      draftKey: "draft-session",
      revision: 2,
      text: "Please split this complete request into one new task",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) =>
        AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          tasks: [
            {
              id: "task-a",
              title: "Task A",
              text: "A task",
              destination: { _tag: "new" as const, projectId },
              confidence: 0.95,
            },
          ],
          latencyMs: 1,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
          autoApply: true,
        }),
    };
    let cancelFromSubscriber = true;
    const unsubscribe = session.subscribe(() => {
      if (cancelFromSubscriber && session.getSnapshot().outcome?._tag === "review") {
        cancelFromSubscriber = false;
        session.cancel();
      }
    });
    await session.submit(input);
    timerCallback?.();
    assert.strictEqual(sentText, "");
    unsubscribe();
    session.sync(input);
    await session.submit(input);
    const identity = {
      draftKey: input.draftKey,
      revision: input.revision,
      text: input.text,
      environmentId,
    };
    assert.strictEqual(await session.undo(identity), "handed-off");
    assert.strictEqual(sentText, input.text);
    session.dispose();
  });

  it("keeps engine decision metadata and blocks dispatch after disposal", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let calls = 0;
    const session = createMagicComposerSession({
      sendHere: async () => "handed-off" as const,
      transport: {
        deliver: async () => {
          calls += 1;
          throw new Error("must not dispatch");
        },
      },
      setTimer: (callback) => {
        timerCallback = callback;
        return {} as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {},
    });
    let timerCallback: (() => void) | undefined;
    const input = {
      draftKey: "draft-session",
      revision: 3,
      text: "Please keep this complete request available for an explicit review",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) =>
        AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          tasks: [
            {
              id: "here",
              title: "Here",
              text: "Keep here",
              destination: { _tag: "new" as const, projectId },
              confidence: 0.96,
            },
          ],
          latencyMs: 3,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
          autoApply: false,
          decisions: [{ stage: "route" as const, latencyMs: 1, questionCount: 0, optionCount: 0 }],
        }),
    };
    await session.submit(input);
    assert.strictEqual(magicComposerSessionDisplay(session.getSnapshot()).decisions.length, 1);
    session.dispose();
    timerCallback?.();
    await session.confirm();
    assert.strictEqual(calls, 0);
  });

  it("confirms independent tasks only and keeps dependent text out of delivery retries", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let prepared = {
      actionId: "action-session",
      revision: 4,
      environmentId,
      preparedId: "prepared-000000000000000000000000000000",
    };
    const calls: Array<{ operation: string; taskIds: ReadonlyArray<string> }> = [];
    const session = createMagicComposerSession({
      sendHere: async () => "handed-off" as const,
      transport: {
        deliver: async (_environmentId, request) => {
          const taskIds = request.taskIds ?? [];
          calls.push({ operation: request.operation, taskIds });
          return request.operation === "validate"
            ? {
                reference: prepared,
                operation: "validate" as const,
                status: "valid" as const,
                replayed: false,
                tasks: taskIds.map((taskId) => ({
                  taskId,
                  status: "not-sent" as const,
                  replayed: false,
                })),
              }
            : {
                reference: prepared,
                operation: "commit" as const,
                status: "committed" as const,
                replayed: false,
                tasks: taskIds.map((taskId) => ({
                  taskId,
                  status: "accepted" as const,
                  replayed: false,
                })),
              };
        },
      },
    });
    const input = {
      draftKey: "draft-mixed",
      revision: 4,
      text: "Do an independent fix, then retain the dependent work for later",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) => {
        const tasks = [
          {
            id: "independent",
            title: "Independent",
            text: "Independent slice",
            relation: "independent" as const,
          },
          {
            id: "dependent",
            title: "Dependent",
            text: "Dependent slice",
            relation: "sequence" as const,
          },
        ].map((task) => ({
          ...task,
          destination: { _tag: "new" as const, projectId },
          confidence: 0.96,
        }));
        prepared = {
          ...prepared,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
        };
        return AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          tasks,
          latencyMs: 2,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
          prepared,
          autoApply: true,
        });
      },
    };
    await session.submit(input);
    assert.strictEqual(session.getSnapshot().status, "review");
    const delivered = await session.confirmIndependent();
    assert.deepStrictEqual(calls, [
      { operation: "validate", taskIds: ["independent"] },
      { operation: "commit", taskIds: ["independent"] },
    ]);
    assert.deepStrictEqual(session.getSnapshot().remainingText, ["Dependent slice"]);
    assert.deepStrictEqual(
      delivered?.review.tasks.map(({ id }) => id),
      ["independent"],
    );
    await session.retry();
    assert.strictEqual(calls.filter(({ operation }) => operation === "commit").length, 1);
    assert.deepStrictEqual(session.getSnapshot().remainingText, ["Dependent slice"]);
    session.dispose();
  });

  it("leaves a held draft unsent when send-here or retry is requested", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let sent = 0;
    let delivered = 0;
    let assessed = 0;
    const session = createMagicComposerSession({
      sendHere: async () => {
        sent += 1;
        return "handed-off" as const;
      },
      transport: {
        deliver: async () => {
          delivered += 1;
          throw new Error("hold must not deliver");
        },
      },
      setTimer: () => {
        throw new Error("hold must not schedule work");
      },
      clearTimer: () => {},
    });
    const input = {
      draftKey: "draft-hold",
      revision: 1,
      text: "Refactor",
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) => {
        assessed += 1;
        return AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          tasks: [
            {
              id: "task",
              title: "Task",
              text: "Refactor",
              destination: { _tag: "new" as const, projectId },
              confidence: 0.99,
            },
          ],
          latencyMs: 1,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
          autoApply: true,
          needsConfirmation: false,
          disposition: "hold",
          undoMs: 0,
        } as MagicComposerAssessResult);
      },
    };
    const result = await session.submit(input);
    assert.strictEqual(result._tag, "retry");
    if (result._tag === "retry") {
      assert.strictEqual(result.reason, "hold");
      assert.strictEqual(result.text, input.text);
    }
    const identity = {
      draftKey: input.draftKey,
      revision: input.revision,
      text: input.text,
      environmentId,
    };
    const display = magicComposerSessionDisplay(session.getSnapshot());
    assert.strictEqual(session.getSnapshot().status, "retry");
    assert.strictEqual(display.reason, "hold");
    assert.strictEqual(display.actions.sendHere, false);
    assert.strictEqual(display.actions.retryAssessment, false);
    assert.strictEqual(await session.sendHere(identity), "ignored");
    assert.strictEqual(await session.retrySendHere(identity), "ignored");
    assert.strictEqual(await session.confirm(), undefined);
    assert.strictEqual(await session.retry(), undefined);
    assert.strictEqual((await session.submit(input))._tag, "ignored");
    assert.strictEqual(assessed, 1);
    assert.strictEqual(sent, 0);
    assert.strictEqual(delivered, 0);
    session.dispose();
  });

  it("uses an explicit server undo window, including zero, and drops it when the draft changes", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    const preparedId = "prepared-undo-000000000000000000000000";
    const openSession = () => {
      let delayMs: number | undefined;
      let timerCallback: (() => void) | undefined;
      const calls: string[] = [];
      const session = createMagicComposerSession({
        sendHere: async () => "handed-off" as const,
        transport: {
          deliver: async (_target, request) => {
            calls.push(request.operation);
            const taskIds = request.taskIds ?? [];
            return request.operation === "validate"
              ? {
                  reference: request.reference,
                  operation: "validate" as const,
                  status: "valid" as const,
                  replayed: false,
                  tasks: taskIds.map((taskId) => ({
                    taskId,
                    status: "not-sent" as const,
                    replayed: false,
                  })),
                }
              : {
                  reference: request.reference,
                  operation: "commit" as const,
                  status: "committed" as const,
                  replayed: false,
                  tasks: taskIds.map((taskId) => ({
                    taskId,
                    status: "accepted" as const,
                    replayed: false,
                  })),
                };
          },
        },
        now: () => 5_000,
        setTimer: (callback, delay) => {
          timerCallback = callback;
          delayMs = delay;
          return { delay } as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: () => {
          timerCallback = undefined;
        },
      });
      return {
        session,
        calls,
        delay: () => delayMs,
        fire: () => timerCallback?.(),
        pending: () => timerCallback,
      };
    };
    const inputFor = (revision: number, undoMs: number | undefined, text: string) => ({
      draftKey: "draft-undo",
      revision,
      text,
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
      assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) =>
        AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          tasks: [
            {
              id: "independent",
              title: "Independent",
              text: "Independent",
              relation: "independent" as const,
              destination: { _tag: "here" as const },
              confidence: 0.99,
            },
            {
              id: "later",
              title: "Later",
              text: "Later",
              relation: "sequence" as const,
              destination: { _tag: "here" as const },
              confidence: 0.99,
            },
          ],
          latencyMs: 2,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
          prepared: {
            actionId: request.intent!.actionId,
            revision: request.intent!.revision,
            environmentId: request.intent!.environmentId,
            preparedId,
          },
          autoApply: true,
          needsConfirmation: false,
          disposition: "send",
          undoAction: "sendHere",
          allowSendHere: true,
          ...(undoMs === undefined ? {} : { undoMs }),
          rulesRevision: "rules-7",
          openDestination: false,
          decisions: [
            {
              stage: "route" as const,
              participant: "agent",
              model: "fast-router",
              latencyMs: 3,
              questionCount: 1,
              optionCount: 2,
              choices: [{ question: "Where", options: ["Here", "Away"], selected: "Away" }],
            },
          ],
        } as MagicComposerAssessResult),
    });

    const zero = openSession();
    const prompt = "Route this mixed request after the server undo window";
    await zero.session.submit(inputFor(1, 0, prompt));
    assert.strictEqual(zero.session.getSnapshot().status, "holding");
    assert.strictEqual(zero.delay(), 0);
    assert.strictEqual(zero.session.getSnapshot().undoUntil, 5_000);
    const display = magicComposerSessionDisplay(zero.session.getSnapshot());
    assert.strictEqual(display.rulesRevision, "rules-7");
    assert.strictEqual(display.openDestination, false);
    assert.strictEqual(display.disposition, "send");
    assert.strictEqual(display.undoAction, "sendHere");
    assert.strictEqual(display.allowSendHere, true);
    assert.strictEqual(display.decisions[0]?.participant, "agent");
    assert.strictEqual(display.decisions[0]?.model, "fast-router");
    assert.deepStrictEqual(display.decisions[0]?.choices, [
      { question: "Where", options: ["Here", "Away"], selected: "Away" },
    ]);
    assert.strictEqual((await zero.session.submit(inputFor(1, 0, prompt)))._tag, "ignored");
    zero.fire();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepStrictEqual(zero.calls, ["validate", "commit"]);
    zero.session.dispose();

    const replaced = openSession();
    await replaced.session.submit(inputFor(2, 0, prompt));
    const expired = replaced.pending();
    replaced.session.sync(inputFor(3, 0, `${prompt} edited`));
    expired?.();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepStrictEqual(replaced.calls, []);
    replaced.session.dispose();

    const legacy = openSession();
    await legacy.session.submit(inputFor(4, undefined, prompt));
    assert.strictEqual(legacy.delay(), MAGIC_ROUTE_UNDO_MS);
    legacy.session.dispose();
  });

  it("delivers a send disposition away from this thread behind the undo timer", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let sent = 0;
    let timerCallback: (() => void) | undefined;
    const payloads: Array<{
      operation: string;
      taskIds: ReadonlyArray<string>;
      confirmed?: boolean;
    }> = [];
    const session = createMagicComposerSession({
      sendHere: async () => {
        sent += 1;
        return "handed-off" as const;
      },
      transport: {
        deliver: async (_target, request) => {
          const taskIds = request.taskIds ?? [];
          if (request.operation !== "status") {
            payloads.push({
              operation: request.operation,
              taskIds,
              ...(request.confirmed === undefined ? {} : { confirmed: request.confirmed }),
            });
          }
          return request.operation === "validate"
            ? {
                reference: request.reference,
                operation: "validate" as const,
                status: "valid" as const,
                replayed: false,
                tasks: taskIds.map((taskId) => ({
                  taskId,
                  status: "not-sent" as const,
                  replayed: false,
                })),
              }
            : {
                reference: request.reference,
                operation: "commit" as const,
                status: "committed" as const,
                replayed: false,
                tasks: taskIds.map((taskId) => ({
                  taskId,
                  status: "accepted" as const,
                  replayed: false,
                })),
              };
        },
      },
      setTimer: (callback) => {
        timerCallback = callback;
        return {} as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        timerCallback = undefined;
      },
    });
    const text = "Please route this prompt to a new thread instead of sending it here";
    const result = await session.submit({
      draftKey: "draft-send-away",
      revision: 1,
      text,
      environmentId,
      target: { kind: "new", projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user",
      requestKind: "new",
      assess: async ({ input }) => {
        assert.strictEqual(input.intent?.requestKind, "new");
        const prepared = {
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
          preparedId: "prepared-away-000000000000000000000000",
        };
        return AsyncResult.success({
          outcome: "send",
          disposition: "send",
          segments: [],
          tasks: [
            {
              id: "away",
              title: "Away",
              text,
              destination: { _tag: "new", projectId },
              confidence: 0.99,
            },
          ],
          latencyMs: 1,
          actionId: prepared.actionId,
          revision: prepared.revision,
          environmentId: prepared.environmentId,
          prepared,
          autoApply: false,
          needsConfirmation: false,
        } as MagicComposerAssessResult);
      },
    });
    assert.strictEqual(result._tag, "review");
    if (result._tag === "review") {
      assert.strictEqual(result.autoApply, true);
      assert.strictEqual(result.needsConfirmation, false);
      assert.strictEqual(result.tasks[0]?.destination._tag, "new");
    }
    assert.strictEqual(session.getSnapshot().status, "holding");
    assert.strictEqual(sent, 0);
    timerCallback?.();
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(sent, 0);
    assert.deepStrictEqual(
      payloads.map((item) => [item.operation, item.taskIds, item.confirmed]),
      [
        ["validate", ["away"], undefined],
        ["commit", ["away"], undefined],
      ],
    );
    session.dispose();
  });

  it("never arms the undo timer for a review disposition", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let timerCalls = 0;
    const session = createMagicComposerSession({
      sendHere: async () => "handed-off" as const,
      transport: {
        deliver: async () => {
          throw new Error("review disposition must not deliver");
        },
      },
      setTimer: () => {
        timerCalls += 1;
        return {} as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {},
    });
    const result = await session.submit({
      draftKey: "draft-review-hold",
      revision: 1,
      text: "Please wait for an explicit confirmation before this plan runs",
      environmentId,
      target: { kind: "new", projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async ({ input }) =>
        AsyncResult.success({
          outcome: "propose",
          disposition: "review",
          segments: [],
          tasks: [
            {
              id: "away",
              title: "Away",
              text: "Away",
              destination: { _tag: "new", projectId },
              confidence: 0.99,
            },
          ],
          latencyMs: 1,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
          prepared: {
            actionId: input.intent!.actionId,
            revision: input.intent!.revision,
            environmentId: input.intent!.environmentId,
            preparedId: "prepared-review-00000000000000000000000",
          },
          autoApply: true,
          needsConfirmation: false,
          undoMs: 0,
        } as MagicComposerAssessResult),
    });
    assert.strictEqual(result._tag, "review");
    if (result._tag === "review") assert.strictEqual(result.autoApply, false);
    assert.strictEqual(timerCalls, 0);
    assert.strictEqual(session.getSnapshot().status, "review");
    assert.strictEqual(session.getSnapshot().undoUntil, undefined);
    session.dispose();
  });

  it("cancels a keepDraft undo without sending the draft", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let sentText = "";
    let timerCallback: (() => void) | undefined;
    const session = createMagicComposerSession({
      sendHere: async (outcome) => {
        sentText = outcome.text;
        return "handed-off" as const;
      },
      transport: {
        deliver: async () => {
          throw new Error("keepDraft undo must not deliver");
        },
      },
      setTimer: (callback) => {
        timerCallback = callback;
        return {} as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        timerCallback = undefined;
      },
    });
    const text = "Please leave this exact draft in the editor when undo is used";
    await session.submit({
      draftKey: "draft-keep",
      revision: 1,
      text,
      environmentId,
      target: { kind: "new", projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async ({ input }) =>
        AsyncResult.success({
          outcome: "send",
          disposition: "send",
          segments: [],
          tasks: [
            {
              id: "away",
              title: "Away",
              text,
              destination: { _tag: "new", projectId },
              confidence: 0.99,
            },
          ],
          latencyMs: 1,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
          prepared: {
            actionId: input.intent!.actionId,
            revision: input.intent!.revision,
            environmentId: input.intent!.environmentId,
            preparedId: "prepared-keep-000000000000000000000000",
          },
          autoApply: true,
          needsConfirmation: false,
          undoAction: "keepDraft",
        } as MagicComposerAssessResult),
    });
    assert.strictEqual(session.getSnapshot().status, "holding");
    assert.strictEqual(
      await session.undo({
        draftKey: "draft-keep",
        revision: 1,
        text,
        environmentId,
      }),
      "ignored",
    );
    assert.strictEqual(sentText, "");
    assert.strictEqual(timerCallback, undefined);
    assert.strictEqual(session.getSnapshot().outcome, undefined);
    assert.strictEqual(session.getSnapshot().status, "idle");
    session.dispose();
  });

  it("blocks sendHere when the plan sets allowSendHere to false", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let sent = 0;
    const session = createMagicComposerSession({
      sendHere: async () => {
        sent += 1;
        return "handed-off" as const;
      },
      transport: {
        deliver: async () => {
          throw new Error("blocked send-here must not deliver");
        },
      },
    });
    const text = "Please keep this plan from falling back to the current thread";
    const input = {
      draftKey: "draft-no-here",
      revision: 1,
      text,
      environmentId,
      target: { kind: "new" as const, projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user" as const,
    };
    const result = await session.submit({
      ...input,
      assess: async ({ input: request }) =>
        AsyncResult.success({
          outcome: "propose",
          disposition: "review",
          segments: [],
          tasks: [
            {
              id: "away",
              title: "Away",
              text,
              destination: { _tag: "new", projectId },
              confidence: 0.9,
            },
          ],
          latencyMs: 1,
          actionId: request.intent!.actionId,
          revision: request.intent!.revision,
          environmentId: request.intent!.environmentId,
          allowSendHere: false,
          autoApply: true,
          needsConfirmation: false,
        } as MagicComposerAssessResult),
    });
    assert.strictEqual(result._tag, "review");
    const identity = { draftKey: input.draftKey, revision: 1, text, environmentId };
    const display = magicComposerSessionDisplay(session.getSnapshot());
    assert.strictEqual(display.allowSendHere, false);
    assert.strictEqual(display.actions.sendHere, false);
    assert.strictEqual(await session.sendHere(identity), "ignored");
    assert.strictEqual(await session.retrySendHere(identity), "ignored");
    assert.strictEqual(sent, 0);
    assert.strictEqual(session.getSnapshot().outcome?._tag, "review");
    session.dispose();
  });

  it("sends confirmed on an explicit confirm and ignores a second click", async () => {
    const environmentId = EnvironmentId.make("session-env");
    const projectId = ProjectId.make("session-project");
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: Array<{ operation: string; confirmed?: boolean }> = [];
    const session = createMagicComposerSession({
      sendHere: async () => "handed-off" as const,
      transport: {
        deliver: async (_target, request) => {
          const taskIds = request.taskIds ?? [];
          if (request.operation !== "status") {
            calls.push({
              operation: request.operation,
              ...(request.confirmed === undefined ? {} : { confirmed: request.confirmed }),
            });
          }
          if (request.operation === "validate") await waiting;
          return request.operation === "validate"
            ? {
                reference: request.reference,
                operation: "validate" as const,
                status: "valid" as const,
                replayed: false,
                tasks: taskIds.map((taskId) => ({
                  taskId,
                  status: "not-sent" as const,
                  replayed: false,
                })),
              }
            : {
                reference: request.reference,
                operation: "commit" as const,
                status: "committed" as const,
                replayed: false,
                tasks: taskIds.map((taskId) => ({
                  taskId,
                  status: "accepted" as const,
                  replayed: false,
                })),
              };
        },
      },
    });
    await session.submit({
      draftKey: "draft-confirm",
      revision: 1,
      text: "Please deliver this confirmed plan exactly once",
      environmentId,
      target: { kind: "new", projectId },
      settingsKey: "settings-1",
      enabled: true,
      canAssess: true,
      source: "user",
      assess: async ({ input }) =>
        AsyncResult.success({
          outcome: "propose",
          segments: [],
          tasks: [
            {
              id: "here",
              title: "Here",
              text: "Here",
              destination: { _tag: "here" },
              confidence: 0.9,
            },
          ],
          latencyMs: 1,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: input.intent!.environmentId,
          prepared: {
            actionId: input.intent!.actionId,
            revision: input.intent!.revision,
            environmentId: input.intent!.environmentId,
            preparedId: "prepared-confirm-000000000000000000000",
          },
          autoApply: true,
          needsConfirmation: true,
        } as MagicComposerAssessResult),
    });
    assert.strictEqual(session.getSnapshot().status, "review");
    const first = session.confirm();
    const second = session.confirm();
    release();
    const [delivered, again] = await Promise.all([first, second]);
    assert.strictEqual(again, undefined);
    assert.strictEqual(delivered?.receipts[0]?.status, "accepted");
    assert.deepStrictEqual(calls, [
      { operation: "validate", confirmed: true },
      { operation: "commit", confirmed: true },
    ]);
    session.dispose();
  });

  it("previews an existing-thread draft with dryRun before submit", async () => {
    vi.useFakeTimers();
    try {
      const environmentId = EnvironmentId.make("session-env");
      const threadId = ThreadId.make("thread-preview");
      const calls: MagicComposerAssessInput[] = [];
      const session = createMagicComposerSession({
        sendHere: async () => "handed-off" as const,
        transport: {
          deliver: async () => {
            throw new Error("unused");
          },
        },
      });
      const input = {
        draftKey: "draft-preview-existing",
        revision: 1,
        text: "Please preview this existing thread draft before sending",
        environmentId,
        target: { kind: "existing" as const, threadId },
        settingsKey: "settings-1",
        enabled: true,
        canAssess: true,
        previewEnabled: true,
        previewDelayMs: 700,
        assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) => {
          calls.push(request);
          return AsyncResult.success({
            outcome: "propose" as const,
            disposition: "review" as const,
            segments: [],
            decisions: [
              { stage: "route" as const, latencyMs: 4, questionCount: 1, optionCount: 2 },
            ],
            latencyMs: 11,
            rulesRevision: "rules-preview",
          });
        },
      };
      session.sync(input);
      assert.strictEqual(calls.length, 0);
      await vi.advanceTimersByTimeAsync(700);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0]?.dryRun, true);
      assert.isUndefined(calls[0]?.intent);
      assert.deepStrictEqual(calls[0]?.target, { kind: "existing", threadId });
      const snapshot = session.getSnapshot();
      assert.strictEqual(snapshot.status, "idle");
      assert.strictEqual(snapshot.preview?.status, "ready");
      assert.strictEqual(snapshot.preview?.result?.rulesRevision, "rules-preview");
      const display = magicComposerSessionDisplay(snapshot);
      assert.strictEqual(display.preview?.status, "ready");
      assert.strictEqual(display.decisions[0]?.latencyMs, 4);
      assert.strictEqual(display.disposition, "review");
      assert.strictEqual(display.rulesRevision, "rules-preview");
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs preview immediately when Details opens on existing text and caches it", async () => {
    vi.useFakeTimers();
    try {
      const environmentId = EnvironmentId.make("session-env");
      const threadId = ThreadId.make("thread-preview-cache");
      let calls = 0;
      const session = createMagicComposerSession({
        sendHere: async () => "handed-off" as const,
        transport: {
          deliver: async () => {
            throw new Error("unused");
          },
        },
      });
      const input = {
        draftKey: "draft-preview-cache",
        revision: 1,
        text: "Already typed text that should preview as soon as Details opens",
        environmentId,
        target: { kind: "existing" as const, threadId },
        settingsKey: "settings-1",
        enabled: true,
        canAssess: true,
        previewEnabled: false,
        previewDelayMs: 700,
        assess: async () => {
          calls += 1;
          return AsyncResult.success({
            outcome: "send" as const,
            disposition: "send" as const,
            segments: [],
            latencyMs: 3,
            rulesRevision: "rules-cache",
          });
        },
      };
      session.sync(input);
      await vi.advanceTimersByTimeAsync(700);
      assert.strictEqual(calls, 0);
      session.sync({ ...input, previewEnabled: true });
      await vi.advanceTimersByTimeAsync(0);
      assert.strictEqual(calls, 1);
      assert.strictEqual(session.getSnapshot().preview?.status, "ready");
      session.sync({ ...input, previewEnabled: false });
      assert.strictEqual(session.getSnapshot().preview?.status, "ready");
      session.sync({ ...input, previewEnabled: true });
      await vi.advanceTimersByTimeAsync(0);
      assert.strictEqual(calls, 1);
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a stale preview on edit and aborts it when submit starts", async () => {
    vi.useFakeTimers();
    try {
      const environmentId = EnvironmentId.make("session-env");
      const threadId = ThreadId.make("thread-preview-submit");
      const calls: MagicComposerAssessInput[] = [];
      const session = createMagicComposerSession({
        sendHere: async () => "handed-off" as const,
        transport: {
          deliver: async () => {
            throw new Error("unused");
          },
        },
      });
      const input = {
        draftKey: "draft-preview-submit",
        revision: 1,
        text: "First draft text that will be replaced before preview finishes",
        environmentId,
        target: { kind: "existing" as const, threadId },
        settingsKey: "settings-1",
        enabled: true,
        canAssess: true,
        previewEnabled: true,
        previewDelayMs: 700,
        assess: async ({ input: request }: { readonly input: MagicComposerAssessInput }) => {
          calls.push(request);
          if (request.dryRun === true) {
            return AsyncResult.success({
              outcome: "send" as const,
              disposition: "send" as const,
              segments: [],
              latencyMs: 2,
              rulesRevision: request.text,
            });
          }
          return AsyncResult.success({
            outcome: "send" as const,
            segments: [],
            latencyMs: 2,
            actionId: request.intent!.actionId,
            revision: request.intent!.revision,
            environmentId: request.intent!.environmentId,
          });
        },
      };
      session.sync(input);
      await vi.advanceTimersByTimeAsync(700);
      assert.strictEqual(session.getSnapshot().preview?.result?.rulesRevision, input.text);
      const edited = {
        ...input,
        revision: 2,
        text: "Edited draft text that needs a fresh preview assessment",
      };
      session.sync(edited);
      assert.strictEqual(session.getSnapshot().preview, undefined);
      const submitted = session.submit(edited);
      await vi.advanceTimersByTimeAsync(700);
      const result = await submitted;
      assert.strictEqual(result._tag, "send-here");
      assert.strictEqual(
        calls.filter((call) => call.dryRun === true && call.text === edited.text).length,
        0,
      );
      const finalCall = calls.at(-1);
      assert.strictEqual(finalCall?.dryRun, undefined);
      assert.strictEqual(finalCall?.intent?.source, "user");
      assert.strictEqual(finalCall?.text, edited.text);
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("decodes legacy typed and voice submit sources as user", () => {
    const decode = Schema.decodeUnknownSync(MagicComposerSubmitSource);
    assert.strictEqual(decode("typed"), "user");
    assert.strictEqual(decode("voice"), "user");
    assert.strictEqual(decode("user"), "user");
    assert.strictEqual(decode("agent"), "agent");
  });
});
