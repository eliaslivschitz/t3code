import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  LIFECYCLE_HOOK_MAX_RULES,
  type LifecycleHookDecisionProblem,
  lifecycleHookDecisionProblem,
  LifecycleHookFlow,
  lifecycleHookFlows,
  lifecycleHookFlowsPatch,
  type LifecycleHookRun,
  lifecycleHookRunAction,
  LifecycleHookSettingsPatch,
  type LifecycleHookTurnProblem,
  lifecycleHookTurnProblem,
} from "@t3tools/contracts/lifecycleHooks";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";

import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as OwnerNotifications from "../../../lifecycleHooks/OwnerNotifications.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { assertSameLink } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  type Caller,
  loadCaller,
  unavailable,
} from "../../threadAccess.ts";
import { type HookCaller, type HookRequest, hookRefusal } from "./policy.ts";
import {
  HOOK_READ_ACTIONS,
  HOOK_RUNS_DEFAULT_LIMIT,
  type HookRuleInput,
  HooksToolkit,
} from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);
const hooksFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
const isRead = (action: string): action is (typeof HOOK_READ_ACTIONS)[number] =>
  (HOOK_READ_ACTIONS as ReadonlyArray<string>).includes(action);

/** The rules array is replaced whole, so two edits in flight would drop one another's change. */
const edits = Semaphore.makeUnsafe(1);

const decodeRulesPatch = Schema.decodeUnknownEffect(LifecycleHookSettingsPatch);
const decodeRule = Schema.decodeUnknownEffect(LifecycleHookFlow);

// The input is thread-scope by construction. Decoding applies the contract's defaults and limits.
const ruleOf = ({ threadId, ...fields }: HookRuleInput) =>
  decodeRule({ on: "run_settled", ...fields, scope: { type: "thread", threadId } }).pipe(
    Effect.mapError((error) => invalid(`The rule is not valid: ${error.message}`)),
  );

const compactRun = (run: LifecycleHookRun) => ({
  id: run.id,
  ruleId: run.ruleId,
  ruleName: run.ruleName,
  action: lifecycleHookRunAction(run),
  outcome: run.outcome,
  status: run.status,
  threadId: run.threadId,
  ...(run.reason === undefined ? {} : { reason: run.reason }),
  ...(run.result?.reviewers === undefined
    ? {}
    : { reviewerThreadIds: run.result.reviewers.map((reviewer) => reviewer.threadId) }),
  ...(run.result?.workflowRunId === undefined ? {} : { workflowRunId: run.result.workflowRunId }),
  ...Struct.pick(run.result ?? {}, [
    "decisionRoute",
    "decisionConfidence",
    "phoneDelivery",
    "inAppDelivery",
  ]),
  createdAt: run.createdAt,
});

const callerOf = Effect.fn("HooksToolkit.caller")(function* () {
  const caller = yield* loadCaller();
  const hooks = yield* LifecycleHooks.LifecycleHooks;
  const threadId = caller.scope.thread?.threadId;
  // An unanswered origin check refuses the call rather than allowing it.
  const origin =
    threadId === undefined
      ? undefined
      : yield* hooks.originOf(threadId).pipe(Effect.mapError(hooksFailure));
  const hookCaller: HookCaller = {
    originThreadIds: origin?.threadIds ?? new Set(),
    subagent:
      caller.scope.thread?.subagent === true ||
      caller.caller?.lineage.relationshipToParent === "subagent",
    hookOrigin: origin?.guarded === true,
  };
  return { caller, hookCaller };
});

const refuse = (hookCaller: HookCaller, request: HookRequest) => {
  const reason = hookRefusal(hookCaller, request);
  return reason === undefined
    ? Effect.void
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: reason }));
};

const liveThread = Effect.fn("HooksToolkit.liveThread")(function* (
  caller: Caller,
  threadId: ThreadId,
) {
  const shell = yield* caller.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  return shell === null || shell.deletedAt !== null ? null : shell;
});

/** What `writesThreads` checks for a thread the caller changes. A thread already gone needs none. */
const assertMayChangeThread = Effect.fn("HooksToolkit.assertMayChangeThread")(function* (
  caller: Caller,
  threadId: ThreadId,
) {
  if (threadId === caller.scope.thread?.threadId) return;
  const target = yield* liveThread(caller, threadId);
  if (target === null) return;
  yield* assertTargetWithinLimits(caller.limits, target, caller.scope.client);
  yield* assertSameLink(caller, target);
});

const readHooks = Effect.fn("HooksToolkit.read")(function* (input: {
  readonly action: (typeof HOOK_READ_ACTIONS)[number];
  readonly threadId?: ThreadId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly limit?: number | undefined;
}) {
  const { caller, hookCaller } = yield* callerOf();
  yield* refuse(hookCaller, { kind: "read" });
  const hooks = yield* LifecycleHooks.LifecycleHooks;
  if (input.action === "runs") {
    const { runs } = yield* hooks
      .listRuns({
        ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        limit: input.limit ?? HOOK_RUNS_DEFAULT_LIMIT,
      })
      .pipe(Effect.mapError(hooksFailure));
    return { runs: runs.map(compactRun) };
  }
  const settings = yield* ServerSettings.ServerSettingsService;
  const { lifecycleHooks } = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
  const { maxActiveRunsPerThread } = lifecycleHooks;
  const rules = lifecycleHookFlows(lifecycleHooks);
  if (input.threadId !== undefined) {
    const thread = yield* liveThread(caller, input.threadId);
    if (thread === null) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: "The thread was not found.",
      });
    }
    const covering = yield* hooks
      .rulesCovering(rules, { projectId: thread.projectId, threadId: thread.id })
      .pipe(Effect.mapError(hooksFailure));
    return { rules: covering, maxActiveRunsPerThread };
  }
  if (input.projectId === undefined) return { rules, maxActiveRunsPerThread };
  const covering = yield* hooks
    .rulesCovering(rules, { projectId: input.projectId })
    .pipe(Effect.mapError(hooksFailure));
  const inProject = yield* Effect.filter(rules, (rule) =>
    rule.scope.type === "thread"
      ? liveThread(caller, rule.scope.threadId).pipe(
          Effect.map((thread) => thread?.projectId === input.projectId),
        )
      : Effect.succeed(covering.includes(rule)),
  );
  return { rules: inProject, maxActiveRunsPerThread };
});

const DECISION_PROBLEMS: Readonly<Record<LifecycleHookDecisionProblem, string>> = {
  moment: "`on` run_settled with only the completed outcome",
  conditions: "no `when` or `judge`",
  steps: "no `next` steps, and it cannot be a step itself",
  delivery: "no wake delivery, `wakeMessage` or `wakeOn`",
};

const TURN_PROBLEMS: Readonly<Record<LifecycleHookTurnProblem, string>> = {
  slow_step:
    'Before a turn only `session` and `text` with `to.type: "context"` and no `writer` may run.',
  slow_condition: "Before a turn there is no `judge`, `when.changedFiles` or `when.minMinutes`.",
  delivery: "Before a turn there is nothing to wake the thread with.",
  session_after: 'A `session` step needs `on: "turn_starting"`.',
  context_after: 'A text that goes to `context` needs `on: "turn_starting"`.',
  turn_condition:
    '`when.idle`, `when.quietMinutes` and `when.contextTokens` need `on: "turn_starting"`.',
};

/** A rule must carry the block its action runs, and a script must be declared in the thread's project. */
const assertRuleRunnable = Effect.fn("HooksToolkit.assertRuleRunnable")(function* (
  rule: LifecycleHookFlow,
  thread: OrchestrationV2ThreadShell,
) {
  const problem = lifecycleHookDecisionProblem(rule);
  if (problem !== undefined) {
    return yield* invalid(
      `A "decision" rule stands alone: it takes ${DECISION_PROBLEMS[problem]}.`,
    );
  }
  const turnProblem = lifecycleHookTurnProblem(rule);
  if (turnProblem !== undefined) return yield* invalid(TURN_PROBLEMS[turnProblem]);
  const steps = [rule, ...(rule.next ?? [])];
  for (const { action, script, agents, workflow, session, text } of steps) {
    // A decision works without settings of its own.
    if (
      action !== "off" &&
      action !== "decision" &&
      { script, agents, workflow, session, text }[action] === undefined
    ) {
      return yield* invalid(`Action "${action}" needs its \`${action}\` settings.`);
    }
  }
  const scriptIds = steps.flatMap(({ script }) => (script === undefined ? [] : [script.scriptId]));
  if (scriptIds.length === 0) return;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const project = yield* projects.get(thread.projectId).pipe(Effect.mapError(unavailable));
  const declared = Option.isNone(project)
    ? []
    : resolveProjectScripts(yield* settings.getSettings.pipe(Effect.mapError(unavailable)), {
        id: project.value.projectId,
        scripts: project.value.scripts,
      });
  const undeclared = scriptIds.find((id) => !declared.some((script) => script.id === id));
  if (undeclared !== undefined) {
    return yield* invalid(
      `Script "${undeclared}" is not declared in this thread's project. Hooks run only declared project scripts.`,
    );
  }
});

const saveRules = Effect.fn("HooksToolkit.saveRules")(function* (
  rules: ReadonlyArray<LifecycleHookFlow>,
) {
  const patch = yield* decodeRulesPatch(lifecycleHookFlowsPatch(rules)).pipe(
    Effect.mapError(() =>
      invalid(`Hook rules are limited to ${LIFECYCLE_HOOK_MAX_RULES} and need unique ids.`),
    ),
  );
  const settings = yield* ServerSettings.ServerSettingsService;
  yield* settings.updateSettings({ lifecycleHooks: patch }).pipe(Effect.mapError(unavailable));
});

const currentRules = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return lifecycleHookFlows(
    (yield* settings.getSettings.pipe(Effect.mapError(unavailable))).lifecycleHooks,
  );
});

const findRule = (rules: ReadonlyArray<LifecycleHookFlow>, ruleId: string) =>
  Effect.fromNullishOr(rules.find((rule) => rule.id === ruleId)).pipe(
    Effect.mapError(() => invalid(`No hook rule has the id "${ruleId}".`)),
  );

const upsertRule = Effect.fn("HooksToolkit.upsert")(function* (input: HookRuleInput) {
  const { caller, hookCaller } = yield* callerOf();
  const rule = yield* ruleOf(input);
  return yield* edits.withPermits(1)(
    Effect.gen(function* () {
      const rules = yield* currentRules;
      const existing = rules.find((entry) => entry.id === rule.id);
      yield* refuse(hookCaller, { kind: "upsert", rule, existing });
      // `refuse` allows only thread scope here.
      const threadId = rule.scope.type === "thread" ? rule.scope.threadId : undefined;
      const thread = threadId === undefined ? null : yield* liveThread(caller, threadId);
      if (thread === null) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "The rule's thread was not found.",
        });
      }
      yield* assertMayChangeThread(caller, thread.id);
      // A rule moved off another thread changes that thread's hooks too.
      if (existing?.scope.type === "thread" && existing.scope.threadId !== thread.id) {
        yield* assertMayChangeThread(caller, existing.scope.threadId);
      }
      yield* assertRuleRunnable(rule, thread);
      yield* saveRules(
        existing === undefined
          ? [...rules, rule]
          : rules.map((entry) => (entry.id === rule.id ? rule : entry)),
      );
      return { rule };
    }),
  );
});

const toggleRule = Effect.fn("HooksToolkit.toggle")(function* (ruleId: string, enabled: boolean) {
  const { caller, hookCaller } = yield* callerOf();
  return yield* edits.withPermits(1)(
    Effect.gen(function* () {
      const rules = yield* currentRules;
      const existing = yield* findRule(rules, ruleId);
      yield* refuse(hookCaller, { kind: "toggle", existing, enabled });
      if (existing.scope.type === "thread") {
        yield* assertMayChangeThread(caller, existing.scope.threadId);
      }
      const rule = { ...existing, enabled };
      yield* saveRules(rules.map((entry) => (entry.id === ruleId ? rule : entry)));
      return { rule };
    }),
  );
});

const deleteRule = Effect.fn("HooksToolkit.delete")(function* (ruleId: string) {
  const { caller, hookCaller } = yield* callerOf();
  return yield* edits.withPermits(1)(
    Effect.gen(function* () {
      const rules = yield* currentRules;
      const existing = yield* findRule(rules, ruleId);
      yield* refuse(hookCaller, { kind: "delete", existing });
      if (existing.scope.type === "thread") {
        yield* assertMayChangeThread(caller, existing.scope.threadId);
      }
      yield* saveRules(rules.filter((entry) => entry.id !== ruleId));
      return { deleted: ruleId };
    }),
  );
});

const cancelRun = Effect.fn("HooksToolkit.cancel")(function* (hookRunId: string) {
  const { caller, hookCaller } = yield* callerOf();
  const hooks = yield* LifecycleHooks.LifecycleHooks;
  const run = yield* hooks.getRun(hookRunId).pipe(Effect.mapError(hooksFailure));
  if (run === null) return yield* invalid(`No hook run has the id "${hookRunId}".`);
  yield* refuse(hookCaller, { kind: "cancel", runThreadId: run.threadId });
  yield* assertMayChangeThread(caller, run.threadId);
  return { run: compactRun(yield* hooks.cancelRun(hookRunId).pipe(Effect.mapError(hooksFailure))) };
});

const notifyOwner = Effect.fn("HooksToolkit.notify")(function* (input: {
  readonly threadId?: ThreadId | undefined;
  readonly title: string;
  readonly text: string;
  readonly idempotencyKey: string;
}) {
  const { caller, hookCaller } = yield* callerOf();
  yield* refuse(hookCaller, { kind: "notify" });
  const threadId = yield* required(input.threadId ?? caller.scope.thread?.threadId, "threadId");
  const thread = yield* liveThread(caller, threadId);
  if (thread === null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The thread was not found.",
    });
  }
  yield* assertMayChangeThread(caller, threadId);
  const notifications = yield* OwnerNotifications.OwnerNotifications;
  return yield* notifications.notify({
    id: `mcp:${threadId}:${input.idempotencyKey}`,
    threadId,
    title: input.title,
    text: input.text,
  });
});

export const layer = McpToolAccess.toLayer(HooksToolkit, {
  t3_hooks: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      readHooks({
        action: input.action === "runs" ? "runs" : "list",
        threadId: input.threadId,
        projectId: input.projectId,
        limit: input.limit,
      }),
    ),
    McpToolAccess.writesOwnerWork("change lifecycle hooks", (input) =>
      Effect.gen(function* () {
        switch (input.action) {
          case "upsert":
            return yield* upsertRule(yield* required(input.rule, "rule"));
          case "toggle":
            return yield* toggleRule(
              yield* required(input.ruleId, "ruleId"),
              yield* required(input.enabled, "enabled"),
            );
          case "delete":
            return yield* deleteRule(yield* required(input.ruleId, "ruleId"));
          case "cancel":
            return yield* cancelRun(yield* required(input.hookRunId, "hookRunId"));
          case "notify":
            return yield* notifyOwner({
              threadId: input.threadId,
              title: yield* required(input.title, "title"),
              text: yield* required(input.text, "text"),
              idempotencyKey: yield* required(input.idempotencyKey, "idempotencyKey"),
            });
          default:
            return yield* invalid("This action does not change hooks.");
        }
      }),
    ),
  ),
});
