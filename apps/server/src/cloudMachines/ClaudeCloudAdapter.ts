import * as NodeUtil from "node:util";

import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";

import { runClaudeWorker } from "../provider/claudeWorker.ts";
import { resolveClaudeSdkExecutablePath } from "../provider/Drivers/ClaudeExecutable.ts";
import * as NodePtyAdapter from "../terminal/NodePtyAdapter.ts";
import { type CloudMessage, makeCloudMachineAdapter } from "./CloudMachineAdapter.ts";
import { CLAUDE_CLOUD_DRIVER } from "./cloudMachineCapabilities.ts";

const MACHINE = "Claude Cloud";
/** Windows starts no program with more than 32,767 characters of arguments. */
const FIRST_MESSAGE_LIMIT = 24_000;
const TITLE_LIMIT = 100;
const START_TIMEOUT = "90 seconds";
const START_LOOK_MILLIS = 400;
const FIRST_LOOK = "5 seconds";
/** Every look copies the whole conversation, so a long task is looked at less often. */
const nextLookSeconds = (look: number) => Math.min(60, 10 + look * 2);
/** A task that runs longer than about six hours is reported instead of waited for. */
const LOOK_LIMIT = 360;
/** Looks that may fail in a row, as a network loss of a few minutes makes them. */
const FAILED_LOOK_LIMIT = 10;
/** Keeps the user's hooks, plugins and MCP servers on this computer out of these short runs. */
const BARE = ["--setting-sources", "", "--strict-mcp-config"];
/** The machine reminds itself to commit after its answer, and then answers that reminder too. */
const OWN_REMINDER = "Stop hook feedback:";
/** Claude writes this itself when a copied conversation ends in the middle of a turn. */
const COPY_NOTE = "No response requested.";

export class ClaudeCloudError extends Schema.TaggedError<ClaudeCloudError>()("ClaudeCloudError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

const decodeSent = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ ok: Schema.Boolean })),
);
const decodeHistory = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        uuid: Schema.String,
        message: Schema.Struct({
          content: Schema.Unknown,
          model: Schema.optional(Schema.Unknown),
          stop_reason: Schema.optional(Schema.Unknown),
        }),
      }),
    ),
  ),
);
type History = Effect.Success<ReturnType<typeof decodeHistory>>;
const isTextBlock = Schema.is(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }));

const textsOf = (content: unknown): ReadonlyArray<string> =>
  typeof content === "string"
    ? [content]
    : Array.isArray(content)
      ? content.filter(isTextBlock).map((block) => block.text)
      : [];

/**
 * What the machine said after the message carrying `marker`, and whether it is done with it. A
 * machine that shortens a long conversation drops the message too, and all before it: once `found`,
 * a history without the message is all answer.
 */
export function readClaudeCloudAnswer(history: History, marker: string, found = false) {
  const asked = history.findLastIndex(
    (entry) =>
      entry.type === "user" && textsOf(entry.message.content).some((text) => text.includes(marker)),
  );
  const answers: Array<{ readonly id: string; readonly text: string; readonly phase: string }> = [];
  let done: boolean | "without words" = false;
  let failure: string | undefined;
  if (asked === -1 && !found) return { found, answers, done, failure };
  for (const { type, uuid, message } of history.slice(asked + 1)) {
    if (type !== "assistant") {
      if (done === true && textsOf(message.content).some((text) => text.startsWith(OWN_REMINDER))) {
        break;
      }
      continue;
    }
    const texts = textsOf(message.content).filter((text) => text.trim() !== "");
    // Claude Code's own words, such as a reached limit, not the model's.
    if (message.model === "<synthetic>") {
      const problem = texts.find((text) => text.trim() !== COPY_NOTE);
      if (problem !== undefined) failure = problem.trim();
      continue;
    }
    failure = undefined;
    const isFinal = typeof message.stop_reason === "string" && message.stop_reason !== "tool_use";
    for (const [index, text] of texts.entries()) {
      answers.push({
        id: `${uuid}:${index}`,
        text,
        phase: isFinal ? "final_answer" : "commentary",
      });
    }
    // The model's thinking arrives as an entry of its own, with the same stop reason, before the words.
    if (!isFinal) done = false;
    else if (texts.length > 0) done = true;
    else if (done === false) done = "without words";
  }
  return { found: true, answers, done, failure };
}

export interface ClaudeCloudAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Always the same one, because Claude asks about and remembers every folder it starts in. */
  readonly folder: string;
}

/** Claude would hand the machine the whole repository around the folder it starts in. */
const refuseOuterRepository = Effect.fn("ClaudeCloud.refuseOuterRepository")(function* (
  folder: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (let at = folder; ; at = path.dirname(at)) {
    if (yield* fileSystem.exists(path.join(at, ".git"))) {
      return yield* new ClaudeCloudError({
        detail: `T3 Code keeps its data inside the Git repository ${at}, and Claude would send that repository to the cloud. Nothing was sent.`,
      });
    }
    if (path.dirname(at) === at) return;
  }
});

/** Runs Claude in a terminal: it starts cloud sessions nowhere else, prints the ID and exits. */
const startSession = Effect.fn("ClaudeCloud.startSession")(function* (
  options: ClaudeCloudAdapterOptions,
  message: CloudMessage,
  prompt: string,
) {
  yield* refuseOuterRepository(message.folder);
  const terminal = yield* PtyAdapter.PtyAdapter;
  const effort = getModelSelectionStringOptionValue(message.modelSelection, "effort");
  const title = message.title.slice(0, TITLE_LIMIT);
  const program = yield* resolveSpawnCommand(
    yield* resolveClaudeSdkExecutablePath(options.binaryPath, options.environment),
    [
      ...BARE,
      "--model",
      message.modelSelection.model,
      ...(effort ? ["--effort", effort] : []),
      ...(title ? ["--name", title] : []),
      "--cloud",
      prompt,
    ],
    { env: options.environment },
  );
  if (program.shell) {
    return yield* new ClaudeCloudError({
      detail: `${options.binaryPath} is a launcher script, and Claude Cloud needs the Claude program itself. Set its path in the Claude Cloud settings.`,
    });
  }
  const output = yield* Effect.acquireUseRelease(
    terminal.spawn({
      shell: program.command,
      args: [...program.args],
      cwd: message.folder,
      cols: 500,
      rows: 50,
      env: options.environment,
    }),
    Effect.fnUntraced(function* (process) {
      let raw = "";
      // Claude asks once per folder, and this empty one is T3 Code's own. Keys sent while the
      // question is still being drawn count twice or not at all, so each step reads the screen.
      yield* Effect.gen(function* () {
        for (;;) {
          yield* Effect.sleep(START_LOOK_MILLIS);
          const screen = NodeUtil.stripVTControlCharacters(raw);
          if (!/trust\s*this\s*folder/iu.test(screen)) continue;
          const isYes = /^❯\s*Yes/u.test(screen.slice(screen.lastIndexOf("❯")));
          process.write(isYes ? "\r" : "\u001b[B");
          if (isYes) return;
        }
      }).pipe(Effect.forkScoped);
      return yield* Effect.callback<string>((resume) => {
        const stopData = process.onData((data) => {
          raw += data;
        });
        const stopExit = process.onExit(() => resume(Effect.succeed(raw)));
        return Effect.sync(() => {
          stopData();
          stopExit();
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: START_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new ClaudeCloudError({
                detail:
                  "Claude did not confirm a cloud session in time. Before you send this again, look at https://claude.ai/code: it may have started there.",
              }),
            ),
        }),
      );
    }, Effect.scoped),
    (process) =>
      Effect.try({
        try: () => process.kill(),
        catch: (cause) => new ClaudeCloudError({ detail: "Claude did not close.", cause }),
      }).pipe(Effect.ignore),
  );
  const text = NodeUtil.stripVTControlCharacters(output);
  const sessionId = /--teleport (session_\w+)/u.exec(text)?.[1];
  if (sessionId !== undefined) return sessionId;
  const reported = text
    .split(/[\r\n]+/u)
    .map((line) => line.trim())
    .findLast((line) => line !== "");
  return yield* new ClaudeCloudError({
    detail: reported ?? "Claude did not start a cloud session.",
  });
}, Effect.provide(NodePtyAdapter.layer));

const runClaude = Effect.fn("ClaudeCloud.runClaude")(function* (
  options: ClaudeCloudAdapterOptions,
  message: CloudMessage,
  args: ReadonlyArray<string>,
  stdin: string,
  timeout: Duration.Input,
) {
  const command = yield* resolveSpawnCommand(
    options.binaryPath,
    ["-p", ...BARE, "--output-format", "json", ...args],
    { env: options.environment },
  );
  return yield* spawnAndCollect(
    options.binaryPath,
    ChildProcess.make(command.command, command.args, {
      cwd: message.folder,
      env: options.environment,
      shell: command.shell,
      stdin: { stream: Stream.encodeText(Stream.make(stdin)) },
      forceKillAfter: "2 seconds",
    }),
  ).pipe(Effect.timeout(timeout));
});

/** Copies the conversation here, reads the copy and deletes it. `/context` answers without a model. */
const readHistory = Effect.fn("ClaudeCloud.readHistory")(function* (
  options: ClaudeCloudAdapterOptions,
  message: CloudMessage,
  sessionId: string,
) {
  const copyId = SecureRandom.uuidV4Unsafe();
  const worker = {
    sessionId: copyId,
    environment: options.environment,
    options: { dir: message.folder },
    timeout: "60 seconds",
  } as const;
  return yield* Effect.gen(function* () {
    const result = yield* runClaude(
      options,
      message,
      ["--tools", "", "--session-id", copyId, "--teleport", sessionId],
      "/context",
      "2 minutes",
    );
    if (result.code !== 0) {
      return yield* new ClaudeCloudError({
        detail: result.stderr.trim() || result.stdout.trim() || "Claude gave no reason.",
      });
    }
    return yield* runClaudeWorker({ ...worker, method: "getSessionMessages" }).pipe(
      Effect.flatMap(decodeHistory),
    );
  }).pipe(
    Effect.ensuring(runClaudeWorker({ ...worker, method: "deleteSession" }).pipe(Effect.ignore)),
  );
});

const sendToClaudeCloud = Effect.fn("ClaudeCloud.send")(function* (
  options: ClaudeCloudAdapterOptions,
  looks: Semaphore.Semaphore,
  message: CloudMessage,
) {
  const marker = `<t3_code_message id="${message.attemptId}"/>`;
  const prompt = `${message.prompt}\n\n${marker}`;
  let sessionId = message.nativeThreadId;
  if (sessionId === undefined) {
    // Windows arguments spend a second character on each of these.
    if (prompt.length + (prompt.match(/["\\]/gu)?.length ?? 0) > FIRST_MESSAGE_LIMIT) {
      return {
        failure: `The first message to ${MACHINE} can have about ${FIRST_MESSAGE_LIMIT.toLocaleString("en-US")} characters. Start with a shorter one and send the rest after it.`,
      };
    }
    sessionId = yield* startSession(options, message, prompt);
    yield* message.onNativeThread(sessionId);
  } else {
    const sent = yield* (
      runClaude(options, message, ["--cloud", sessionId], prompt, "60 seconds")
        // It may have arrived all the same, and the looks below find out.
        .pipe(Effect.catchTags({ TimeoutError: () => Effect.undefined }))
    );
    if (sent !== undefined && !Option.getOrUndefined(decodeSent(sent.stdout))?.ok) {
      return {
        failure: sent.stderr.trim() || sent.stdout.trim() || `${MACHINE} did not take the message.`,
      };
    }
  }
  const page = `https://claude.ai/code/${sessionId}`;
  const reported = new Set<string>();
  let found = false;
  let failedLooks = 0;
  let endedWithoutWords = false;
  yield* Effect.sleep(FIRST_LOOK);
  for (let look = 0; look < LOOK_LIMIT; look += 1) {
    const history = yield* readHistory(options, message, sessionId).pipe(
      // One Claude process at a time, however many threads wait.
      looks.withPermit,
      Effect.tapError((error) => Effect.logDebug("Claude Cloud could not be read", error)),
      Effect.option,
    );
    if (Option.isNone(history)) {
      failedLooks += 1;
      if (failedLooks >= FAILED_LOOK_LIMIT) {
        return {
          failure: `T3 Code could not read the answer from ${MACHINE}. Open ${page} to see it.`,
        };
      }
    } else {
      failedLooks = 0;
      const seen = readClaudeCloudAnswer(history.value, marker, found);
      found = seen.found;
      for (const { id, text, phase } of seen.answers) {
        if (reported.has(id)) continue;
        reported.add(id);
        yield* message.onAnswer(text, phase);
      }
      if (seen.failure !== undefined) return { failure: seen.failure };
      if (seen.done === true || (seen.done === "without words" && endedWithoutWords)) {
        return { failure: undefined };
      }
      endedWithoutWords = seen.done === "without words";
    }
    yield* Effect.sleep(`${nextLookSeconds(look)} seconds`);
  }
  return { failure: `${MACHINE} is still working. Open ${page} to follow it.` };
});

export const makeClaudeCloudAdapter = Effect.fn("makeClaudeCloudAdapter")(function* (
  options: ClaudeCloudAdapterOptions,
) {
  const looks = yield* Semaphore.make(1);
  return yield* makeCloudMachineAdapter({
    instanceId: options.instanceId,
    environment: options.environment,
    machine: {
      driver: CLAUDE_CLOUD_DRIVER,
      name: MACHINE,
      branchPrefix: "claude-cloud",
      folder: options.folder,
      startsForPeopleOnly: true,
      send: (message) => sendToClaudeCloud(options, looks, message),
    },
  });
});
