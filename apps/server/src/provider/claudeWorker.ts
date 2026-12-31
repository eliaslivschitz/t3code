import type {
  ForkSessionOptions,
  GetSubagentMessagesOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";

import { ClaudeAgentSdkQueryRunnerError } from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";

const encodeOptions = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Runs one Claude Agent SDK history call under another Claude home than this server's. */
export const runClaudeWorker = Effect.fn("runClaudeWorker")(function* (input: {
  readonly method: "deleteSession" | "forkSession" | "getSessionMessages" | "getSubagentMessages";
  readonly sessionId: string;
  readonly options?:
    | ForkSessionOptions
    | (GetSubagentMessagesOptions & { readonly agentId: string });
  readonly environment: NodeJS.ProcessEnv;
  readonly timeout?: Duration.Input;
}) {
  const path = yield* Path.Path;
  const fromSource = import.meta.url.endsWith(".ts");
  // A single executable hosts the worker itself; it has no sibling script.
  const workerArguments = (yield* HostProcess.IsExecutable)
    ? ["__claude-history"]
    : [
        ...(fromSource ? ["--experimental-strip-types"] : []),
        yield* path.fromFileUrl(
          new URL(
            fromSource ? "../claude-history-worker.ts" : "./claude-history-worker.mjs",
            import.meta.url,
          ),
        ),
      ];
  const executablePath = yield* HostProcess.ExecutablePath;
  const result = yield* spawnAndCollect(
    executablePath,
    ChildProcess.make(
      executablePath,
      [...workerArguments, input.method, input.sessionId, encodeOptions(input.options ?? {})],
      {
        env: {
          ...input.environment,
          ELECTRON_RUN_AS_NODE: "1",
        },
      },
    ),
    // Complete session histories have no status-probe size limit; stderr stays bounded.
    input.method === "forkSession" ? undefined : { maxStdoutBytes: Number.POSITIVE_INFINITY },
  ).pipe(Effect.timeout(input.timeout ?? "30 seconds"));
  if (result.code !== 0) {
    return yield* new ClaudeAgentSdkQueryRunnerError({
      method: input.method,
      cause: result.stderr.trim() || `Claude history worker exited with code ${result.code}.`,
    });
  }
  return result.stdout;
});
