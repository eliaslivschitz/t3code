import * as Schema from "effect/Schema";

import { command, follow, valueOf } from "./coreHandlers.ts";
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
