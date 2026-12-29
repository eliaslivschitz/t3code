import { expect, it, vi } from "vite-plus/test";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as DateTime from "effect/DateTime";
import { NodeId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { liveRunReceipt } from "./liveRunResult.ts";

const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const threadId = ThreadId.make("thread-reducer");
const runId = RunId.make("run-reducer");
const run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-reducer"),
  rootNodeId: NodeId.make("root"),
  activeAttemptId: null,
  status: "completed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
} satisfies OrchestrationV2Run;

const answer: OrchestrationV2ConversationMessage = {
  createdBy: "agent",
  creationSource: "provider",
  id: MessageId.make("answer"),
  threadId,
  runId,
  nodeId: NodeId.make("provider-native-message"),
  role: "assistant",
  text: "Plus activated",
  attachments: [],
  streaming: false,
  createdAt: now,
  updatedAt: now,
};
it("announces only the submitted run's visible final reply and unsubscribes on hangup", () => {
  const registry = AtomRegistry.make();
  const other = { ...run, id: RunId.make("other"), userMessageId: MessageId.make("other") };
  const state = Atom.make({
    projection: {
      nodes: [{ id: NodeId.make("provider-native-message"), parentNodeId: run.rootNodeId }],
      runs: [other] as OrchestrationV2Run[],
      messages: [
        { ...answer, runId: other.id, text: "Lite activated" },
      ] as OrchestrationV2ConversationMessage[],
    },
  });
  const listen = liveRunReceipt(registry, state, run.userMessageId);
  const report = vi.fn(),
    cancelled = vi.fn();
  const call = new AbortController();
  listen(cancelled, call.signal);
  call.abort();
  listen(report, new AbortController().signal);
  expect(report).not.toHaveBeenCalled();
  registry.set(state, {
    projection: {
      nodes: [{ id: NodeId.make("provider-native-message"), parentNodeId: run.rootNodeId }],
      runs: [run, other],
      messages: [answer, { ...answer, runId: other.id, text: "wrong thread task" }],
    },
  });
  expect(report).toHaveBeenCalledExactlyOnceWith({ status: "completed", text: "Plus activated" });
  expect(cancelled).not.toHaveBeenCalled();
});
