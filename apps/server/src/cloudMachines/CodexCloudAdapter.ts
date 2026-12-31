import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { type CloudMessage, makeCloudMachineAdapter } from "./CloudMachineAdapter.ts";
import { CODEX_CLOUD_DRIVER } from "./cloudMachineCapabilities.ts";

const MACHINE = "Codex Cloud";
const BUSY_RETRY_DELAY = "15 seconds";
/** A task that runs longer than this is reported instead of waited for. */
const BUSY_RETRY_LIMIT = 480;
const MACHINE_BUSY = /already has an active turn/iu;
/** Codex asks not to send such a message again by itself, because it may have arrived. */
const UNCONFIRMED = /outcome (?:may be )?unknown/iu;

const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      thread_id: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      error: Schema.optional(Schema.Struct({ message: Schema.String })),
      item: Schema.optional(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optional(Schema.String),
          phase: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
);

export interface CodexCloudAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
}

/** One `codex exec` run. Its end does not end the cloud's work, only its own reporting. */
const runOnce = Effect.fn("CodexCloud.runOnce")(function* (
  options: CodexCloudAdapterOptions,
  message: CloudMessage,
) {
  const { modelSelection, nativeThreadId } = message;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const effort = getModelSelectionStringOptionValue(modelSelection, "reasoningEffort");
  const command = yield* resolveSpawnCommand(
    options.binaryPath,
    [
      "exec",
      ...(nativeThreadId === undefined ? [] : ["resume"]),
      "--cloud",
      "--skip-git-repo-check",
      "--json",
      // Codex refuses a model when it resumes: the conversation keeps its own.
      ...(nativeThreadId === undefined
        ? ["--model", modelSelection.model, ...(effort ? ["--effort", effort] : [])]
        : [nativeThreadId]),
      // From stdin, so no shell reads the user's words.
      "-",
    ],
    { env: options.environment },
  );
  const child = yield* spawner.spawn(
    ChildProcess.make(command.command, command.args, {
      cwd: message.folder,
      env: options.environment,
      shell: command.shell,
      stdin: { stream: Stream.encodeText(Stream.make(message.prompt)) },
      forceKillAfter: "2 seconds",
    }),
  );
  let ended: { readonly failure: string | undefined } | undefined;
  let lastError: string | undefined;
  let started = nativeThreadId;
  const readEvents = child.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach(
      Effect.fnUntraced(function* (line) {
        const event = Option.getOrUndefined(decodeLine(line));
        if (event === undefined) return;
        if (event.type === "thread.started" && event.thread_id !== undefined) {
          started = event.thread_id;
          yield* message.onNativeThread(event.thread_id);
        } else if (
          event.type === "item.completed" &&
          event.item?.type === "agent_message" &&
          event.item.text?.trim()
        ) {
          yield* message.onAnswer(event.item.text, event.item.phase);
        } else if (event.type === "turn.completed") {
          ended = { failure: undefined };
        } else if (event.type === "turn.failed") {
          ended = { failure: event.error?.message ?? `${MACHINE} could not finish.` };
        } else if (event.type === "error") {
          lastError = event.message;
        }
      }),
    ),
  );
  const [, stderr] = yield* Effect.all(
    [readEvents, collectUint8StreamText({ stream: child.stderr, maxBytes: 64_000 })],
    { concurrency: "unbounded" },
  );
  yield* child.exitCode;
  if (ended !== undefined) return { ...ended, started };
  const reported = stderr.text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .findLast((line) => line !== "" && !line.startsWith("Reading "));
  return {
    started,
    failure: lastError ?? reported ?? `${MACHINE} stopped answering before the task was finished.`,
  };
}, Effect.scoped);

const sendToCodexCloud = Effect.fn("CodexCloud.send")(function* (
  options: CodexCloudAdapterOptions,
  message: CloudMessage,
) {
  let nativeThreadId = message.nativeThreadId;
  for (let attempt = 0; attempt <= BUSY_RETRY_LIMIT; attempt += 1) {
    const { failure, started } = yield* runOnce(options, { ...message, nativeThreadId });
    if (failure !== undefined && UNCONFIRMED.test(failure)) {
      return {
        failure: `${MACHINE} did not confirm that it received this message. Send it again to get an answer.`,
      };
    }
    if (failure === undefined || !MACHINE_BUSY.test(failure)) return { failure };
    nativeThreadId = started;
    if (attempt === 0) {
      yield* message.onNotice(
        `${MACHINE} is still working on the previous message. This one starts when it is done.`,
      );
    }
    yield* Effect.sleep(BUSY_RETRY_DELAY);
  }
  return {
    failure: `${MACHINE} is still working on the previous message. Send this one again later.`,
  };
});

export const makeCodexCloudAdapter = (options: CodexCloudAdapterOptions) =>
  makeCloudMachineAdapter({
    instanceId: options.instanceId,
    environment: options.environment,
    machine: {
      driver: CODEX_CLOUD_DRIVER,
      name: MACHINE,
      branchPrefix: "codex-cloud",
      send: (message) => sendToCodexCloud(options, message),
    },
  });
