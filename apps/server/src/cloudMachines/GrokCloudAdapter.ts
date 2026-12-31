import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";

import { type CloudMessage, makeCloudMachineAdapter } from "./CloudMachineAdapter.ts";
import { GROK_CLOUD_DRIVER } from "./cloudMachineCapabilities.ts";

const MACHINE = "Grok Cloud";
const API = "https://api.cursor.com/v1/agents";
/** Windows starts no program with more than 32,767 characters of arguments. */
const FIRST_MESSAGE_LIMIT = 24_000;
/** A stream this quiet is opened again; it repeats the whole answer from its start. */
const SILENCE_LIMIT = "5 minutes";
const LOOK_AGAIN = "5 seconds";
/** Looks that may fail in a row, as a network loss of a few minutes makes them. */
const FAILED_LOOK_LIMIT = 40;
/** About an hour of waiting for earlier work. */
const BUSY_LOOK_LIMIT = 720;
/** A task that runs longer than this is reported instead of waited for. */
const LONGEST_TASK = "6 hours";
/** A message within about a second of a cancel is accepted and then never worked on. */
const REST_AFTER_CANCEL_MS = 10_000;
const ENDED = new Set(["FINISHED", "ERROR", "CANCELLED", "EXPIRED"]);

export class GrokCloudError extends Schema.TaggedError<GrokCloudError>()("GrokCloudError", {
  detail: Schema.String,
  code: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

const decodeStarted = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ bcId: Schema.String })),
);
const Problem = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
});
const decodeProblem = Schema.decodeUnknownOption(Schema.Struct({ error: Problem }));
const Run = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  result: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Problem),
});
const decodeRun = Schema.decodeUnknownEffect(Run);
const decodeRuns = Schema.decodeUnknownEffect(Schema.Struct({ items: Schema.Array(Run) }));
const decodeSent = Schema.decodeUnknownEffect(Schema.Struct({ run: Run }));
const decodeWords = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ text: Schema.String })),
);

export interface GrokCloudAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  /** Absent when this computer has no Grok program that takes a message whole. */
  readonly binaryPath: Effect.Effect<string | undefined>;
  readonly environment: NodeJS.ProcessEnv;
  /** The key of the Grok Build sign-in, read again for every message. */
  readonly apiKey: Effect.Effect<string | undefined>;
}

const request = Effect.fn("GrokCloud.request")(function* (
  apiKey: string,
  message: HttpClientRequest.HttpClientRequest,
) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http.execute(HttpClientRequest.bearerToken(message, apiKey)).pipe(
    Effect.timeout("60 seconds"),
    Effect.mapError(
      (cause) => new GrokCloudError({ detail: "The connection to Grok Cloud failed.", cause }),
    ),
  );
  if (response.status >= 200 && response.status < 300) return response;
  const problem = Option.getOrUndefined(
    decodeProblem(yield* response.json.pipe(Effect.orElseSucceed(() => undefined))),
  )?.error;
  return yield* new GrokCloudError({
    detail:
      response.status === 401
        ? "The Grok Build sign-in was refused. Sign in again in Settings, under Grok Build."
        : (problem?.message ?? `Grok Cloud answered with HTTP ${response.status}.`),
    ...(problem?.code === undefined ? {} : { code: problem.code }),
  });
});

const requestJson = (apiKey: string, message: HttpClientRequest.HttpClientRequest) =>
  request(apiKey, message).pipe(
    Effect.flatMap((response) => response.json),
    Effect.mapError((cause) =>
      cause._tag === "GrokCloudError"
        ? cause
        : new GrokCloudError({ detail: "Grok Cloud sent an unreadable answer.", cause }),
    ),
    Effect.scoped,
  );

const latestRun = Effect.fn("GrokCloud.latestRun")(function* (apiKey: string, agentId: string) {
  const runs = yield* requestJson(
    apiKey,
    HttpClientRequest.get(`${API}/${agentId}/runs?limit=1`),
  ).pipe(Effect.flatMap(decodeRuns));
  return runs.items[0];
});

/**
 * Grok's program starts the first message: the API asks for prepaid credit, and the program uses
 * the plan. It works inside a repository, so it gets a public copy without files or logins.
 */
const startAgent = Effect.fn("GrokCloud.startAgent")(function* (
  options: GrokCloudAdapterOptions,
  message: CloudMessage,
  repositoryUrl: string,
  binaryPath: string,
  apiKey: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const place = yield* fileSystem.makeTempDirectoryScoped({
    directory: message.folder,
    prefix: "start-",
  });
  const copy = path.join(place, "copy");
  const run = Effect.fnUntraced(function* (
    program: string,
    args: ReadonlyArray<string>,
    cwd: string,
    environment: NodeJS.ProcessEnv,
  ) {
    const command = yield* resolveSpawnCommand(program, args, { env: environment });
    return yield* spawnAndCollect(
      program,
      ChildProcess.make(command.command, command.args, {
        cwd,
        env: environment,
        shell: command.shell,
        stdin: "ignore",
        forceKillAfter: "2 seconds",
      }),
    );
  });
  const cloned = yield* run(
    "git",
    [
      "-c",
      "credential.helper=",
      "clone",
      "--quiet",
      "--depth=1",
      "--filter=blob:none",
      "--sparse",
      // Grok pushes a branch when the project moved on since this copy; nothing may be published.
      "--config",
      "remote.origin.pushurl=t3-code-does-not-push",
      repositoryUrl,
      copy,
    ],
    place,
    { ...options.environment, GIT_TERMINAL_PROMPT: "0" },
  ).pipe(Effect.timeout("2 minutes"));
  if (cloned.code !== 0) {
    return yield* new GrokCloudError({
      detail: `Git could not read ${repositoryUrl}.`,
      cause: cloned.stderr.trim(),
    });
  }
  const { model } = message.modelSelection;
  const started = yield* run(
    binaryPath,
    ["cloud", "send", "--format", "json", "--model", model, "--message", message.prompt],
    copy,
    { ...options.environment, CURSOR_API_KEY: apiKey, GROK_HOME: path.join(place, "home") },
  ).pipe(
    Effect.timeoutOrElse({
      duration: "2 minutes",
      orElse: () =>
        Effect.fail(
          new GrokCloudError({
            detail:
              "Grok did not confirm a cloud agent in time. Before you send this again, look at https://cursor.com/agents: it may have started there.",
          }),
        ),
    }),
  );
  const agentId = Option.getOrUndefined(decodeStarted(started.stdout))?.bcId;
  if (started.code === 0 && agentId !== undefined) return agentId;
  const lines = started.stderr
    .split(/[\r\n]+/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const reported = lines.find((line) => line.startsWith("Error: ")) ?? lines.at(-1);
  return yield* new GrokCloudError({
    detail: reported?.replace(/^Error: /u, "") ?? "Grok did not start a cloud agent.",
  });
}, Effect.scoped);

/** Work that Stop could not end, or that was sent from the website, comes first. */
const followUp = Effect.fn("GrokCloud.followUp")(function* (
  apiKey: string,
  agentId: string,
  { prompt: text, onNotice }: CloudMessage,
  cancelledAt: Map<string, number>,
) {
  let waits = false;
  const cancelled = cancelledAt.get(agentId);
  if (cancelled !== undefined) {
    const rested = (yield* Clock.currentTimeMillis) - cancelled;
    yield* Effect.sleep(Math.max(0, REST_AFTER_CANCEL_MS - rested));
    cancelledAt.delete(agentId);
  }
  const sent = yield* requestJson(
    apiKey,
    HttpClientRequest.post(`${API}/${agentId}/runs`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ prompt: { text } }),
    ),
  ).pipe(
    // Stop looks for the newest work, so a message on its way must arrive first.
    Effect.uninterruptible,
    Effect.tapError((error) => {
      if (waits || error.code !== "agent_busy") return Effect.void;
      waits = true;
      return onNotice(`${MACHINE} is still doing earlier work. Your message waits for it.`);
    }),
    Effect.retry({
      schedule: Schedule.spaced(LOOK_AGAIN),
      while: (error) => error.code === "agent_busy",
      times: BUSY_LOOK_LIMIT,
    }),
    Effect.flatMap(decodeSent),
  );
  return sent.run;
});

/** Reports what the agent says between its steps, until the stream of this run ends. */
const readSteps = Effect.fn("GrokCloud.readSteps")(function* (
  apiKey: string,
  url: string,
  onWords: (index: number, text: string) => Effect.Effect<void, never, never>,
) {
  const response = yield* request(
    apiKey,
    HttpClientRequest.get(`${url}/stream`).pipe(HttpClientRequest.accept("text/event-stream")),
  );
  let words = "";
  let index = 0;
  yield* response.stream.pipe(
    Stream.timeout(SILENCE_LIMIT),
    Stream.decodeText,
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.runForEach((event) => {
      if (event.event === "assistant") {
        words += Option.getOrUndefined(decodeWords(event.data))?.text ?? "";
      }
      // The words after the last tool are the answer, and the finished run holds that.
      if (event.event !== "tool_call" || words.trim() === "") return Effect.void;
      const step = onWords(index, words.trim());
      index += 1;
      words = "";
      return step;
    }),
  );
}, Effect.scoped);

const sendToGrokCloud = Effect.fn("GrokCloud.send")(function* (
  options: GrokCloudAdapterOptions,
  message: CloudMessage,
  cancelledAt: Map<string, number>,
) {
  const apiKey = yield* options.apiKey;
  if (apiKey === undefined) {
    return { failure: `${MACHINE} uses the Grok Build sign-in. Sign in there first.` };
  }
  let agentId = message.nativeThreadId;
  let run: typeof Run.Type | undefined;
  if (agentId === undefined) {
    if (message.repositoryUrl === undefined) {
      return {
        failure: `${MACHINE} works only on projects from GitHub, and this folder is not one.`,
      };
    }
    // Windows arguments spend a second character on each of these.
    if (
      message.prompt.length + (message.prompt.match(/["\\]/gu)?.length ?? 0) >
      FIRST_MESSAGE_LIMIT
    ) {
      return {
        failure: `The first message to ${MACHINE} can have about ${FIRST_MESSAGE_LIMIT.toLocaleString("en-US")} characters. Start with a shorter one and send the rest after it.`,
      };
    }
    const binaryPath = yield* options.binaryPath;
    if (binaryPath === undefined) {
      return { failure: `${MACHINE} needs the unified Grok program on this computer.` };
    }
    agentId = yield* startAgent(options, message, message.repositoryUrl, binaryPath, apiKey);
    yield* message.onNativeThread(agentId);
  } else {
    run = yield* followUp(apiKey, agentId, message, cancelledAt);
  }
  const page = `https://cursor.com/agents/${agentId}`;
  const context = yield* Effect.context<Effect.Services<ReturnType<CloudMessage["onAnswer"]>>>();
  let reported = 0;
  let failedLooks = 0;
  while (failedLooks < FAILED_LOOK_LIMIT) {
    const known = run?.id;
    const look = yield* Effect.gen(function* () {
      const current = known === undefined ? yield* latestRun(apiKey, agentId) : { id: known };
      // A new agent has no run for a moment.
      if (current === undefined) return undefined;
      const url = `${API}/${agentId}/runs/${current.id}`;
      yield* readSteps(apiKey, url, (index, text) => {
        if (index < reported) return Effect.void;
        reported = index + 1;
        return message.onAnswer(text, "commentary").pipe(Effect.provide(context));
      }).pipe(Effect.ignore({ log: "Debug" }));
      return yield* requestJson(apiKey, HttpClientRequest.get(url)).pipe(Effect.flatMap(decodeRun));
    }).pipe(
      Effect.tapError((error) => Effect.logDebug("Grok Cloud could not be read", error)),
      Effect.option,
    );
    failedLooks = Option.isNone(look) ? failedLooks + 1 : 0;
    run = Option.getOrUndefined(look) ?? run;
    switch (run?.status) {
      case "FINISHED":
        if (run.result?.trim()) yield* message.onAnswer(run.result, "final_answer");
        return { failure: undefined };
      case "ERROR":
        return { failure: run.error?.message ?? `${MACHINE} failed. Open ${page} to see why.` };
      case "CANCELLED":
        return { failure: `The work was stopped on ${page}.` };
      case "EXPIRED":
        return { failure: `${MACHINE} ended this task before it was done. Open ${page}.` };
    }
    yield* Effect.sleep(LOOK_AGAIN);
  }
  return { failure: `T3 Code could not read the answer from ${MACHINE}. Open ${page} to see it.` };
});

const stopGrokCloud = Effect.fn("GrokCloud.stop")(function* (
  options: GrokCloudAdapterOptions,
  agentId: string,
  cancelledAt: Map<string, number>,
) {
  const apiKey = yield* options.apiKey;
  if (apiKey === undefined) {
    return yield* new GrokCloudError({ detail: "The Grok Build sign-in is gone." });
  }
  yield* Effect.gen(function* () {
    const run = yield* latestRun(apiKey, agentId);
    // A new agent has no run for a moment.
    if (run === undefined) return yield* new GrokCloudError({ detail: "There is no run yet." });
    if (ENDED.has(run.status)) return;
    yield* request(apiKey, HttpClientRequest.post(`${API}/${agentId}/runs/${run.id}/cancel`)).pipe(
      Effect.scoped,
    );
    cancelledAt.set(agentId, yield* Clock.currentTimeMillis);
  }).pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }));
});

export const makeGrokCloudAdapter = Effect.fn("makeGrokCloudAdapter")(function* (
  options: GrokCloudAdapterOptions,
) {
  const cancelledAt = new Map<string, number>();
  return yield* makeCloudMachineAdapter({
    instanceId: options.instanceId,
    environment: options.environment,
    machine: {
      driver: GROK_CLOUD_DRIVER,
      name: MACHINE,
      branchPrefix: "grok-cloud",
      send: (message) =>
        sendToGrokCloud(options, message, cancelledAt).pipe(
          Effect.timeoutOrElse({
            duration: LONGEST_TASK,
            orElse: () =>
              Effect.succeed({
                failure: `${MACHINE} is still working. Open https://cursor.com/agents to follow it.`,
              }),
          }),
        ),
      stop: (agentId) => stopGrokCloud(options, agentId, cancelledAt),
    },
  });
});
