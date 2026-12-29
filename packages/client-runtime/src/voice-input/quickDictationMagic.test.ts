import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  MagicComposerAssessInput,
  MagicComposerAssessResult,
  MagicComposerDeliverInput,
  MagicComposerDeliverResult,
} from "@t3tools/contracts/magicComposer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createQuickDictation } from "./quickDictation.ts";
import { createQuickDictationMagicController } from "./quickDictationMagic.ts";

const envId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("proj-1");
const routedThreadId = ThreadId.make("thread-routed");
const originalThreadId = ThreadId.make("thread-orig");

const flush = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

function autoApplyResult(
  input: MagicComposerAssessInput,
  overrides?: Partial<MagicComposerAssessResult>,
): MagicComposerAssessResult {
  const actionId = input.intent!.actionId;
  const revision = input.intent!.revision;
  return {
    outcome: "propose",
    segments: [],
    latencyMs: 12,
    autoApply: true,
    needsConfirmation: false,
    undoMs: 50,
    actionId,
    revision,
    environmentId: envId,
    prepared: {
      actionId,
      revision,
      environmentId: envId,
      preparedId: "p".repeat(32),
    },
    tasks: [
      {
        id: "t1",
        title: "Ship fix",
        text: input.text,
        destination: { _tag: "new", projectId },
        confidence: 0.95,
      },
    ],
    ...overrides,
  };
}

function deliverResponse(
  deliverInput: MagicComposerDeliverInput,
  commitStatus: "accepted" | "not-sent" = "accepted",
): MagicComposerDeliverResult {
  const ids = deliverInput.taskIds ?? ["t1"];
  if (deliverInput.operation === "validate") {
    return {
      reference: deliverInput.reference,
      operation: "validate",
      status: "valid",
      replayed: false,
      tasks: ids.map((taskId) => ({
        taskId,
        status: "not-sent",
        replayed: false,
      })),
    };
  }
  return {
    reference: deliverInput.reference,
    operation: "commit",
    status: commitStatus === "accepted" ? "committed" : "partial",
    replayed: false,
    tasks: ids.map((taskId) => ({
      taskId,
      status: commitStatus,
      ...(commitStatus === "accepted"
        ? {
            environmentId: envId,
            threadId: routedThreadId,
            commandId: CommandId.make("cmd-routed"),
            messageId: MessageId.make("msg-routed"),
          }
        : { reason: "target_unavailable" as const }),
      replayed: false,
    })),
  };
}

function makeHarness(options: {
  readonly assess: (input: MagicComposerAssessInput) => MagicComposerAssessResult | null;
  readonly commitStatus?: "accepted" | "not-sent";
  readonly deliverPlainImpl?: () => Promise<void>;
}) {
  const drafts = new Map<string, string>();
  const listeners = new Set<() => void>();
  let recorderPhase: "idle" | "recording" = "idle";
  const notifyRecorder = () => {
    for (const listener of listeners) listener();
  };
  const deliverPlain = vi.fn(async () => {
    if (options.deliverPlainImpl) {
      await options.deliverPlainImpl();
      return;
    }
    drafts.delete(ownerKey());
  });
  const onBypassSend = vi.fn(() => {
    quick.send();
  });
  const deliverMagic = vi.fn(
    async (
      _env: EnvironmentId,
      input: MagicComposerDeliverInput,
    ): Promise<MagicComposerDeliverResult> =>
      deliverResponse(input, options.commitStatus ?? "accepted"),
  );
  const controller = createQuickDictationMagicController({
    transport: {
      deliver: deliverMagic,
    },
  });
  const onFinish = vi.fn((override?: { readonly threadId?: ThreadId }) => {
    quick.finishDelivered(ownerKey(), override);
  });
  const quick = createQuickDictation({
    announcesNewThread: true,
    resolve: () => ({
      kind: "new-thread",
      environmentId: envId,
      projectId,
      threadId: originalThreadId,
      projectTitle: "T3 Code",
    }),
    newDelivery: () => ({
      messageId: "msg-1",
      commandId: "cmd-1",
      createdAt: "2026-12-29T14:00:00.000Z",
    }),
    openDraft: () => "draft-1",
    hasContent: ({ ownerKey: key }) => (drafts.get(key) ?? "").trim().length > 0,
    discardDraft: ({ ownerKey: key }) => void drafts.delete(key),
    keepDraft: () => undefined,
    review: () => undefined,
    beforeDeliver: async (delivery) =>
      controller.runSession({
        delivery,
        onFinish,
        onBypassSend,
        sessionInput: {
          draftKey: delivery.ownerKey,
          text: drafts.get(delivery.ownerKey) ?? "",
          environmentId: envId,
          target: { kind: "new", projectId },
          settingsKey: "s1",
          enabled: true,
          canAssess: true,
          hasAttachments: false,
          unsupportedTarget: false,
          projectId,
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-6.3-astra",
          },
          explicitProject: false,
          explicitModel: false,
          explicitEffort: false,
          explicitEnvironment: false,
          explicitWorkspace: false,
          runtimeMode: "full-access",
          interactionMode: "default",
          creationSource: "mobile",
          entryPoint: "quick-new-thread",
          assess: async ({ input }) => {
            const value = options.assess(input);
            return value
              ? AsyncResult.success(value)
              : AsyncResult.failure(Cause.fail("assess failed"));
          },
          detailLevel: "compact",
          previewEnabled: false,
        },
      }),
    onRelease: ({ ownerKey: key }) => controller.clear(key),
    deliver: deliverPlain,
    delivered: () => undefined,
    capture: {
      isBusy: () => false,
      resolveMode: () => "text",
      start: async (delivery) => {
        recorderPhase = "recording";
        notifyRecorder();
        drafts.set(delivery.ownerKey, "Ship the mobile fix");
        recorderPhase = "idle";
        notifyRecorder();
      },
      getState: () => ({ phase: recorderPhase, error: null, errorAction: null }),
      getElapsedSeconds: () => 0,
      isSendQueued: () => false,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      stop: () => undefined,
      cancel: () => undefined,
      queueSend: () => false,
    },
  });
  const ownerKey = () => quick.getSnapshot().delivery?.ownerKey ?? "draft-1";
  return { quick, controller, drafts, onFinish, onBypassSend, deliverPlain, deliverMagic };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("quickDictationMagic autoApply completion", () => {
  it("clears the draft and returns the pill to idle once when the autoApply timer accepts", async () => {
    vi.useFakeTimers();
    const h = makeHarness({
      assess: (input) => autoApplyResult(input),
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();

    expect(h.quick.getSnapshot().phase).toBe("ready");
    expect(h.onFinish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(50);
    await flush();

    expect(h.onFinish).toHaveBeenCalledTimes(1);
    expect(h.onFinish).toHaveBeenCalledWith({
      threadId: routedThreadId,
      environmentId: envId,
    });
    expect(h.quick.getSnapshot().phase).toBe("idle");
    expect(h.quick.getSnapshot().sent?.threadId).toBe(routedThreadId);
    expect(h.drafts.size).toBe(0);
    expect(h.controller.getState()).toBeNull();
    expect(h.deliverPlain).not.toHaveBeenCalled();
  });

  it("finishes once when retryAssessment resolves with autoApply and its timer accepts", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const h = makeHarness({
      assess: (input) => {
        calls += 1;
        return calls === 1 ? null : autoApplyResult(input);
      },
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();
    expect(h.controller.getState()?.snapshot.status).toBe("retry");

    h.controller.retryAssessment();
    await flush();
    expect(h.onFinish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(50);
    await flush();

    expect(h.onFinish).toHaveBeenCalledTimes(1);
    expect(h.quick.getSnapshot().phase).toBe("idle");
    expect(h.drafts.size).toBe(0);
    expect(h.controller.getState()).toBeNull();
  });

  it("does not double-finish when confirm() resolves after the subscriber already accepted", async () => {
    const h = makeHarness({
      assess: (input) =>
        autoApplyResult(input, { autoApply: false, needsConfirmation: true, undoMs: 0 }),
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();

    h.controller.confirm();
    await flush();

    expect(h.onFinish).toHaveBeenCalledTimes(1);
    expect(h.quick.getSnapshot().phase).toBe("idle");
    expect(h.drafts.size).toBe(0);
  });

  it("keeps the draft open when a delivery receipt is not accepted", async () => {
    vi.useFakeTimers();
    const h = makeHarness({
      assess: (input) => autoApplyResult(input),
      commitStatus: "not-sent",
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();

    await vi.advanceTimersByTimeAsync(50);
    await flush();

    expect(h.onFinish).not.toHaveBeenCalled();
    expect(h.quick.getSnapshot().phase).toBe("ready");
    expect(h.drafts.size).toBe(1);
    expect(h.controller.getState()).not.toBeNull();
  });

  it("sends plainly once on sendHere() and clears the bypass mark", async () => {
    let assessCalls = 0;
    const h = makeHarness({
      assess: (input) => {
        assessCalls += 1;
        return autoApplyResult(input, { autoApply: false, needsConfirmation: true, undoMs: 0 });
      },
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();

    expect(h.controller.getState()?.snapshot.status).toBe("review");
    h.controller.sendHere();
    await flush();

    expect(assessCalls).toBe(1);
    expect(h.deliverPlain).toHaveBeenCalledTimes(1);
    expect(h.quick.getSnapshot().phase).toBe("idle");
    expect(h.drafts.size).toBe(0);
    expect(h.controller.getState()).toBeNull();
    expect(h.controller.hasBypass("draft-1")).toBe(false);
  });

  it("sends plainly once when retryAssessment resolves to send-here and clears the bypass mark", async () => {
    let calls = 0;
    const h = makeHarness({
      assess: (input) => {
        calls += 1;
        if (calls === 1) return null;
        return {
          outcome: "send",
          segments: [],
          latencyMs: 5,
          actionId: input.intent!.actionId,
          revision: input.intent!.revision,
          environmentId: envId,
        };
      },
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();
    expect(h.controller.getState()?.snapshot.status).toBe("retry");

    h.controller.retryAssessment();
    await flush();

    expect(calls).toBe(2);
    expect(h.deliverPlain).toHaveBeenCalledTimes(1);
    expect(h.quick.getSnapshot().phase).toBe("idle");
    expect(h.drafts.size).toBe(0);
    expect(h.controller.getState()).toBeNull();
    expect(h.controller.hasBypass("draft-1")).toBe(false);
  });

  it("clears the bypass mark even if plain send fails or the draft is cancelled", async () => {
    const h = makeHarness({
      assess: (input) =>
        autoApplyResult(input, { autoApply: false, needsConfirmation: true, undoMs: 0 }),
      deliverPlainImpl: async () => {
        throw new Error("offline");
      },
    });
    h.quick.start({ kind: "new-thread" });
    await flush();
    h.quick.send();
    await flush();

    h.controller.sendHere();
    await flush();

    expect(h.deliverPlain).toHaveBeenCalledTimes(1);
    expect(h.quick.getSnapshot().phase).toBe("error");
    expect(h.controller.hasBypass("draft-1")).toBe(false);

    h.quick.cancel();
    expect(h.controller.hasBypass("draft-1")).toBe(false);
  });
});
