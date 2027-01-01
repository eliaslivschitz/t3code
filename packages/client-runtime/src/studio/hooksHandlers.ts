import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { command, first, follow, valueOf } from "./coreHandlers.ts";
import type { StudioHookOps, StudioHookTopics } from "./hooksProtocol.ts";
import type { OpHandlers, TopicHandlers } from "./host.ts";

export const hookOps: OpHandlers<StudioHookOps> = {
  "hooks.cancel": {
    input: Schema.Struct({ hookRunId: Schema.String }),
    run: async (call, input) => {
      await command(call, call.host.server.lifecycleHooksCancelRun, input);
      return null;
    },
  },
  "hooks.decision": {
    input: Schema.Struct({ threadId: Schema.String, id: Schema.String }),
    run: async (call, { threadId, id }) => {
      const { environmentId, host } = call,
        { decisionLog } = host.server;
      if (!decisionLog) return null;
      const found = await first(
        call,
        decisionLog({ environmentId, input: { threadId: ThreadId.make(threadId), id } }),
        (result) => valueOf(result)?.entries,
      );
      return found[0] ?? null;
    },
  },
};

export const hookTopics: TopicHandlers<StudioHookTopics> = {
  "hooks.runs": {
    input: Schema.Struct({ limit: Schema.optionalKey(Schema.Int) }),
    watch: ({ host, environmentId }, input, emit) =>
      follow(
        host,
        host.server.lifecycleHookRuns({ environmentId, input }),
        emit,
        (result) => valueOf(result)?.runs,
      ),
  },
  "hooks.decisions": {
    input: Schema.Struct({ threadId: Schema.String }),
    watch: ({ host, environmentId }, input, emit) => {
      const { decisionLog } = host.server;
      if (!decisionLog) {
        emit([]);
        return () => {};
      }
      return follow(
        host,
        decisionLog({ environmentId, input: { threadId: ThreadId.make(input.threadId) } }),
        emit,
        (result) => valueOf(result)?.entries,
      );
    },
  },
  "hooks.watchdog": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(
        host,
        host.server.stallWatchdogStatus({ environmentId, input: {} }),
        emit,
        (result) => {
          const status = valueOf(result);
          return (
            status && {
              health: status.health,
              lastError: status.lastError,
              counts24h: status.counts24h,
            }
          );
        },
      ),
  },
};
