import {
  EnvironmentId,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  MAGIC_COMPOSER_RULES_REVISION_MAX_CHARS,
  MagicComposerAssessResult,
  MagicComposerComposeInput,
  MagicComposerComposeResult,
  MagicComposerPreparedActionRef,
  MagicComposerRouteTask,
} from "@t3tools/contracts/magicComposer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- MCP idempotency needs deterministic SHA-256.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";

import * as MagicComposer from "../../../magicComposer/MagicComposer.ts";
import type { DeliveryCaller } from "../../../magicComposer/delivery.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import {
  assertLiveCaller,
  assertSendableThread,
  loadCaller,
  type Caller,
} from "../../threadAccess.ts";
import { MagicComposerToolkit } from "./tools.ts";

const APPROVAL_KEY = "magic-composer";
const stateSuffix = / request=[0-9a-f-]{36}$/s;
const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const ApprovalState = Schema.Struct({
  version: Schema.Literal(1),
  marker: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(16)),
  reference: MagicComposerPreparedActionRef,
  actionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  revision: NonNegativeInt,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  providerSessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  providerInstanceId: ProviderInstanceId,
  runId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  runtimeMode: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  interactionMode: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  clientRequestId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  ),
  rulesRevision: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(MAGIC_COMPOSER_RULES_REVISION_MAX_CHARS)),
  ),
});

type ApprovalState = typeof ApprovalState.Type;
type ApprovalTargetType = {
  readonly taskId: string;
  readonly partIndex: number;
  readonly partCount: number;
  readonly targetKind: "current" | "thread" | "project";
  readonly targetId: string;
} & Pick<
  MagicComposerRouteTask,
  "modelSelection" | "start" | "end" | "sourceRanges" | "sharedRanges"
>;
const ApprovalStateJson = Schema.fromJsonString(ApprovalState);
const decodeApprovalState = Schema.decodeUnknownOption(ApprovalStateJson);
const encodeApprovalState = Schema.encodeSync(ApprovalStateJson);
type LiveCallerShell = NonNullable<Caller["caller"]>;
type ComposeStatus = MagicComposerComposeResult["status"];
type ComposeTask = MagicComposerComposeResult["tasks"][number];

const failure = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const composeResult = (
  status: ComposeStatus,
  tasks: ReadonlyArray<ComposeTask> = [],
  rulesRevision?: string,
  details?: Pick<MagicComposerComposeResult, "disposition" | "reason" | "confidence" | "decisions">,
) => ({
  status,
  tasks,
  ...(rulesRevision === undefined ? {} : { rulesRevision }),
  ...(details?.disposition === undefined ? {} : { disposition: details.disposition }),
  ...(details?.reason === undefined ? {} : { reason: details.reason }),
  ...(details?.confidence === undefined ? {} : { confidence: details.confidence }),
  ...(details?.decisions === undefined ? {} : { decisions: details.decisions }),
});

const consultDetails = (assessment: MagicComposerAssessResult) => ({
  ...(assessment.disposition === undefined ? {} : { disposition: assessment.disposition }),
  ...(assessment.reason === undefined ? {} : { reason: assessment.reason.slice(0, 128) }),
  ...(assessment.confidence === undefined ? {} : { confidence: assessment.confidence }),
  ...(assessment.decisions === undefined ? {} : { decisions: assessment.decisions }),
});

/** The way of the message leads to the thread it was written in, decided or without asking. */
const isForHere = ({ reason }: MagicComposerAssessResult) =>
  reason === "stays_here" || reason === "straight";

const consultTasks = (
  targets: ReadonlyArray<ApprovalTargetType>,
  tasks: ReadonlyArray<MagicComposerRouteTask>,
): ReadonlyArray<ComposeTask> => {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return targets.map((target) => {
    const task = byId.get(target.taskId);
    return {
      id: target.taskId,
      targetKind: target.targetKind,
      targetId: target.targetId,
      status: "proposed" as const,
      ...(task?.confidence === undefined ? {} : { confidence: task.confidence }),
      ...(task?.relation === undefined ? {} : { relation: task.relation }),
      ...(task?.modelSelection === undefined ? {} : { modelSelection: task.modelSelection }),
    };
  });
};

const shownApprovalClient = Effect.fn("MagicComposer.shownApprovalClient")(function* (
  providerInstanceId: ProviderInstanceId,
) {
  const input = Option.getOrUndefined(yield* Effect.serviceOption(McpClientInput.McpClientInput));
  const request = Option.getOrUndefined(yield* Effect.serviceOption(McpSchema.McpRequestContext));
  const sessionClient = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSchema.McpServerClient),
  );
  const elicitation = request?.clientCapabilities.elicitation;
  if (
    input?.sessions === undefined ||
    (input.request === undefined && sessionClient === undefined) ||
    request === undefined ||
    elicitation === undefined ||
    (elicitation.form === undefined && elicitation.url !== undefined) ||
    !(yield* input.sessions.areApprovalRequestsShown(providerInstanceId))
  ) {
    return undefined;
  }
  return input;
});

const composerThread = Effect.fn("MagicComposer.composerThread")(function* (
  allowSubagent: boolean,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const loaded = yield* loadCaller();
  yield* assertLiveCaller(loaded);
  const subagent =
    scope.thread?.subagent === true || loaded.caller?.lineage.relationshipToParent === "subagent";
  if (
    scope.magicComposer !== true ||
    scope.thread === undefined ||
    scope.client !== undefined ||
    !scope.capabilities.has("orchestration") ||
    loaded.caller === undefined ||
    loaded.caller.activeRunId === null ||
    loaded.caller.providerInstanceId !== scope.thread.providerInstanceId ||
    (!allowSubagent && subagent)
  ) {
    return yield* failure(
      "Magic Composer needs an enabled, active provider thread in this environment.",
    );
  }
  if (!allowSubagent) yield* assertSendableThread(loaded.caller, loaded.caller.id);
  yield* assertNotLinked(loaded, "route or send work with Magic Composer");
  return { scope, caller: loaded.caller };
});

const authorizedCaller = Effect.gen(function* () {
  const access = yield* composerThread(false);
  const approvalClient = yield* shownApprovalClient(access.scope.thread!.providerInstanceId);
  if (approvalClient === undefined) {
    return yield* failure("This MCP client cannot show a verified approval request.");
  }
  return { ...access, approvalClient };
});

const deliveryCallerOf = (
  scope: McpInvocationContext.McpInvocationScope,
  caller: LiveCallerShell,
): DeliveryCaller => ({
  _tag: "agent",
  providerSessionId: scope.thread!.providerSessionId,
  runId: caller.activeRunId!,
  threadId: caller.id,
  providerInstanceId: scope.thread!.providerInstanceId,
  environmentId: scope.environmentId,
  runtimeMode: caller.runtimeMode,
  interactionMode: caller.interactionMode,
  managesProviders: false,
});

const targetsFor = (
  tasks: ReadonlyArray<MagicComposerRouteTask>,
  caller: LiveCallerShell,
): ReadonlyArray<ApprovalTargetType> =>
  tasks.map((task, index) => {
    const destination = task.destination;
    const common = {
      taskId: task.id,
      partIndex: index + 1,
      partCount: tasks.length,
      ...(task.modelSelection === undefined ? {} : { modelSelection: task.modelSelection }),
      ...(task.start === undefined ? {} : { start: task.start }),
      ...(task.end === undefined ? {} : { end: task.end }),
      ...(task.sourceRanges === undefined ? {} : { sourceRanges: task.sourceRanges }),
      ...(task.sharedRanges === undefined ? {} : { sharedRanges: task.sharedRanges }),
    };
    if (
      destination._tag === "here" ||
      (destination._tag === "thread" && destination.threadId === caller.id)
    ) {
      return {
        ...common,
        targetKind: "current",
        targetId: caller.id,
      };
    }
    if (destination._tag === "thread") {
      return {
        ...common,
        targetKind: "thread",
        targetId: destination.threadId,
      };
    }
    return {
      ...common,
      targetKind: "project",
      targetId: destination.projectId,
    };
  });

const publicTasks = (
  targets: ReadonlyArray<ApprovalTargetType>,
  statuses: ReadonlyMap<string, ComposeTask["status"]> = new Map(),
  fallback: ComposeTask["status"] = "not_sent",
) =>
  targets.map((target) => ({
    id: target.taskId,
    targetKind: target.targetKind,
    targetId: target.targetId,
    status:
      target.targetKind === "current"
        ? ("continue_here" as const)
        : (statuses.get(target.taskId) ?? fallback),
  }));

const approvalMessage = (marker: string, targets: ReadonlyArray<ApprovalTargetType>) => {
  const lines = targets
    .filter((target) => target.targetKind !== "current")
    .map((target) => {
      const name =
        target.targetKind === "thread" ? `thread ${target.targetId}` : `project ${target.targetId}`;
      const ranges = [
        ...(target.sourceRanges ?? []).map(
          ({ start, end }) => `original characters ${start} to ${end}`,
        ),
        ...(target.start === undefined || target.end === undefined
          ? []
          : [`original characters ${target.start} to ${target.end}`]),
        ...(target.sharedRanges ?? []).map(
          ({ start, end }) => `shared characters ${start} to ${end}`,
        ),
      ];
      const range = ranges.length === 0 ? "" : ` · ${ranges.join(" · ")}`;
      const model = target.modelSelection
        ? ` using ${target.modelSelection.instanceId}/${target.modelSelection.model}`
        : "";
      return `Part ${target.partIndex} of ${target.partCount}${range}: ${name}${model}`;
    });
  return [
    `Approve Magic Composer operation ${marker}?`,
    ...lines,
    "This approves only these tasks from the current provider run.",
  ].join("\n");
};

const parseState = (value: string | undefined): ApprovalState | undefined => {
  if (value === undefined || value.length > 8192) return undefined;
  const state = stateSuffix.test(value) ? value.replace(stateSuffix, "") : value;
  return Option.getOrUndefined(decodeApprovalState(state));
};

const currentCaller = Effect.fn("MagicComposer.currentCaller")(function* (
  state: ApprovalState,
  input: MagicComposerComposeInput,
  original: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly caller: LiveCallerShell;
  },
) {
  const loaded = yield* loadCaller();
  yield* assertLiveCaller(loaded);
  if (
    input.text.length === 0 ||
    input.clientRequestId !== state.clientRequestId ||
    original.scope.environmentId !== state.environmentId ||
    original.scope.thread?.threadId !== state.threadId ||
    original.scope.thread?.providerSessionId !== state.providerSessionId ||
    original.scope.thread?.providerInstanceId !== state.providerInstanceId ||
    original.scope.thread?.subagent === true ||
    original.scope.client !== undefined ||
    !original.scope.capabilities.has("orchestration") ||
    original.scope.magicComposer !== true ||
    loaded.caller === undefined ||
    loaded.caller.id !== state.threadId ||
    loaded.caller.lineage.relationshipToParent === "subagent" ||
    loaded.caller.activeRunId !== state.runId ||
    loaded.caller.providerInstanceId !== state.providerInstanceId ||
    loaded.caller.runtimeMode !== original.caller.runtimeMode ||
    loaded.caller.interactionMode !== original.caller.interactionMode ||
    state.runtimeMode !== original.caller.runtimeMode ||
    state.interactionMode !== original.caller.interactionMode
  ) {
    return undefined;
  }
  yield* assertNotLinked(loaded, "route or send work with Magic Composer");
  yield* assertSendableThread(loaded.caller, loaded.caller.id);
  const approvalClient = yield* shownApprovalClient(state.providerInstanceId);
  return approvalClient === undefined ? undefined : loaded.caller;
});

const sendApproved = Effect.fn("MagicComposer.sendApproved")(function* (
  state: ApprovalState,
  input: MagicComposerComposeInput,
  scope: McpInvocationContext.McpInvocationScope,
  caller: LiveCallerShell,
) {
  const composer = yield* MagicComposer.MagicComposer;
  const deliveryCaller = deliveryCallerOf(scope, caller);
  const verified = yield* composer.readAgentProposal(state.reference, deliveryCaller, input.text);
  if (
    verified === undefined ||
    verified.outcome !== "propose" ||
    verified.actionId !== state.actionId ||
    verified.revision !== state.revision ||
    verified.environmentId !== state.environmentId ||
    verified.tasks === undefined ||
    (state.rulesRevision !== undefined && verified.rulesRevision !== state.rulesRevision)
  ) {
    return composeResult("not_sent", [], state.rulesRevision);
  }
  const targets = targetsFor(verified.tasks, caller);
  const deliverTaskIds = targets
    .filter((target) => target.targetKind !== "current")
    .map((target) => target.taskId);
  if (deliverTaskIds.length === 0) {
    return composeResult("continue_here", publicTasks(targets), state.rulesRevision);
  }
  const validated = yield* composer.deliver(
    {
      operation: "validate",
      reference: state.reference,
      taskIds: deliverTaskIds,
      confirmed: true,
    },
    deliveryCaller,
  );
  if (validated.status !== "valid") {
    return composeResult("not_sent", publicTasks(targets), state.rulesRevision);
  }
  const delivered = yield* composer
    .deliver(
      {
        operation: "commit",
        reference: state.reference,
        taskIds: deliverTaskIds,
        confirmed: true,
      },
      deliveryCaller,
    )
    .pipe(Effect.catchCause(() => Effect.undefined));
  if (delivered === undefined) {
    return composeResult(
      "uncertain",
      publicTasks(targets, new Map(deliverTaskIds.map((id) => [id, "uncertain" as const]))),
      state.rulesRevision,
    );
  }
  const statuses = new Map<string, ComposeTask["status"]>(
    delivered.tasks.map((task) => [
      task.taskId,
      task.status === "accepted" ? "sent" : task.status === "uncertain" ? "uncertain" : "not_sent",
    ]),
  );
  const acceptedCount = delivered.tasks.filter((task) => task.status === "accepted").length;
  const uncertain =
    delivered.tasks.some((task) => task.status === "uncertain") ||
    delivered.status === "unavailable" ||
    deliverTaskIds.some((id) => !statuses.has(id));
  const status: ComposeStatus = uncertain
    ? "uncertain"
    : delivered.status === "partial"
      ? "partial"
      : acceptedCount === deliverTaskIds.length
        ? "sent"
        : acceptedCount > 0
          ? "partial"
          : "not_sent";
  return composeResult(status, publicTasks(targets, statuses), state.rulesRevision);
});

const actionIdFor = (
  scope: McpInvocationContext.McpInvocationScope,
  caller: LiveCallerShell,
  input: MagicComposerComposeInput,
) =>
  digest(
    `${scope.environmentId}:${scope.thread!.providerSessionId}:${scope.thread!.threadId}:${caller.activeRunId}:${input.clientRequestId === undefined ? `text:${input.text}` : `request:${input.clientRequestId}`}`,
  );

const consult = Effect.fn("MagicComposer.consult")(function* (input: MagicComposerComposeInput) {
  const { scope, caller } = yield* composerThread(true);
  const assessment = yield* (yield* MagicComposer.MagicComposer)
    .assess(
      {
        text: input.text,
        target: { kind: "existing", threadId: caller.id },
        dryRun: true,
        intent: {
          actionId: actionIdFor(scope, caller, input),
          revision: 0,
          environmentId: scope.environmentId,
          source: "agent",
          runtimeMode: caller.runtimeMode,
          interactionMode: caller.interactionMode,
          ...(input.entryPoint !== undefined ? { entryPoint: input.entryPoint } : {}),
        },
      },
      deliveryCallerOf(scope, caller),
    )
    .pipe(Effect.catchTags({ MagicComposerOperationError: () => Effect.undefined }));
  if (assessment === undefined) return composeResult("not_sent");
  const details = consultDetails(assessment);
  if (assessment.disposition === "hold") {
    return composeResult("not_sent", [], assessment.rulesRevision, details);
  }
  const tasks = assessment.tasks;
  if (tasks !== undefined && tasks.length > 0) {
    return composeResult(
      "consulted",
      consultTasks(targetsFor(tasks, caller), tasks),
      assessment.rulesRevision,
      details,
    );
  }
  if (assessment.outcome === "send") {
    return composeResult(
      isForHere(assessment) ? "continue_here" : "consulted",
      [],
      assessment.rulesRevision,
      details,
    );
  }
  return composeResult("not_sent", [], assessment.rulesRevision, details);
});

const compose = Effect.fn("MagicComposer.compose")(function* (input: MagicComposerComposeInput) {
  if (input.consultOnly === true) return yield* consult(input);
  const access = yield* authorizedCaller;
  const { scope, caller } = access;
  const thread = scope.thread!;
  const reply = yield* McpClientInput.answered(APPROVAL_KEY);
  if (reply !== undefined) {
    const state = parseState(reply.state);
    if (state === undefined || reply.answer !== "accepted") {
      return composeResult("not_sent", [], state?.rulesRevision);
    }
    const activeCaller = yield* currentCaller(state, input, { scope, caller });
    if (activeCaller === undefined) return composeResult("not_sent", [], state.rulesRevision);
    return yield* sendApproved(state, input, scope, activeCaller);
  }

  const requestContext = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSchema.McpRequestContext),
  );
  const pendingState = parseState(requestContext?.requestState);
  if (pendingState !== undefined) {
    const activeCaller = yield* currentCaller(pendingState, input, { scope, caller });
    if (activeCaller === undefined)
      return composeResult("not_sent", [], pendingState.rulesRevision);
    const verified = yield* (yield* MagicComposer.MagicComposer).readAgentProposal(
      pendingState.reference,
      deliveryCallerOf(scope, activeCaller),
      input.text,
    );
    return composeResult(
      verified?.actionId === pendingState.actionId ? "approval_required" : "not_sent",
      [],
      pendingState.rulesRevision,
    );
  }

  const actionId = actionIdFor(scope, caller, input);
  const intent = {
    actionId,
    revision: 0,
    environmentId: scope.environmentId,
    source: "agent" as const,
    runtimeMode: caller.runtimeMode,
    interactionMode: caller.interactionMode,
    ...(input.entryPoint !== undefined ? { entryPoint: input.entryPoint } : {}),
  };
  const assessment = yield* (yield* MagicComposer.MagicComposer)
    .assess(
      { text: input.text, target: { kind: "existing", threadId: caller.id }, intent },
      deliveryCallerOf(scope, caller),
    )
    .pipe(Effect.catchTags({ MagicComposerOperationError: () => Effect.undefined }));
  if (assessment === undefined) return composeResult("not_sent");
  if (assessment.disposition === "hold") {
    return composeResult("not_sent", [], assessment.rulesRevision);
  }
  if (assessment.outcome !== "propose") {
    return composeResult(
      isForHere(assessment) ? "continue_here" : "not_sent",
      [],
      assessment.rulesRevision,
    );
  }
  const tasks = assessment.tasks;
  const reference = assessment.prepared;
  if (
    tasks === undefined ||
    tasks.length === 0 ||
    tasks.some(
      (task) =>
        task.relation === "uncertain" ||
        ((task.destination._tag === "new" || task.destination._tag === "fork") &&
          task.modelSelection === undefined),
    ) ||
    reference === undefined
  ) {
    return composeResult("not_sent", [], assessment.rulesRevision);
  }
  const targets = targetsFor(tasks, caller);
  const deliverTaskIds = targets
    .filter((target) => target.targetKind !== "current")
    .map((target) => target.taskId);
  if (deliverTaskIds.length === 0) {
    return composeResult("continue_here", publicTasks(targets), assessment.rulesRevision);
  }
  if (
    deliverTaskIds.length > 1 &&
    (caller.runtimeMode !== "full-access" || caller.interactionMode !== "default")
  ) {
    return composeResult("not_sent", publicTasks(targets), assessment.rulesRevision);
  }
  const marker = digest(
    `${reference.preparedId}:${reference.actionId}:${reference.revision}:${reference.environmentId}:${thread.threadId}:${thread.providerSessionId}:${caller.activeRunId}`,
  ).slice(0, 10);
  const stateValue: ApprovalState = {
    version: 1,
    marker,
    reference,
    actionId,
    revision: 0,
    environmentId: scope.environmentId,
    threadId: caller.id,
    providerSessionId: thread.providerSessionId,
    providerInstanceId: thread.providerInstanceId,
    runId: caller.activeRunId!,
    runtimeMode: caller.runtimeMode,
    interactionMode: caller.interactionMode,
    ...(input.clientRequestId === undefined ? {} : { clientRequestId: input.clientRequestId }),
    ...(assessment.rulesRevision === undefined ? {} : { rulesRevision: assessment.rulesRevision }),
  };
  const state = encodeApprovalState(stateValue);
  const message = approvalMessage(marker, targets);
  const approvalSessions = access.approvalClient.sessions;
  if (
    approvalSessions !== undefined &&
    (yield* approvalSessions.findApprovalRequest(caller.id, message)) !== undefined
  ) {
    return composeResult("approval_required", [], stateValue.rulesRevision);
  }
  const approval = yield* McpClientInput.askApproval({
    key: APPROVAL_KEY,
    state,
    message,
  });
  if (approval === "asked") return composeResult("approval_required", [], stateValue.rulesRevision);
  if (approval !== "accepted") return composeResult("not_sent", [], stateValue.rulesRevision);
  const activeCaller = yield* currentCaller(stateValue, input, { scope, caller });
  if (activeCaller === undefined) return composeResult("not_sent", [], stateValue.rulesRevision);
  return yield* sendApproved(stateValue, input, scope, activeCaller);
});

export const layer = McpToolAccess.toLayer(MagicComposerToolkit, {
  t3_magic_compose: McpToolAccess.actsAsCaller(compose),
});
