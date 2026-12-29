import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MagicComposerAssessResult,
  MagicComposerDeliverInput,
} from "@t3tools/contracts/magicComposer";
import { msg } from "gt-i18n";
import {
  createMagicComposerDeliveryController,
  createMagicComposerFinalSendController,
  MAGIC_LIVE_FILL_PAUSE_MS,
  magicComposerFastBypass,
  magicComposerFinalSendContextKey,
  magicComposerSentText,
  magicComposerServerDirectives,
  magicComposerTaskDependsOn,
  magicModelRecommendations,
  type MagicComposerDeliveryOutcome,
  type MagicComposerDeliveryInput,
  type MagicComposerFinalSendInput,
  type MagicComposerFinalSendOutcome,
  type MagicComposerFinalSendState,
} from "./magicComposer.ts";

const MAX_EVENTS = 12;
type Review = Extract<MagicComposerFinalSendOutcome, { readonly _tag: "review" }>;
type SendHere = Extract<MagicComposerFinalSendOutcome, { readonly _tag: "bypass" | "send-here" }>;
type DeliveryController = ReturnType<typeof createMagicComposerDeliveryController>;
const isSafePreflightRefusal = (delivery: MagicComposerDeliveryOutcome) =>
  delivery.preflightRefusal !== undefined &&
  delivery.receipts.every((receipt) => receipt.status === "not-sent");
type DetachedDeliveryState = {
  readonly outcome: MagicComposerDeliveryOutcome;
  readonly contextKey: string;
  readonly order: number;
};
type DetachedSendAssessment = Partial<
  Pick<
    MagicComposerAssessResult,
    | "decisions"
    | "routeSummary"
    | "fill"
    | "latencyMs"
    | "needsConfirmation"
    | "confidence"
    | "modelRanking"
    | "rulesRevision"
    | "openDestination"
    | "disposition"
    | "undoMs"
    | "undoAction"
    | "allowSendHere"
  >
>;
type SessionSendReceipt = {
  readonly draftKey: string;
  readonly revision: number;
  readonly environmentId: EnvironmentId;
  readonly status: "sending" | "accepted" | "handed-off" | "retry";
  readonly sequence: number;
  readonly reason: SendHere["reason"];
  readonly assessment?: DetachedSendAssessment;
  readonly receivedAt: number;
  readonly completedAt?: number;
};

export type MagicComposerSessionStatus =
  | "idle"
  | "assessing"
  | "holding"
  | "review"
  | "retry"
  | "sending"
  | "accepted"
  | "handed-off"
  | "unknown"
  | "not-sent"
  | "bypassed";

const STATUS_LABELS: Readonly<Record<MagicComposerSessionStatus, string>> = {
  idle: msg("Nothing to check yet"),
  assessing: msg("Checking where this belongs…"),
  holding: msg("About to send"),
  review: msg("Waiting for your choice"),
  retry: msg("Nothing was sent. You can try again."),
  sending: msg("Sending"),
  accepted: msg("Sent"),
  "handed-off": msg("Handed off"),
  unknown: msg("It is not known whether everything was sent"),
  "not-sent": msg("Not everything was sent"),
  bypassed: msg("Sent as usual"),
};

export interface MagicComposerSessionEvent {
  readonly stage: "assessment" | "send-here" | "delivery";
  readonly state: "started" | "completed" | "failed" | "reconciled";
  readonly receivedAt: number;
  readonly completedAt?: number;
  readonly elapsedMs?: number;
  readonly source?: "user" | "agent";
  readonly reason?: string;
  readonly operation?: MagicComposerDeliverInput["operation"];
  readonly taskIds?: ReadonlyArray<string>;
}

export interface MagicComposerDraftPreview {
  readonly status: "checking" | "ready" | "error";
  readonly draftKey: string;
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly settingsKey: string;
  readonly targetKey: string;
  readonly result?: MagicComposerAssessResult;
  readonly error?: string;
  readonly updatedAt: number;
}

export interface MagicComposerSessionInput extends Omit<
  MagicComposerFinalSendInput<unknown>,
  "source"
> {
  readonly source?: "user";
  readonly detailLevel?: "compact" | "expanded";
  readonly previewEnabled?: boolean;
  readonly previewDelayMs?: number;
  readonly onPreviewResult?: (text: string, result: MagicComposerAssessResult) => void;
}

export interface MagicComposerSessionIdentity {
  readonly draftKey: string;
  readonly revision: number;
  readonly text: string;
  readonly environmentId: EnvironmentId;
}

export interface MagicComposerSessionSnapshot {
  readonly status: MagicComposerSessionStatus;
  readonly detailLevel: "compact" | "expanded";
  readonly finalState: MagicComposerFinalSendState;
  readonly source?: "user" | "agent";
  readonly preview?: MagicComposerDraftPreview;
  readonly outcome?: MagicComposerFinalSendOutcome;
  readonly delivery?: MagicComposerDeliveryOutcome;
  readonly detachedDelivery?: MagicComposerDeliveryOutcome;
  readonly detachedDeliveryOrder?: number;
  readonly detachedSendReceipt?: SessionSendReceipt;
  readonly owner?: { readonly draftKey: string; readonly environmentId: EnvironmentId };
  readonly remainingText: ReadonlyArray<string>;
  readonly detachedRemainingText: ReadonlyArray<string>;
  readonly sendReceipt?: SessionSendReceipt;
  readonly undoUntil?: number;
  readonly events: ReadonlyArray<MagicComposerSessionEvent>;
}

export interface MagicComposerSessionOptions {
  readonly sendHere: (
    outcome: SendHere,
    identity: MagicComposerSessionIdentity,
  ) => "accepted" | "handed-off" | Promise<"accepted" | "handed-off">;
  readonly transport: Pick<MagicComposerDeliveryInput, "candidate" | "prepareNew" | "deliver">;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

/** Headless session state shared by web, desktop, React Native and Nitro. */
export function createMagicComposerSession(options: MagicComposerSessionOptions) {
  const finalSend = createMagicComposerFinalSendController();
  const controllerFor = new WeakMap<Review, DeliveryController>();
  const confirmedReviews = new WeakSet<Review>();
  const detachedDeliveries = new Map<string, DetachedDeliveryState>();
  // oxlint-disable-next-line effecttsgo/global-date -- Session events and undo use client wall time.
  const now = options.now ?? (() => Date.now());
  // oxlint-disable-next-line effecttsgo/global-timers -- This controller owns one cancellable UI undo window.
  const setTimer = options.setTimer ?? ((callback, delay) => setTimeout(callback, delay));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  const listeners = new Set<() => void>();
  let input: (MagicComposerSessionInput & { readonly source: "user" }) | undefined;
  let contextKey: string | undefined;
  let generation = 0;
  let outcome: MagicComposerFinalSendOutcome | undefined;
  let deliveryOutcome: MagicComposerDeliveryOutcome | undefined;
  let deliveryOrder: number | undefined;
  let detachedDelivery: MagicComposerDeliveryOutcome | undefined;
  let detachedDeliveryOrder: number | undefined;
  let deliveryStarted = false;
  let deliveryBusy = false;
  let sendReceipt: SessionSendReceipt | undefined;
  let detachedSendReceipt: SessionSendReceipt | undefined;
  let remainingText: ReadonlyArray<string> = [];
  let detachedRemainingText: ReadonlyArray<string> = [];
  let sendOutcome: SendHere | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let undoUntil: number | undefined;
  let events: ReadonlyArray<MagicComposerSessionEvent> = [];
  let detailLevel: "compact" | "expanded" = "compact";
  let disposed = false;
  let operationOrder = 0;
  let preview: MagicComposerDraftPreview | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduledPreviewKey: string | undefined;
  let previewAbort: AbortController | undefined;
  let lastPreviewEnabled: boolean | undefined;
  let lastPreviewText: string | undefined;
  let lastSyncedText: string | undefined;
  let lastSyncedDraftKey: string | undefined;

  const detachedDeliveryKey = (review: Review) =>
    JSON.stringify([review.draftKey, review.revision, review.environmentId, review.actionId]);
  const storeDetachedDelivery = (
    result: MagicComposerDeliveryOutcome,
    key: string | undefined,
    order = ++operationOrder,
  ) => {
    if (!key) return;
    const id = detachedDeliveryKey(result.review);
    detachedDeliveries.delete(id);
    detachedDeliveries.set(id, { outcome: result, contextKey: key, order });
    detachedDelivery = result;
    detachedDeliveryOrder = order;
    detachedRemainingText = heldTaskText(result.review);
    const settled = [...detachedDeliveries.entries()].filter(
      ([, state]) => !hasPendingDelivery(state.outcome),
    );
    for (const [settledId] of settled.slice(0, -1)) detachedDeliveries.delete(settledId);
  };
  const pruneSettledDetachedDeliveries = () => {
    for (const [id, state] of detachedDeliveries) {
      if (!hasPendingDelivery(state.outcome)) detachedDeliveries.delete(id);
    }
    const latestDetached = [...detachedDeliveries.values()].at(-1);
    detachedDelivery = latestDetached?.outcome;
    detachedDeliveryOrder = latestDetached?.order;
    detachedRemainingText = latestDetached ? heldTaskText(latestDetached.outcome.review) : [];
  };
  const takeDetachedDelivery = (nextInput: MagicComposerSessionInput, nextKey: string) => {
    const entry = [...detachedDeliveries.entries()].find(([, state]) => {
      const review = state.outcome.review;
      return (
        state.contextKey === nextKey &&
        review.draftKey === nextInput.draftKey &&
        review.revision === nextInput.revision &&
        review.text === nextInput.text &&
        review.environmentId === nextInput.environmentId
      );
    });
    if (!entry) return undefined;
    detachedDeliveries.delete(entry[0]);
    return entry[1];
  };

  const finalState = () => finalSend.getState();
  const status = (): MagicComposerSessionStatus => {
    if (deliveryBusy || sendReceipt?.status === "sending") return "sending";
    if (sendReceipt?.status === "accepted") return "accepted";
    if (sendReceipt?.status === "handed-off") return "handed-off";
    if (sendReceipt?.status === "retry") return "retry";
    if (deliveryOutcome) {
      const receipts = deliveryOutcome.receipts.map((receipt) => receipt.status);
      if (receipts.length > 0 && receipts.every((value) => value === "accepted")) return "accepted";
      if (receipts.includes("unresolved")) return "unknown";
      if (receipts.includes("not-sent")) return "not-sent";
    }
    if (timer !== undefined) return "holding";
    switch (finalState()._tag) {
      case "assessing":
        return "assessing";
      case "retry":
        return "retry";
      case "review":
        return "review";
      case "idle":
        return outcome?._tag === "bypass" ? "bypassed" : "idle";
    }
  };

  const sessionInput = (
    nextInput: MagicComposerSessionInput,
  ): MagicComposerSessionInput & { readonly source: "user" } => ({
    ...nextInput,
    source: nextInput.source ?? "user",
  });
  const previewTargetKey = (nextInput: MagicComposerSessionInput) => {
    if (nextInput.target.kind === "existing") return `existing:${nextInput.target.threadId}`;
    const projectId = nextInput.projectId ?? nextInput.target.projectId ?? "";
    const envMode = nextInput.envMode ?? nextInput.target.envMode ?? "";
    return `new:${projectId}:${envMode}:${nextInput.explicitProject === true}:${nextInput.explicitModel === true}:${nextInput.explicitEffort === true}`;
  };
  const previewKeyOf = (nextInput: MagicComposerSessionInput) =>
    JSON.stringify([
      nextInput.draftKey,
      nextInput.environmentId,
      nextInput.text,
      nextInput.settingsKey,
      previewTargetKey(nextInput),
    ]);
  const previewMatches = (
    current: MagicComposerDraftPreview,
    nextInput: MagicComposerSessionInput,
  ) =>
    current.draftKey === nextInput.draftKey &&
    current.environmentId === nextInput.environmentId &&
    current.text === nextInput.text &&
    current.settingsKey === nextInput.settingsKey &&
    current.targetKey === previewTargetKey(nextInput);
  const previewEligible = (nextInput: MagicComposerSessionInput) =>
    status() === "idle" &&
    nextInput.enabled &&
    nextInput.canAssess &&
    !nextInput.guest &&
    !nextInput.unsupportedTarget &&
    !nextInput.hasAttachments &&
    magicComposerFastBypass(nextInput.text) === null;
  const previewTargetFor = (nextInput: MagicComposerSessionInput) => {
    if (nextInput.target.kind === "existing") {
      return { kind: "existing" as const, threadId: nextInput.target.threadId };
    }
    const projectId = nextInput.projectId ?? nextInput.target.projectId;
    return {
      kind: "new" as const,
      ...(projectId !== undefined ? { projectId } : {}),
      ...(nextInput.explicitProject ? { explicitProject: true } : {}),
      ...(nextInput.explicitModel ? { explicitModel: true } : {}),
      ...(nextInput.explicitEffort ? { explicitEffort: true } : {}),
    };
  };
  const stopPreviewWork = () => {
    if (previewTimer !== undefined) clearTimer(previewTimer);
    previewTimer = undefined;
    scheduledPreviewKey = undefined;
    previewAbort?.abort();
    previewAbort = undefined;
  };
  const runPreview = (nextInput: MagicComposerSessionInput) => {
    if (disposed) return;
    const targetKey = previewTargetKey(nextInput);
    const key = previewKeyOf(nextInput);
    preview = {
      status: "checking",
      draftKey: nextInput.draftKey,
      environmentId: nextInput.environmentId,
      text: nextInput.text,
      settingsKey: nextInput.settingsKey,
      targetKey,
      updatedAt: now(),
    };
    publish();
    const controller = new AbortController();
    previewAbort = controller;
    void nextInput
      .assess(
        {
          environmentId: nextInput.environmentId,
          input: {
            text: nextInput.text,
            dryRun: true,
            target: previewTargetFor(nextInput),
          },
        },
        { signal: controller.signal },
      )
      .then((outcome) => {
        if (
          controller.signal.aborted ||
          disposed ||
          status() !== "idle" ||
          input === undefined ||
          previewKeyOf(input) !== key
        )
          return;
        if (outcome._tag === "Success") {
          preview = {
            status: "ready",
            draftKey: nextInput.draftKey,
            environmentId: nextInput.environmentId,
            text: nextInput.text,
            settingsKey: nextInput.settingsKey,
            targetKey,
            result: outcome.value,
            updatedAt: now(),
          };
          nextInput.onPreviewResult?.(nextInput.text, outcome.value);
          publish();
          return;
        }
        preview = {
          status: "error",
          draftKey: nextInput.draftKey,
          environmentId: nextInput.environmentId,
          text: nextInput.text,
          settingsKey: nextInput.settingsKey,
          targetKey,
          error: "assess-failed",
          updatedAt: now(),
        };
        publish();
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          disposed ||
          status() !== "idle" ||
          input === undefined ||
          previewKeyOf(input) !== key
        )
          return;
        preview = {
          status: "error",
          draftKey: nextInput.draftKey,
          environmentId: nextInput.environmentId,
          text: nextInput.text,
          settingsKey: nextInput.settingsKey,
          targetKey,
          error: error instanceof Error ? error.message : "assess-failed",
          updatedAt: now(),
        };
        publish();
      });
  };
  const syncPreview = (nextInput: MagicComposerSessionInput) => {
    const eligible = previewEligible(nextInput);
    const enabled = nextInput.previewEnabled === true;
    if (!eligible || !enabled) {
      stopPreviewWork();
      if (
        preview !== undefined &&
        (!eligible ||
          preview.draftKey !== nextInput.draftKey ||
          preview.environmentId !== nextInput.environmentId ||
          preview.text !== nextInput.text ||
          preview.settingsKey !== nextInput.settingsKey ||
          preview.targetKey !== previewTargetKey(nextInput))
      ) {
        preview = undefined;
        publish();
      }
      lastPreviewEnabled = nextInput.previewEnabled;
      lastPreviewText = nextInput.text;
      lastSyncedText = nextInput.text;
      lastSyncedDraftKey = nextInput.draftKey;
      return;
    }
    const nextKey = previewKeyOf(nextInput);
    const reopenedAfterError =
      lastPreviewEnabled !== true &&
      preview !== undefined &&
      previewMatches(preview, nextInput) &&
      preview.status === "error";
    if (
      (preview !== undefined && previewMatches(preview, nextInput) && !reopenedAfterError) ||
      (previewTimer !== undefined && scheduledPreviewKey === nextKey)
    ) {
      lastPreviewEnabled = true;
      lastPreviewText = nextInput.text;
      lastSyncedText = nextInput.text;
      lastSyncedDraftKey = nextInput.draftKey;
      return;
    }
    stopPreviewWork();
    if (preview !== undefined && !previewMatches(preview, nextInput)) {
      preview = undefined;
      publish();
    }
    const openedOnExistingText =
      lastPreviewEnabled !== true &&
      lastSyncedText === nextInput.text &&
      lastPreviewText === nextInput.text &&
      lastSyncedDraftKey === nextInput.draftKey;
    const delayMs = openedOnExistingText
      ? 0
      : (nextInput.previewDelayMs ?? MAGIC_LIVE_FILL_PAUSE_MS);
    const scheduledInput = nextInput;
    scheduledPreviewKey = nextKey;
    previewTimer = setTimer(() => {
      previewTimer = undefined;
      scheduledPreviewKey = undefined;
      if (disposed || input === undefined) return;
      if (!previewEligible(input) || input.previewEnabled !== true) return;
      if (previewKeyOf(input) !== previewKeyOf(scheduledInput)) return;
      runPreview(input);
    }, delayMs);
    lastPreviewEnabled = true;
    lastPreviewText = nextInput.text;
    lastSyncedText = nextInput.text;
    lastSyncedDraftKey = nextInput.draftKey;
  };

  let snapshot: MagicComposerSessionSnapshot = {
    status: "idle",
    detailLevel,
    finalState: finalState(),
    remainingText,
    detachedRemainingText,
    events,
  };
  const publish = () => {
    if (disposed) return;
    const visibleDetachedDelivery =
      detachedDelivery !== undefined &&
      input?.draftKey === detachedDelivery.review.draftKey &&
      input.environmentId === detachedDelivery.review.environmentId
        ? detachedDelivery
        : undefined;
    const visibleDetachedSendReceipt =
      detachedSendReceipt &&
      input?.draftKey === detachedSendReceipt.draftKey &&
      input.environmentId === detachedSendReceipt.environmentId
        ? detachedSendReceipt
        : undefined;
    const next: MagicComposerSessionSnapshot = {
      status: status(),
      detailLevel,
      finalState: finalState(),
      ...(input ? { source: input.source ?? "user" } : {}),
      ...(preview ? { preview } : {}),
      ...(input ? { owner: { draftKey: input.draftKey, environmentId: input.environmentId } } : {}),
      ...(outcome ? { outcome } : {}),
      ...(deliveryOutcome ? { delivery: deliveryOutcome } : {}),
      ...(visibleDetachedDelivery ? { detachedDelivery: visibleDetachedDelivery } : {}),
      ...(visibleDetachedDelivery && detachedDeliveryOrder !== undefined
        ? { detachedDeliveryOrder }
        : {}),
      ...(visibleDetachedSendReceipt ? { detachedSendReceipt: visibleDetachedSendReceipt } : {}),
      remainingText,
      detachedRemainingText: visibleDetachedDelivery ? detachedRemainingText : [],
      ...(sendReceipt ? { sendReceipt } : {}),
      ...(undoUntil !== undefined ? { undoUntil } : {}),
      events,
    };
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const record = (scope: number, event: MagicComposerSessionEvent) => {
    if (scope !== generation || disposed) return;
    events = [...events, event].slice(-MAX_EVENTS);
    publish();
  };
  const stopTimer = () => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    undoUntil = undefined;
  };
  const currentIdentity = (): MagicComposerSessionIdentity | undefined =>
    input && {
      draftKey: input.draftKey,
      revision: input.revision,
      text: input.text,
      environmentId: input.environmentId,
    };
  const matchesIdentity = (identity: MagicComposerSessionIdentity) => {
    const current = currentIdentity();
    return current !== undefined && sameIdentity(current, identity);
  };
  const isCurrentReview = (review: Review) =>
    input !== undefined &&
    contextKey === magicComposerFinalSendContextKey(input) &&
    input.draftKey === review.draftKey &&
    input.revision === review.revision &&
    input.text === review.text &&
    input.environmentId === review.environmentId;

  const sendNormal = async (result: SendHere, scope: number) => {
    const identity = currentIdentity();
    if (disposed || !identity || scope !== generation || !matchesIdentity(identity) || !input)
      return "ignored" as const;
    if (
      sendReceipt?.status === "sending" ||
      sendReceipt?.status === "accepted" ||
      sendReceipt?.status === "handed-off"
    )
      return "ignored" as const;
    sendOutcome = result;
    const assessment = result._tag === "send-here" ? result.assessment : undefined;
    const directives = magicComposerServerDirectives(assessment);
    const metadata: Omit<SessionSendReceipt, "status" | "completedAt"> = {
      draftKey: identity.draftKey,
      revision: identity.revision,
      environmentId: identity.environmentId,
      reason: result.reason,
      receivedAt: now(),
      sequence: ++operationOrder,
      ...(assessment
        ? {
            assessment: {
              ...(assessment.decisions ? { decisions: assessment.decisions } : {}),
              ...(assessment.routeSummary ? { routeSummary: assessment.routeSummary } : {}),
              ...(assessment.fill ? { fill: assessment.fill } : {}),
              ...(assessment.latencyMs !== undefined ? { latencyMs: assessment.latencyMs } : {}),
              ...(assessment.needsConfirmation !== undefined
                ? { needsConfirmation: assessment.needsConfirmation }
                : {}),
              ...(assessment.confidence !== undefined ? { confidence: assessment.confidence } : {}),
              ...(assessment.modelRanking ? { modelRanking: assessment.modelRanking } : {}),
              ...(directives.rulesRevision !== undefined
                ? { rulesRevision: directives.rulesRevision }
                : {}),
              ...(directives.openDestination !== undefined
                ? { openDestination: directives.openDestination }
                : {}),
              ...(directives.disposition !== undefined
                ? { disposition: directives.disposition }
                : {}),
              ...(directives.undoAction !== undefined ? { undoAction: directives.undoAction } : {}),
              ...(directives.allowSendHere !== undefined
                ? { allowSendHere: directives.allowSendHere }
                : {}),
            },
          }
        : {}),
    };
    sendReceipt = { ...metadata, status: "sending" };
    const claim = sendReceipt;
    const startedAt = now();
    record(scope, {
      stage: "send-here",
      state: "started",
      receivedAt: startedAt,
      source: input.source,
    });
    try {
      const state = await options.sendHere(result, identity);
      const receipt = {
        ...metadata,
        status: state,
        completedAt: now(),
      } as const;
      pruneSettledDetachedDeliveries();
      if (sendReceipt === claim) sendReceipt = receipt;
      else if (detachedSendReceipt === claim) detachedSendReceipt = receipt;
      else return state;
      const completedAt = now();
      record(scope, {
        stage: "send-here",
        state: "completed",
        receivedAt: startedAt,
        completedAt,
        elapsedMs: Math.max(0, completedAt - startedAt),
        source: input.source,
      });
      if (scope !== generation) publish();
      return state;
    } catch {
      if (sendReceipt === claim || detachedSendReceipt === claim) {
        const receipt = {
          ...metadata,
          status: "retry",
          completedAt: now(),
        } as const;
        if (sendReceipt === claim) sendReceipt = receipt;
        else detachedSendReceipt = receipt;
        const completedAt = now();
        record(scope, {
          stage: "send-here",
          state: "failed",
          receivedAt: startedAt,
          completedAt,
          elapsedMs: Math.max(0, completedAt - startedAt),
          source: input.source,
        });
        if (scope !== generation) publish();
      }
      return "retry" as const;
    }
  };

  const trackDelivery =
    (scope: number): MagicComposerDeliveryInput["deliver"] =>
    async (environmentId, request) => {
      const receivedAt = now();
      record(scope, {
        stage: "delivery",
        state: "started",
        receivedAt,
        operation: request.operation,
        ...(request.taskIds ? { taskIds: request.taskIds } : {}),
      });
      const result = await options.transport.deliver(environmentId, request);
      const completedAt = now();
      record(scope, {
        stage: "delivery",
        state: "completed",
        receivedAt,
        completedAt,
        elapsedMs: Math.max(0, completedAt - receivedAt),
        operation: request.operation,
        ...(request.taskIds ? { taskIds: request.taskIds } : {}),
      });
      return result;
    };

  const dispatch = async (review: Review, confirmed = false) => {
    const scope = generation;
    if (disposed || !isCurrentReview(review) || deliveryStarted || deliveryBusy) return undefined;
    const reviewedContextKey = contextKey;
    stopTimer();
    deliveryStarted = true;
    deliveryBusy = true;
    const order = ++operationOrder;
    const startedAt = now();
    publish();
    const controller = controllerFor.get(review) ?? createMagicComposerDeliveryController();
    controllerFor.set(review, controller);
    if (confirmed) confirmedReviews.add(review);
    try {
      const result = await controller.deliver({
        review,
        ...(confirmed ? { confirmed: true } : {}),
        isCurrent: () => scope === generation && isCurrentReview(review),
        ...(options.transport.candidate ? { candidate: options.transport.candidate } : {}),
        ...(options.transport.prepareNew ? { prepareNew: options.transport.prepareNew } : {}),
        deliver: trackDelivery(scope),
      });
      const completedAt = now();
      if (scope === generation) {
        deliveryOutcome = result;
        deliveryOrder = order;
        remainingText = heldTaskText(result.review);
        deliveryStarted = !isSafePreflightRefusal(result);
        record(scope, {
          stage: "delivery",
          state: "reconciled",
          receivedAt: startedAt,
          completedAt,
          elapsedMs: Math.max(0, completedAt - startedAt),
        });
      } else {
        storeDetachedDelivery(result, reviewedContextKey, order);
        detachedRemainingText = heldTaskText(result.review);
        publish();
      }
      return result;
    } catch {
      const completedAt = now();
      record(scope, {
        stage: "delivery",
        state: "failed",
        receivedAt: startedAt,
        completedAt,
        elapsedMs: Math.max(0, completedAt - startedAt),
      });
      return undefined;
    } finally {
      if (scope === generation) {
        deliveryBusy = false;
        publish();
      }
    }
  };

  const sync = (sessionNext: MagicComposerSessionInput) => {
    if (disposed) return;
    const nextInput = sessionInput(sessionNext);
    const nextKey = magicComposerFinalSendContextKey(nextInput);
    const nextDetail = nextInput.detailLevel ?? detailLevel;
    const changed = contextKey !== nextKey || detailLevel !== nextDetail;
    if (contextKey !== nextKey) {
      if (
        detachedSendReceipt &&
        (detachedSendReceipt.draftKey !== nextInput.draftKey ||
          detachedSendReceipt.environmentId !== nextInput.environmentId)
      )
        detachedSendReceipt = undefined;
      if (deliveryOutcome) {
        storeDetachedDelivery(deliveryOutcome, contextKey, deliveryOrder);
        detachedRemainingText = remainingText;
      } else if (remainingText.length > 0) {
        detachedRemainingText = remainingText;
      }
      if (sendReceipt) {
        detachedSendReceipt = sendReceipt;
      }
      generation += 1;
      stopTimer();
      outcome = undefined;
      deliveryOutcome = undefined;
      deliveryOrder = undefined;
      remainingText = [];
      deliveryStarted = false;
      deliveryBusy = false;
      const reattached = takeDetachedDelivery(nextInput, nextKey);
      deliveryOutcome = reattached?.outcome;
      deliveryOrder = reattached?.order;
      if (reattached) {
        remainingText = heldTaskText(reattached.outcome.review);
        deliveryBusy = false;
      }
      const latestDetached = [...detachedDeliveries.values()].at(-1);
      detachedDelivery = latestDetached?.outcome;
      detachedDeliveryOrder = latestDetached?.order;
      detachedRemainingText = latestDetached ? heldTaskText(latestDetached.outcome.review) : [];
      sendReceipt = undefined;
      sendOutcome = undefined;
      events = [];
    }
    input = nextInput;
    contextKey = nextKey;
    detailLevel = nextDetail;
    finalSend.sync(nextInput);
    syncPreview(nextInput);
    if (changed) publish();
  };

  const submit = async (sessionNext: MagicComposerSessionInput) => {
    if (disposed) return { _tag: "ignored" } as const;
    const nextInput = sessionInput(sessionNext);
    sync(nextInput);
    stopPreviewWork();
    if (preview !== undefined) {
      preview = undefined;
      publish();
    }
    const scope = generation;
    const receivedAt = now();
    const result = await finalSend.submit({
      ...nextInput,
      assess: async (request, assessOptions) => {
        const startedAt = now();
        record(scope, {
          stage: "assessment",
          state: "started",
          receivedAt: startedAt,
          source: nextInput.source,
        });
        try {
          const answer = await nextInput.assess(request, assessOptions);
          const completedAt = now();
          record(scope, {
            stage: "assessment",
            state: answer._tag === "Success" ? "completed" : "failed",
            receivedAt: startedAt,
            completedAt,
            elapsedMs: Math.max(0, completedAt - startedAt),
            source: nextInput.source,
          });
          return answer;
        } catch (error) {
          const completedAt = now();
          record(scope, {
            stage: "assessment",
            state: "failed",
            receivedAt: startedAt,
            completedAt,
            elapsedMs: Math.max(0, completedAt - startedAt),
            source: nextInput.source,
          });
          throw error;
        }
      },
    });
    if (scope !== generation || result._tag === "ignored" || result._tag === "stale") return result;
    outcome = result;
    const mixedRelations =
      result._tag === "review" &&
      result.disposition === undefined &&
      result.tasks.some((task) => task.relation === "independent") &&
      result.tasks.some((task) => task.relation !== "independent");
    if (
      result._tag === "review" &&
      result.autoApply &&
      !result.needsConfirmation &&
      !mixedRelations
    ) {
      const undoMs = result.undoMs;
      undoUntil = now() + undoMs;
      const timerGeneration = generation;
      let scheduled: ReturnType<typeof setTimeout>;
      scheduled = setTimer(() => {
        if (timer !== scheduled || timerGeneration !== generation || !isCurrentReview(result))
          return;
        timer = undefined;
        undoUntil = undefined;
        void dispatch(result);
        publish();
      }, undoMs);
      timer = scheduled;
      publish();
    } else if (result._tag === "send-here" || result._tag === "bypass") {
      publish();
      if (result._tag === "bypass") {
        const completedAt = now();
        record(scope, {
          stage: "assessment",
          state: "completed",
          receivedAt,
          completedAt,
          elapsedMs: Math.max(0, completedAt - receivedAt),
          source: nextInput.source,
          reason: result.reason,
        });
      }
      await sendNormal(result, scope);
    } else publish();
    return result;
  };

  const confirm = () => {
    if (
      disposed ||
      timer !== undefined ||
      deliveryOutcome !== undefined ||
      deliveryStarted ||
      deliveryBusy
    )
      return Promise.resolve(undefined);
    const review = outcome?._tag === "review" ? outcome : undefined;
    return review && isCurrentReview(review) ? dispatch(review, true) : Promise.resolve(undefined);
  };
  const confirmIndependent = () => {
    if (
      disposed ||
      timer !== undefined ||
      deliveryOutcome !== undefined ||
      deliveryStarted ||
      deliveryBusy
    )
      return Promise.resolve(undefined);
    const review = outcome?._tag === "review" ? outcome : undefined;
    if (!review || !isCurrentReview(review)) return Promise.resolve(undefined);
    const independent = review.tasks.filter((task) => task.relation === "independent");
    const hasHeld = review.tasks.some((task) => task.relation !== "independent");
    if (independent.length === 0 || !hasHeld) return Promise.resolve(undefined);
    let readyIds = new Set(independent.map((task) => task.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of independent) {
        if (!readyIds.has(task.id)) continue;
        const dependsOn = magicComposerTaskDependsOn(task);
        if (dependsOn.some((id) => !readyIds.has(id))) {
          readyIds.delete(task.id);
          changed = true;
        }
      }
    }
    const ready = independent.filter((task) => readyIds.has(task.id));
    if (ready.length === 0) return Promise.resolve(undefined);
    const partialReview = { ...review, tasks: ready };
    remainingText = heldTaskText(partialReview);
    return dispatch(partialReview, true);
  };
  const cancel = () => {
    if (
      disposed ||
      deliveryStarted ||
      deliveryBusy ||
      sendReceipt?.status === "sending" ||
      sendReceipt?.status === "accepted" ||
      sendReceipt?.status === "handed-off"
    )
      return false;
    stopPreviewWork();
    stopTimer();
    generation += 1;
    finalSend.invalidate();
    outcome = undefined;
    deliveryOutcome = undefined;
    deliveryOrder = undefined;
    remainingText = [];
    deliveryStarted = false;
    sendReceipt = undefined;
    sendOutcome = undefined;
    events = [];
    publish();
    return true;
  };
  const sendHereBlocked = () =>
    (outcome?._tag === "review" && outcome.allowSendHere === false) ||
    (outcome?._tag === "retry" && outcome.reason === "hold" && outcome.allowSendHere !== true);
  const sendHere = async (identity: MagicComposerSessionIdentity) => {
    if (
      disposed ||
      !matchesIdentity(identity) ||
      deliveryStarted ||
      deliveryBusy ||
      sendReceipt?.status === "sending" ||
      sendReceipt?.status === "accepted" ||
      sendReceipt?.status === "handed-off" ||
      sendHereBlocked()
    )
      return "ignored" as const;
    stopPreviewWork();
    if (deliveryOutcome && !isSafePreflightRefusal(deliveryOutcome)) return "ignored" as const;
    if (outcome?._tag === "retry" && outcome.reason === "hold" && outcome.allowSendHere === true) {
      const held = outcome;
      stopTimer();
      const final = {
        _tag: "send-here" as const,
        text: held.text,
        reason: "cancelled" as const,
        ...(held.assessment ? { assessment: held.assessment } : {}),
      };
      outcome = final;
      deliveryOutcome = undefined;
      deliveryOrder = undefined;
      remainingText = [];
      deliveryStarted = false;
      publish();
      return sendNormal(final, generation);
    }
    const final = finalSend.cancelAndSendHere();
    if (final._tag !== "send-here") return "ignored" as const;
    stopTimer();
    outcome = final;
    deliveryOutcome = undefined;
    deliveryOrder = undefined;
    remainingText = [];
    deliveryStarted = false;
    publish();
    return sendNormal(final, generation);
  };
  const undo = (identity: MagicComposerSessionIdentity) => {
    if (timer === undefined) return Promise.resolve("ignored" as const);
    const review = outcome?._tag === "review" ? outcome : undefined;
    if (review?.undoAction === "keepDraft" || review?.allowSendHere === false) {
      cancel();
      return Promise.resolve("ignored" as const);
    }
    return sendHere(identity);
  };
  const retrySendHere = async (identity: MagicComposerSessionIdentity) => {
    if (
      !matchesIdentity(identity) ||
      disposed ||
      sendReceipt?.status !== "retry" ||
      !sendOutcome ||
      deliveryStarted ||
      sendHereBlocked()
    )
      return "ignored" as const;
    return sendNormal(sendOutcome, generation);
  };
  const runReconcile = async (kind: "retry" | "status") => {
    if (
      disposed ||
      deliveryBusy ||
      !deliveryOutcome ||
      !input ||
      !isCurrentReview(deliveryOutcome.review)
    )
      return undefined;
    const scope = generation;
    const previous = deliveryOutcome;
    const reviewedContextKey = contextKey;
    const order = ++operationOrder;
    const controller =
      controllerFor.get(previous.review) ?? createMagicComposerDeliveryController();
    controllerFor.set(previous.review, controller);
    deliveryBusy = true;
    publish();
    try {
      const request = {
        review: previous.review,
        ...(kind === "retry" && confirmedReviews.has(previous.review) ? { confirmed: true } : {}),
        isCurrent: () => scope === generation && isCurrentReview(previous.review),
        ...(options.transport.candidate ? { candidate: options.transport.candidate } : {}),
        ...(options.transport.prepareNew ? { prepareNew: options.transport.prepareNew } : {}),
        deliver: trackDelivery(scope),
      };
      const next =
        kind === "retry"
          ? await controller.retry(request, previous)
          : await controller.status(request, previous);
      if (scope === generation) {
        deliveryOutcome = next;
        deliveryOrder = order;
      } else storeDetachedDelivery(next, reviewedContextKey, order);
      if (scope === generation) remainingText = heldTaskText(next.review);
      else detachedRemainingText = heldTaskText(next.review);
      publish();
      return next;
    } finally {
      if (scope === generation) deliveryBusy = false;
      publish();
    }
  };
  const refreshDetachedStatus = async () => {
    const previous = snapshot.detachedDelivery;
    if (disposed || !previous) return undefined;
    const ownerKey = contextKey;
    const storedKey = detachedDeliveries.get(detachedDeliveryKey(previous.review))?.contextKey;
    const controller =
      controllerFor.get(previous.review) ?? createMagicComposerDeliveryController();
    controllerFor.set(previous.review, controller);
    const next = await controller.status(
      {
        review: previous.review,
        isCurrent: () => true,
        deliver: options.transport.deliver,
      },
      previous,
    );
    if (disposed || contextKey !== ownerKey || detachedDelivery !== previous) return undefined;
    storeDetachedDelivery(next, storedKey);
    publish();
    return next;
  };

  return {
    subscribe(listener: () => void) {
      disposed = false;
      listeners.add(listener);
      publish();
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    sync,
    submit,
    confirm,
    confirmIndependent,
    cancel,
    sendHere,
    undo,
    retrySendHere,
    retry: () => runReconcile("retry"),
    refreshStatus: () => runReconcile("status"),
    refreshDetachedStatus,
    dispose() {
      stopPreviewWork();
      stopTimer();
      generation += 1;
      finalSend.invalidate();
      outcome = undefined;
      if (!deliveryBusy) deliveryStarted = false;
      deliveryBusy = false;
      disposed = true;
      listeners.clear();
    },
  };
}

function presentMagicDecisions(decisions: MagicComposerAssessResult["decisions"] | undefined) {
  return (decisions ?? []).map((decision) => ({
    stage: decision.stage,
    ...(decision.engine !== undefined ? { engine: decision.engine } : {}),
    ...(decision.participant !== undefined ? { participant: decision.participant } : {}),
    ...(decision.model !== undefined ? { model: decision.model } : {}),
    latencyMs: decision.latencyMs,
    questionCount: decision.questionCount,
    optionCount: decision.optionCount,
    ...(decision.choices !== undefined ? { choices: decision.choices } : {}),
  }));
}

export function magicComposerSessionDisplay(snapshot: MagicComposerSessionSnapshot) {
  const review =
    snapshot.delivery?.review ??
    (snapshot.outcome?._tag === "review" ? snapshot.outcome : undefined);
  const lastEvent = snapshot.events.at(-1);
  const assess: MagicComposerAssessResult | undefined =
    review?.assessment ??
    (snapshot.outcome?._tag === "send-here" ? snapshot.outcome.assessment : undefined);
  const detachedRouteIsLatest =
    !assess &&
    snapshot.detachedDelivery &&
    snapshot.detachedDeliveryOrder !== undefined &&
    snapshot.detachedDeliveryOrder > (snapshot.detachedSendReceipt?.sequence ?? -Infinity);
  const detachedRouteAssessment = detachedRouteIsLatest
    ? snapshot.detachedDelivery?.review.assessment
    : undefined;
  const detachedSend =
    !assess &&
    !detachedRouteIsLatest &&
    snapshot.detachedSendReceipt &&
    snapshot.owner?.draftKey === snapshot.detachedSendReceipt.draftKey &&
    snapshot.owner.environmentId === snapshot.detachedSendReceipt.environmentId
      ? snapshot.detachedSendReceipt
      : undefined;
  const preflightRefusal = snapshot.delivery?.preflightRefusal;
  const safePreflightRefusal =
    snapshot.delivery !== undefined && isSafePreflightRefusal(snapshot.delivery);
  const deliveryHasWritesOrUncertainty =
    snapshot.delivery !== undefined && !isSafePreflightRefusal(snapshot.delivery);
  const currentReview =
    snapshot.finalState._tag === "review" &&
    review !== undefined &&
    snapshot.owner !== undefined &&
    review.draftKey === snapshot.owner.draftKey &&
    review.environmentId === snapshot.owner?.environmentId &&
    review.revision === snapshot.finalState.revision;
  const currentAssessment =
    snapshot.finalState._tag === "assessing" &&
    snapshot.finalState.draftKey === snapshot.owner?.draftKey;
  const assessmentFailure =
    snapshot.finalState._tag === "retry" &&
    snapshot.outcome?._tag === "retry" &&
    snapshot.finalState.draftKey === snapshot.owner?.draftKey;
  const retryableGroups = snapshot.delivery?.preparedGroups.filter((group) => {
    const statuses = group.taskIds.map(
      (taskId) => snapshot.delivery?.receipts.find((receipt) => receipt.taskId === taskId)?.status,
    );
    return statuses.includes("not-sent") && !statuses.includes("unresolved");
  });
  const hasStatusTasks = snapshot.delivery?.preparedGroups.some((group) =>
    group.taskIds.some(
      (taskId) =>
        snapshot.delivery?.receipts.find((receipt) => receipt.taskId === taskId)?.status ===
        "unresolved",
    ),
  );
  const canAbandonToHere =
    !deliveryHasWritesOrUncertainty &&
    snapshot.sendReceipt === undefined &&
    (currentReview || currentAssessment || assessmentFailure || safePreflightRefusal);
  const held = snapshot.outcome?._tag === "retry" && snapshot.outcome.reason === "hold";
  const retryAssessment = held ? snapshot.outcome?.assessment : undefined;
  const visiblePreview =
    snapshot.status === "idle" &&
    snapshot.preview !== undefined &&
    snapshot.owner !== undefined &&
    snapshot.preview.draftKey === snapshot.owner.draftKey &&
    snapshot.preview.environmentId === snapshot.owner.environmentId
      ? snapshot.preview
      : undefined;
  const previewAssessment =
    snapshot.status === "idle" &&
    assess === undefined &&
    retryAssessment === undefined &&
    detachedRouteAssessment === undefined &&
    detachedSend?.assessment === undefined
      ? visiblePreview?.result
      : undefined;
  const directives = magicComposerServerDirectives(
    assess ??
      retryAssessment ??
      detachedRouteAssessment ??
      detachedSend?.assessment ??
      previewAssessment,
  );
  const undoAction = directives.undoAction ?? review?.undoAction;
  const allowSendHere =
    held && snapshot.outcome?._tag === "retry"
      ? snapshot.outcome.allowSendHere
      : (directives.allowSendHere ?? review?.allowSendHere);
  const disposition = directives.disposition ?? review?.disposition ?? (held ? "hold" : undefined);
  const bypassSending = snapshot.status === "sending" && snapshot.outcome?._tag === "bypass";
  return {
    status: snapshot.status,
    label: held ? msg("Stopped. Nothing was sent.") : STATUS_LABELS[snapshot.status],
    showStatus:
      (!bypassSending &&
        snapshot.status !== "idle" &&
        snapshot.status !== "accepted" &&
        snapshot.status !== "handed-off" &&
        snapshot.status !== "bypassed") ||
      snapshot.detachedDelivery?.receipts.some((receipt) => receipt.status === "unresolved") ===
        true,
    detailLevel: snapshot.detailLevel,
    source: snapshot.source,
    ...(visiblePreview !== undefined ? { preview: visiblePreview } : {}),
    ...(directives.rulesRevision !== undefined ? { rulesRevision: directives.rulesRevision } : {}),
    ...(directives.openDestination !== undefined
      ? { openDestination: directives.openDestination }
      : {}),
    ...(undoAction !== undefined ? { undoAction } : {}),
    ...(allowSendHere !== undefined ? { allowSendHere } : {}),
    ...(disposition !== undefined ? { disposition } : {}),
    reason:
      preflightRefusal?.reason ??
      snapshot.delivery?.receipts.find((receipt) => receipt.reason)?.reason ??
      (held ? (retryAssessment?.reason ?? "hold") : undefined) ??
      lastEvent?.reason ??
      detachedSend?.reason,
    receivedAt: lastEvent?.receivedAt ?? detachedSend?.receivedAt,
    completedAt: lastEvent?.completedAt ?? detachedSend?.completedAt,
    elapsedMs:
      lastEvent?.elapsedMs ??
      (detachedSend?.completedAt === undefined
        ? undefined
        : Math.max(0, detachedSend.completedAt - detachedSend.receivedAt)) ??
      previewAssessment?.latencyMs,
    decisions: presentMagicDecisions(
      assess?.decisions ??
        retryAssessment?.decisions ??
        detachedRouteAssessment?.decisions ??
        detachedSend?.assessment?.decisions ??
        previewAssessment?.decisions,
    ),
    routeSummary:
      assess?.routeSummary ??
      detachedRouteAssessment?.routeSummary ??
      detachedSend?.assessment?.routeSummary ??
      previewAssessment?.routeSummary ??
      [],
    alternatives: assess
      ? magicModelRecommendations(assess)
      : detachedRouteAssessment
        ? magicModelRecommendations(detachedRouteAssessment)
        : detachedSend?.assessment
          ? magicModelRecommendations(detachedSend.assessment)
          : previewAssessment
            ? magicModelRecommendations(previewAssessment)
            : [],
    receipt: snapshot.delivery,
    detachedReceipt: detachedRouteIsLatest ? snapshot.detachedDelivery : undefined,
    detachedSendReceipt: detachedSend,
    remainingText: snapshot.remainingText,
    detachedRemainingText: snapshot.detachedRemainingText,
    actions: {
      retryAssessment: !held && assessmentFailure && snapshot.sendReceipt === undefined,
      undo: snapshot.status === "holding" && snapshot.undoUntil !== undefined,
      sendHere:
        (held ? allowSendHere === true : review?.allowSendHere !== false) && canAbandonToHere,
      cancel: canAbandonToHere,
      retrySendHere:
        snapshot.sendReceipt?.status === "retry" &&
        snapshot.owner !== undefined &&
        snapshot.sendReceipt.draftKey === snapshot.owner?.draftKey &&
        snapshot.sendReceipt.environmentId === snapshot.owner.environmentId,
      retryNotSent: preflightRefusal === undefined && (retryableGroups?.length ?? 0) > 0,
      refreshStatus: hasStatusTasks === true,
    },
  };
}

/** Returns only held source text after every selected task is authoritatively accepted. */
export function magicComposerRemainingDraft(
  outcome: MagicComposerDeliveryOutcome,
): string | undefined {
  const { review, receipts } = outcome;
  if (
    review.tasks.length === 0 ||
    review.rawTasks.length === 0 ||
    outcome.unsentText.length > 0 ||
    outcome.unresolvedText.length > 0
  )
    return undefined;

  const rawById = new Map(review.rawTasks.map((task) => [task.id, task]));
  if (rawById.size !== review.rawTasks.length) return undefined;
  const selectedIds = new Set<string>();
  for (const task of review.tasks) {
    const rawTask = rawById.get(task.id);
    if (!rawTask || selectedIds.has(task.id) || !sameRouteIdentity(task, rawTask)) return undefined;
    selectedIds.add(task.id);
  }

  if (receipts.length !== selectedIds.size) return undefined;
  const receiptIds = new Set<string>();
  for (const receipt of receipts) {
    if (
      !selectedIds.has(receipt.taskId) ||
      receiptIds.has(receipt.taskId) ||
      receipt.status !== "accepted"
    )
      return undefined;
    receiptIds.add(receipt.taskId);
  }
  if (receiptIds.size !== selectedIds.size) return undefined;

  const covered: SourceSpan[] = [];
  const held: SourceSpan[] = [];
  for (const task of review.rawTasks) {
    const primary = primarySourceSpans(magicComposerSentText(review), task);
    const shared = sharedSourceSpans(magicComposerSentText(review), task, primary);
    if (!primary || !shared) return undefined;
    covered.push(...primary);
    if (!selectedIds.has(task.id)) held.push(...primary, ...shared);
  }
  if (!spansCoverText(magicComposerSentText(review), covered)) return undefined;
  if (selectedIds.size === review.rawTasks.length) return "";

  const remaining = mergeSourceSpans(held)
    .map(({ start, end }) => magicComposerSentText(review).slice(start, end))
    .join("");
  return remaining.length > 0 ? remaining : undefined;
}

type SourceSpan = { readonly start: number; readonly end: number };
type RouteTask = MagicComposerDeliveryOutcome["review"]["rawTasks"][number];

function sameRouteIdentity(left: RouteTask, right: RouteTask): boolean {
  return (
    left.text === right.text &&
    left.start === right.start &&
    left.end === right.end &&
    JSON.stringify(left.sharedRanges ?? null) === JSON.stringify(right.sharedRanges ?? null) &&
    JSON.stringify(left.sourceRanges ?? null) === JSON.stringify(right.sourceRanges ?? null) &&
    JSON.stringify(left.dependsOn ?? null) === JSON.stringify(right.dependsOn ?? null)
  );
}

function isSourceBoundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return !(
    (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) ||
    (before === 0x0d && after === 0x0a)
  );
}

function spanFits(text: string, span: SourceSpan, maxEnd = text.length): boolean {
  return (
    Number.isInteger(span.start) &&
    Number.isInteger(span.end) &&
    span.start >= 0 &&
    span.end > span.start &&
    span.end <= maxEnd &&
    isSourceBoundary(text, span.start) &&
    isSourceBoundary(text, span.end)
  );
}

function orderedSpans(
  text: string,
  spans: readonly SourceSpan[],
  maxEnd = text.length,
): readonly SourceSpan[] | undefined {
  let previous = 0;
  for (const span of spans) {
    if (!spanFits(text, span, maxEnd) || span.start < previous) return undefined;
    previous = span.end;
  }
  return spans;
}

function primarySourceSpans(text: string, task: RouteTask): readonly SourceSpan[] | undefined {
  if (task.sourceRanges !== undefined && (task.start !== undefined || task.end !== undefined)) {
    return undefined;
  }
  const spans =
    task.sourceRanges !== undefined
      ? task.sourceRanges
      : typeof task.start === "number" && typeof task.end === "number"
        ? [{ start: task.start, end: task.end }]
        : undefined;
  if (!spans || spans.length === 0) return undefined;
  const ordered = orderedSpans(text, spans);
  if (!ordered) return undefined;
  const joined = ordered.map(({ start, end }) => text.slice(start, end)).join("");
  return joined === task.text ? ordered : undefined;
}

function sharedSourceSpans(
  text: string,
  task: RouteTask,
  primary: readonly SourceSpan[] | undefined,
): readonly SourceSpan[] | undefined {
  const first = primary?.[0];
  if (!first) return undefined;
  if (task.sharedRanges === undefined || task.sharedRanges.length === 0) return [];
  let cursor = 0;
  const spans: SourceSpan[] = [];
  for (const range of task.sharedRanges) {
    if (!spanFits(text, range, first.start) || range.start !== cursor) return undefined;
    spans.push({ start: range.start, end: range.end });
    cursor = range.end;
  }
  return spans;
}

function spansCoverText(text: string, spans: readonly SourceSpan[]): boolean {
  const ordered = [...spans].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  let cursor = 0;
  for (const span of ordered) {
    if (span.start !== cursor) return false;
    cursor = span.end;
  }
  return cursor === text.length;
}

function mergeSourceSpans(spans: readonly SourceSpan[]): SourceSpan[] {
  const ordered = [...spans].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: SourceSpan[] = [];
  for (const span of ordered) {
    const previous = merged.at(-1);
    if (!previous || span.start > previous.end) merged.push({ ...span });
    else
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, span.end) };
  }
  return merged;
}

function sameIdentity(left: MagicComposerSessionIdentity, right: MagicComposerSessionIdentity) {
  return (
    left.draftKey === right.draftKey &&
    left.revision === right.revision &&
    left.text === right.text &&
    left.environmentId === right.environmentId
  );
}

function sameSnapshot(left: MagicComposerSessionSnapshot, right: MagicComposerSessionSnapshot) {
  return (
    left.status === right.status &&
    left.detailLevel === right.detailLevel &&
    left.finalState === right.finalState &&
    left.source === right.source &&
    left.preview === right.preview &&
    left.owner?.draftKey === right.owner?.draftKey &&
    left.owner?.environmentId === right.owner?.environmentId &&
    left.outcome === right.outcome &&
    left.delivery === right.delivery &&
    left.detachedDelivery === right.detachedDelivery &&
    left.detachedDeliveryOrder === right.detachedDeliveryOrder &&
    left.detachedSendReceipt === right.detachedSendReceipt &&
    left.remainingText === right.remainingText &&
    left.detachedRemainingText === right.detachedRemainingText &&
    left.sendReceipt === right.sendReceipt &&
    left.undoUntil === right.undoUntil &&
    left.events === right.events
  );
}

function heldTaskText(review: Review): ReadonlyArray<string> {
  const selected = new Set(review.tasks.map(({ id }) => id));
  return review.rawTasks.flatMap((task) => {
    if (selected.has(task.id)) return [];
    const text = heldTaskDeliveryText(magicComposerSentText(review), task);
    return text === undefined ? [] : [text];
  });
}

function heldTaskDeliveryText(text: string, task: RouteTask): string | undefined {
  if (task.sourceRanges === undefined && task.start === undefined && task.end === undefined) {
    return task.text;
  }
  const primary = primarySourceSpans(text, task);
  const shared = sharedSourceSpans(text, task, primary);
  if (!primary || shared === undefined) return undefined;
  let prefix = "";
  for (const span of shared) prefix += text.slice(span.start, span.end);
  return prefix + task.text;
}

function hasPendingDelivery(outcome: MagicComposerDeliveryOutcome): boolean {
  return (
    outcome.unsentText.length > 0 ||
    outcome.unresolvedText.length > 0 ||
    outcome.receipts.some((receipt) => receipt.status !== "accepted") ||
    heldTaskText(outcome.review).length > 0
  );
}
