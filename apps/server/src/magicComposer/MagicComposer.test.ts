import { assert, describe, it } from "@effect/vitest";
import {
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  type MagicComposerRotationEntry,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MagicComposer from "./MagicComposer.ts";
import { rankExecModels, type ExecOption } from "./routing.ts";
import { extractCandidateSegments } from "./segments.ts";

const CLINIC = ProjectId.make("proj-clinic");
const T3 = ProjectId.make("proj-t3");
const CLINIC_THREAD = ThreadId.make("thread-clinic-booking");
const T3_THREAD = ThreadId.make("thread-t3-composer");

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
  readonly answer: ((request: DecisionEngineDecideInput) => DecisionEngineDecideResult) | null;
  readonly requests?: DecisionEngineDecideInput[];
}) {
  return MagicComposer.layer.pipe(
    Layer.provide(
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
    ),
    Layer.provide(
      ServerSettings.layerTest({
        magicComposer: {
          enabled: options.enabled ?? true,
          newThreadEnabled: true,
          autoConfidence: 0.85,
          systemProjectIds: [T3],
          modelRotation: ROTATION,
          allowedEfforts: ["low", "high"],
        },
      }),
    ),
    Layer.provide(
      Layer.succeed(ProjectStore.ProjectStoreV2, {
        listShells: () =>
          Effect.succeed([
            { id: CLINIC, title: "allaclinic", workspaceRoot: "/repos/clinic" },
            { id: T3, title: "T3 Code", workspaceRoot: "/repos/t3code" },
          ]),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ThreadManagementService.ThreadManagementService, {
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed(SHELLS.find((candidate) => candidate.id === threadId) ?? null),
        getThreadRecords: (threadId: ThreadId) =>
          Effect.succeed({
            messages: [
              {
                role: "user",
                createdBy: "user",
                text: OPENINGS[threadId] ?? "",
                createdAt: DateTime.makeUnsafe(0),
              },
            ],
          }),
        getShellSnapshot: (input: { projectId: ProjectId }) =>
          Effect.succeed({
            threads: SHELLS.filter((candidate) => candidate.projectId === input.projectId),
          }),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: "claudeAgent",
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
    ),
  );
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

describe("segments", () => {
  it("extracts numbered bullet segments", () => {
    const segments = extractCandidateSegments(
      "1. Fix the login timeout bug on slow networks\n2. Add dark mode toggle to the billing page",
    );
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[1]?.text, "Add dark mode toggle to the billing page");
  });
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

describe("MagicComposer.assess", () => {
  it.effect("fast-paths control replies without calling the Decision Engine", () => {
    const requests: DecisionEngineDecideInput[] = [];
    return Effect.gen(function* () {
      const composer = yield* MagicComposer.MagicComposer;
      const result = yield* composer.assess(existing("המשך"));
      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(requests.length, 0);
    }).pipe(Effect.provide(makeTestLayer({ requests, answer: choose({}, 1) })));
  });

  it.effect("offers only the current project and system projects, without subagents", () => {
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
        `thread:${T3_THREAD}`,
      ]);
      assert.ok(requests[0]?.state?.includes("Composer drafts"));
      assert.notOk(requests[0]?.state?.includes("Subagent work"));
    }).pipe(
      Effect.provide(makeTestLayer({ requests, answer: choose({ destination_0: "here" }, 0.9) })),
    );
  });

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
          makeTestLayer({ requests, answer: choose({ destination_0: `new:${T3}` }, 0.9) }),
        ),
      );
    },
  );
});
