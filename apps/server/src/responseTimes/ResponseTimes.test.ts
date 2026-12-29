import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { ServerConfig } from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as ResponseTimes from "./ResponseTimes.ts";

const threadId = ThreadId.make("thread");
const minutes = (count: number) => count * 60_000;
const start = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
const at = (minute: number) => DateTime.add(start, { minutes: minute });
const isoAt = (minute: number) => DateTime.formatIso(at(minute));

/** A finished run and the message that started it. */
const run = (
  ordinal: number,
  from: number,
  to: number,
  message: Partial<OrchestrationV2ConversationMessage>,
  overrides: Partial<OrchestrationV2Run> = {},
) => {
  const runId = RunId.make(`run:${ordinal}`);
  const userMessageId = MessageId.make(`message:${ordinal}`);
  return [
    messageUpdatedEvent(
      `event:${userMessageId}`,
      makeMessage(threadId, userMessageId, at(from), { role: "user", runId, ...message }),
    ),
    runEvent(
      `event:${runId}`,
      "run.created",
      makeRun(threadId, runId, at(from), {
        ordinal,
        userMessageId,
        completedAt: at(to),
        ...overrides,
      }),
    ),
  ];
};

/** `replies` are the text model's answers, in order; null is one that fails. */
const layerWith = (...replies: ReadonlyArray<string | null>) => {
  const left = [...replies];
  const layerDatabase = SqlitePersistence.layerMemory;
  return ResponseTimes.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        TextGenerators.layer.pipe(Layer.provide(FetchHttpClient.layer)),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-response-times-" }),
      ).pipe(Layer.provideMerge(ServerSettings.layerTest())),
    ),
    Layer.provideMerge(
      ProviderReplayHarness.layerWithRegistry(
        { name: "response-times" },
        ProviderAdapterRegistry.layerFromAdapters([]),
        {
          databaseLayer: layerDatabase,
          runEffectWorker: false,
          textGeneration: {
            generateTranscriptionPostProcessing: ({ prompt }) => {
              const transcription = left.shift() ?? null;
              return transcription === null
                ? Effect.fail(new TextGenerationError({ operation: "test", detail: prompt }))
                : Effect.succeed({ transcription });
            },
          },
        },
      ),
    ),
    Layer.provide(layerDatabase),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

it.effect("measures the whole answer to a message and keeps why it took long", () =>
  Effect.gen(function* () {
    const events = yield* EventSink.EventSinkV2;
    const responseTimes = yield* ResponseTimes.ResponseTimes;
    const runId = RunId.make("run:1");
    yield* events.write({
      events: [
        threadCreatedEvent("event:thread", makeThread(threadId, at(0))),
        ...run(1, 0, 5, { text: "Build it" }),
        // It works on while the build runs.
        ...(
          [
            ["build", 1, 25],
            ["test", 2, 3],
            ["lint", 4, 5],
          ] as const
        ).map(([input, from, to]) =>
          turnItemUpdatedEvent(`event:${input}`, {
            ...makeDynamicToolItem(threadId, TurnItemId.make(input), at(from)),
            type: "command_execution",
            input,
            output: "",
            runId,
            completedAt: at(to),
          }),
        ),
        // The build woke it.
        ...run(
          2,
          25,
          30,
          { notification: { source: { kind: "command" }, outcome: "completed", summary: "Built" } },
          { workStartedAt: at(0) },
        ),
        // T3 Code's own, so nobody waited for it.
        ...run(3, 60, 80, { text: "/compact", idleCompaction: "beforeCacheExpires" }),
        ...run(4, 120, 121, { text: "Thanks" }),
      ],
    });

    const { latest, long } = yield* responseTimes.list(threadId);
    assert.strictEqual(latest?.prompt, "Thanks");
    assert.deepStrictEqual(
      long.map(({ prompt, startedAt, endedAt }) => [prompt, startedAt, endedAt]),
      [["Build it", isoAt(0), isoAt(30)]],
    );

    const check = yield* responseTimes.check({ threadId, runId });
    assert.deepStrictEqual(check.activities, [
      { activity: "commands", ms: minutes(24) },
      { activity: "agent", ms: minutes(6) },
    ]);
    assert.deepStrictEqual(
      check.steps.map(({ label, ms }) => [label, ms]),
      [
        ["build", minutes(22)],
        ["test", minutes(1)],
        ["lint", minutes(1)],
      ],
    );
    assert.strictEqual(check.explanation?.verdict, "partly");

    const refused = yield* Effect.flip(responseTimes.check({ threadId, runId }));
    assert.strictEqual(refused.reason, "unexplained");
    const kept = (yield* responseTimes.list(threadId)).long[0]?.check;
    assert.deepStrictEqual(kept, check);
  }).pipe(
    Effect.provide(
      layerWith('{"why": "It waited for the build.", "avoidableMinutes": 8, "faster": null}', null),
    ),
  ),
);
