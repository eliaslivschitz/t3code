// oxlint-disable-next-line effecttsgo/node-builtin-import -- rules revision is a stable hash of settings
import * as NodeCrypto from "node:crypto";
import type {
  MagicComposerAssessResult,
  MagicComposerAssessTarget,
  MagicComposerDestination,
  MagicComposerRouteTask,
  MagicComposerSettings,
} from "@t3tools/contracts";
import { materializeMagicComposerTasks } from "@t3tools/shared/magicComposer";
import { stableStringify } from "@t3tools/shared/relaySigning";

const DEPENDENT_RELATIONS = new Set(["sequence", "result", "condition"]);

export function computeMagicComposerRulesRevision(settings: MagicComposerSettings): string {
  return NodeCrypto.createHash("sha256")
    .update(
      stableStringify({
        ...settings,
        agentModelSelection: settings.agentModelSelection ?? null,
      }),
    )
    .digest("hex")
    .slice(0, 32);
}

export function resolveActivePipeline(
  settings: MagicComposerSettings,
): ReadonlyArray<"agent" | "engine"> {
  const pipeline = settings.pipeline;
  return pipeline !== undefined && pipeline.length > 0 ? pipeline : ["engine"];
}

export function isDestinationAllowed(
  settings: MagicComposerSettings,
  tag: MagicComposerDestination["_tag"],
): boolean {
  return settings.allowedDestinations === undefined
    ? true
    : settings.allowedDestinations.includes(tag);
}

export interface NoDecisionInput {
  readonly settings: MagicComposerSettings;
  readonly dryRun: boolean;
  readonly reason: string;
  readonly startedAt: number;
  readonly nowMs: number;
  readonly decisions: MagicComposerAssessResult["decisions"];
  readonly identity: Pick<MagicComposerAssessResult, "actionId" | "revision" | "environmentId">;
}

export type PolicyOutcome =
  | { readonly _tag: "result"; readonly result: MagicComposerAssessResult }
  /** `result` is what the owner is left with: the message stays in the composer. */
  | { readonly _tag: "fail"; readonly message: string; readonly result: MagicComposerAssessResult };

const latencyOf = (startedAt: number, nowMs: number) => Math.max(0, nowMs - startedAt);

const ruleFields = (
  settings: MagicComposerSettings,
  allowSendHere: boolean,
): Pick<
  MagicComposerAssessResult,
  "rulesRevision" | "allowSendHere" | "undoMs" | "undoAction" | "openDestination"
> => ({
  rulesRevision: computeMagicComposerRulesRevision(settings),
  allowSendHere,
  ...(settings.undoMs !== undefined ? { undoMs: settings.undoMs } : {}),
  ...(settings.undoAction !== undefined ? { undoAction: settings.undoAction } : {}),
  ...(settings.openDestination !== undefined ? { openDestination: settings.openDestination } : {}),
});

const shell = (
  input: NoDecisionInput,
  fields: Pick<
    MagicComposerAssessResult,
    "outcome" | "disposition" | "needsConfirmation" | "autoApply" | "allowSendHere"
  >,
): MagicComposerAssessResult => ({
  ...fields,
  segments: [],
  latencyMs: latencyOf(input.startedAt, input.nowMs),
  reason: input.reason,
  ...ruleFields(input.settings, fields.allowSendHere === true),
  ...(input.decisions !== undefined ? { decisions: input.decisions } : {}),
  ...input.identity,
});

/** Stage errors, timeouts, and invalid output. Does not throw. */
export function enforceNoDecisionPolicy(input: NoDecisionInput): PolicyOutcome {
  const allowSendHere = isDestinationAllowed(input.settings, "here");
  if (
    input.settings.onNoDecision === "hold" ||
    (input.settings.onNoDecision === "continue" && !allowSendHere)
  ) {
    return {
      _tag: "result",
      result: shell(input, {
        outcome: "propose",
        disposition: "hold",
        needsConfirmation: true,
        autoApply: false,
        allowSendHere: input.settings.onNoDecision === "continue" ? false : allowSendHere,
      }),
    };
  }
  if (input.settings.onNoDecision === "continue") {
    if (input.settings.requireConfirmation === true) {
      return {
        _tag: "result",
        result: shell(input, {
          outcome: "propose",
          disposition: "hold",
          needsConfirmation: true,
          autoApply: false,
          allowSendHere: true,
        }),
      };
    }
    return {
      _tag: "result",
      result: shell(input, {
        outcome: "send",
        disposition: "send",
        needsConfirmation: false,
        autoApply: false,
        allowSendHere: true,
      }),
    };
  }
  if (input.dryRun) {
    return {
      _tag: "result",
      result: shell(input, {
        outcome: "send",
        disposition: "review",
        needsConfirmation: true,
        autoApply: false,
        allowSendHere,
      }),
    };
  }
  return {
    _tag: "fail",
    message: `Magic Composer could not decide (${input.reason}).`,
    result: shell(input, {
      outcome: "propose",
      disposition: "hold",
      needsConfirmation: true,
      autoApply: false,
      allowSendHere,
    }),
  };
}

const isDependent = (task: MagicComposerRouteTask): boolean =>
  (task.dependsOn?.length ?? 0) > 0 ||
  (task.relation !== undefined && DEPENDENT_RELATIONS.has(task.relation));

const dependencyAnchor = (
  tasks: ReadonlyArray<MagicComposerRouteTask>,
  task: MagicComposerRouteTask,
): MagicComposerRouteTask => {
  const seen = new Set<string>();
  let current = task;
  while (isDependent(current) && !seen.has(current.id)) {
    seen.add(current.id);
    const index = tasks.findIndex((candidate) => candidate.id === current.id);
    const priorId = current.dependsOn?.[0];
    const prior =
      priorId !== undefined
        ? tasks.find((candidate) => candidate.id === priorId)
        : tasks[index - 1];
    if (prior === undefined || prior.id === current.id) break;
    if (!isDependent(prior)) return prior;
    current = prior;
  }
  return tasks[0] ?? current;
};

const alignTogether = (
  tasks: ReadonlyArray<MagicComposerRouteTask>,
): ReadonlyArray<MagicComposerRouteTask> =>
  tasks.map((task) => {
    if (!isDependent(task)) return task;
    const anchor = dependencyAnchor(tasks, task);
    if (anchor.id === task.id) return task;
    const { modelSelection: _ignored, ...rest } = task;
    const startsThread =
      anchor.destination._tag === "new" ||
      anchor.destination._tag === "fork" ||
      anchor.destination._tag === "sideChat";
    return {
      ...rest,
      destination: anchor.destination,
      ...(startsThread && anchor.modelSelection !== undefined
        ? { modelSelection: anchor.modelSelection }
        : {}),
      ...(anchor.workspaceStrategy !== undefined
        ? { workspaceStrategy: anchor.workspaceStrategy }
        : {}),
    };
  });

export interface EnforcementInput {
  readonly settings: MagicComposerSettings;
  readonly dryRun: boolean;
  readonly originalText: string;
  readonly target: MagicComposerAssessTarget;
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly segments: MagicComposerAssessResult["segments"];
  readonly confidence: number;
  readonly needsConfirmation: boolean;
  readonly startedAt: number;
  readonly nowMs: number;
  readonly decisions: MagicComposerAssessResult["decisions"];
  readonly identity: Pick<MagicComposerAssessResult, "actionId" | "revision" | "environmentId">;
  readonly reason: string;
  readonly engine?: MagicComposerAssessResult["engine"];
  readonly modelRanking?: MagicComposerAssessResult["modelRanking"];
  readonly fill?: MagicComposerAssessResult["fill"];
  readonly routeSummary?: MagicComposerAssessResult["routeSummary"];
}

const stamped = (
  settings: MagicComposerSettings,
  input: EnforcementInput,
  tasks: ReadonlyArray<MagicComposerRouteTask>,
  fields: Pick<
    MagicComposerAssessResult,
    "outcome" | "disposition" | "needsConfirmation" | "autoApply"
  >,
): MagicComposerAssessResult => ({
  ...fields,
  segments: input.segments,
  tasks,
  confidence: input.confidence,
  latencyMs: latencyOf(input.startedAt, input.nowMs),
  reason: input.reason,
  ...(input.engine !== undefined ? { engine: input.engine } : {}),
  ...(input.modelRanking !== undefined ? { modelRanking: input.modelRanking } : {}),
  ...(input.fill !== undefined ? { fill: input.fill } : {}),
  ...(input.routeSummary !== undefined ? { routeSummary: input.routeSummary } : {}),
  ...(input.decisions !== undefined ? { decisions: input.decisions } : {}),
  ...input.identity,
  ...ruleFields(settings, isDestinationAllowed(settings, "here")),
});

/** Authoritative gate after every pipeline. Active rules win over the engine and the agent. */
export function enforceAssessmentRules(input: EnforcementInput): PolicyOutcome {
  if (materializeMagicComposerTasks(input.originalText, input.tasks) === undefined) {
    return enforceNoDecisionPolicy({
      settings: input.settings,
      dryRun: input.dryRun,
      reason: "invalid_answer",
      startedAt: input.startedAt,
      nowMs: input.nowMs,
      decisions: input.decisions,
      identity: input.identity,
    });
  }
  const allowSendHere = isDestinationAllowed(input.settings, "here");
  if (input.tasks.some((task) => !isDestinationAllowed(input.settings, task.destination._tag))) {
    return {
      _tag: "result",
      result: {
        ...stamped(input.settings, input, input.tasks, {
          outcome: "propose",
          disposition: "hold",
          needsConfirmation: true,
          autoApply: false,
        }),
        allowSendHere,
        reason: "rule_violation",
      },
    };
  }

  let tasks = input.tasks;
  let needsConfirmation =
    input.needsConfirmation || tasks.some((task) => task.relation === "uncertain");
  const hasDependency = tasks.some(isDependent);
  if (hasDependency) {
    if (input.settings.onDependency === "hold") {
      return {
        _tag: "result",
        result: stamped(input.settings, input, tasks, {
          outcome: "propose",
          disposition: "hold",
          needsConfirmation: true,
          autoApply: false,
        }),
      };
    }
    if (input.settings.onDependency === "together") {
      tasks = alignTogether(tasks);
      if (tasks.some((task) => !isDestinationAllowed(input.settings, task.destination._tag))) {
        return {
          _tag: "result",
          result: {
            ...stamped(input.settings, input, tasks, {
              outcome: "propose",
              disposition: "hold",
              needsConfirmation: true,
              autoApply: false,
            }),
            allowSendHere,
            reason: "rule_violation",
          },
        };
      }
    } else if (input.settings.onDependency === "review") {
      needsConfirmation = true;
    } else {
      needsConfirmation =
        needsConfirmation ||
        tasks.some(
          (task) =>
            task.relation === "result" ||
            task.relation === "condition" ||
            task.relation === "uncertain" ||
            (task.dependsOn?.length ?? 0) > 0,
        );
    }
  }

  if (input.settings.requireConfirmation === true) {
    return {
      _tag: "result",
      result: stamped(input.settings, input, tasks, {
        outcome: "propose",
        disposition: "review",
        needsConfirmation: true,
        autoApply: false,
      }),
    };
  }
  if (needsConfirmation || input.confidence < input.settings.autoConfidence) {
    return {
      _tag: "result",
      result: stamped(input.settings, input, tasks, {
        outcome: "propose",
        disposition: "review",
        needsConfirmation: true,
        autoApply: false,
      }),
    };
  }
  const staysHere =
    input.target.kind === "existing" && tasks.every((task) => task.destination._tag === "here");
  return {
    _tag: "result",
    result: stamped(input.settings, input, tasks, {
      outcome: staysHere ? "send" : "propose",
      disposition: "send",
      needsConfirmation: false,
      autoApply: !staysHere,
    }),
  };
}

export function decisionChoosesForbiddenDestination(
  settings: MagicComposerSettings,
  answers: Readonly<
    Record<string, { readonly type?: string; readonly choice?: string } | undefined>
  >,
): boolean {
  if (settings.allowedDestinations === undefined) return false;
  for (const [key, answer] of Object.entries(answers)) {
    if (
      !key.startsWith("destination_") ||
      answer?.type !== "choice" ||
      answer.choice === undefined
    ) {
      continue;
    }
    const tag =
      answer.choice === "here" || answer.choice === "fork" || answer.choice === "sideChat"
        ? answer.choice
        : answer.choice.startsWith("new:")
          ? "new"
          : answer.choice.startsWith("thread:")
            ? "thread"
            : undefined;
    if (tag !== undefined && !settings.allowedDestinations.includes(tag)) return true;
  }
  return false;
}
