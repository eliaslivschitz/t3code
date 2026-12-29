import type { MessageId, NodeId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { visibleLiveMessage } from "./geminiLiveVisibleThread.ts";
import { terminalRunStatus } from "../state/models.ts";

export type LiveRunResult = { status: OrchestrationV2Run["status"]; text: string };
export type LiveRunReceipt = ((
  publish: (result: LiveRunResult) => void,
  signal: AbortSignal,
) => void) & {
  /** Lets a call tell its own runs from runs started elsewhere. */
  readonly messageId?: string;
};

export function liveRunReceipt<
  T extends {
    projection: {
      nodes: readonly { id: NodeId; parentNodeId: NodeId | null }[];
      runs: readonly OrchestrationV2Run[];
      messages: readonly OrchestrationV2ConversationMessage[];
    };
  } | null,
>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<T>, messageId: MessageId): LiveRunReceipt {
  const receipt: LiveRunReceipt = (publish, signal) => {
    if (signal.aborted) return;
    const observe = (thread: T) => {
      const projection = thread?.projection;
      const run = projection?.runs.find((r) => r.userMessageId === messageId);
      if (!projection || !run || !terminalRunStatus(run.status)) return;
      const final = projection.messages.findLast(
        (m) =>
          m.runId === run.id &&
          m.role === "assistant" &&
          !m.streaming &&
          (!m.nodeId ||
            m.nodeId === run.rootNodeId ||
            projection.nodes.some((n) => n.id === m.nodeId && n.parentNodeId === run.rootNodeId)),
      );
      stop();
      signal.removeEventListener("abort", stop);
      publish({
        status: run.status,
        text: final ? visibleLiveMessage(final, "unmeasured").slice(0, 4000) : "",
      });
    };
    const stop = registry.subscribe(atom, observe);
    signal.addEventListener("abort", stop, { once: true });
    observe(registry.get(atom));
  };
  return Object.assign(receipt, { messageId });
}
