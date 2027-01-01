import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  HEX_LIVE_MAX_STEP_BYTES,
  HEX_LIVE_PROTOCOL_VERSION,
  SpeechStreamEvent,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
} from "@t3tools/contracts/speech";
import * as ServerSettings from "../serverSettings.ts";
import type { HexService } from "./hex/HexService.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";
import type { SpeechService, SpeechStream } from "./SpeechService.ts";
import * as SpeechSteps from "./steps/SpeechSteps.ts";
import { runSpeechSocket } from "./stream.ts";
import type * as NetAddress from "effect/net/NetAddress";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechStreamEvent));

function client(url: string, wire: { audioEncoding?: "pcm16"; partialText?: boolean } = {}) {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, ...wire }),
    ),
  );
  const events: SpeechStreamEvent[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<SpeechStreamEvent>> | undefined;
  socket.addEventListener("message", ({ data }) => {
    const event = decodeEvent(data);
    if (waiter) {
      waiter.resolve(event);
      waiter = undefined;
    } else events.push(event);
  });
  socket.addEventListener("error", () => waiter?.reject(new Error("Speech socket failed.")));
  socket.addEventListener("close", () => waiter?.reject(new Error("Speech socket closed.")));
  return {
    socket,
    next: () => {
      const event = events.shift();
      if (event) return Promise.resolve(event);
      waiter = Promise.withResolvers<SpeechStreamEvent>();
      return waiter.promise;
    },
  };
}

const withServer = Effect.fn("test.speech.withServer")(function* (
  startStream: SpeechService["Service"]["startStream"],
  run: (url: string) => Promise<void>,
  hexOptions: {
    readonly hex?: Pick<HexService["Service"], "openLiveSession">;
    readonly isHexActive?: Effect.Effect<boolean>;
  } = {},
) {
  const routes = HttpRouter.add(
    "GET",
    "/ws/voice",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      yield* runSpeechSocket(
        socket,
        { startStream },
        hexOptions.hex,
        undefined,
        hexOptions.isHexActive,
      ).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const url = `ws://${host}:${address.port}/ws/voice`;
  yield* Effect.promise(() => run(url));
});

it.live.each([
  { client: "older", sent: {}, expected: { audioEncoding: "float32", partialText: true } },
  {
    client: "PCM16",
    sent: { audioEncoding: "pcm16", partialText: false },
    expected: { audioEncoding: "pcm16", partialText: false },
  },
] as const)("passes an $client client's audio choices to the stream", ({ sent, expected }) => {
  const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
  let wire: unknown;
  return withServer(
    (_options, choices) =>
      Effect.sync(() => {
        wire = choices;
        return stream;
      }),
    async (url) => {
      const connection = client(url, sent);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        expect(wire).toEqual(expected);
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("acknowledges binary audio and returns the finalized transcript over a real socket", () => {
  const closed = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.sync(() => {
        received.push(
          new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true),
        );
        return { revision: received.length, text: { committed: "hello ", tentative: "world" } };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "hello world";
    }),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        for (const value of [0.25, 0.5]) {
          connection.socket.send(new Float32Array([value]));
          expect(await connection.next()).toMatchObject({
            type: "update",
            text: { tentative: "world" },
          });
        }
        connection.socket.send(JSON.stringify({ type: "finish" }));
        expect(await connection.next()).toEqual({ type: "finished", text: "hello world" });
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("releases in-flight inference after disconnect", () => {
  const feeding = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stream: SpeechStream = {
    feed: () => Effect.sync(() => feeding.resolve()).pipe(Effect.andThen(Effect.never)),
    finish: Effect.succeed("unexpected"),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        await connection.next();
        connection.socket.send(new Float32Array([0.25]));
        await feeding.promise;
        connection.socket.close();
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("processes pipelined audio before the finish command", () => {
  const firstFeed = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.promise(async () => {
        const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
          0,
          true,
        );
        received.push(value);
        if (received.length === 1) {
          firstFeed.resolve();
          await releaseFirst.promise;
        }
        return { revision: received.length, text: null };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "done";
    }),
  };
  return withServer(
    () => Effect.succeed(stream),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        connection.socket.send(new Float32Array([0.25]));
        await firstFeed.promise;
        connection.socket.send(new Float32Array([0.5]));
        connection.socket.send(JSON.stringify({ type: "finish" }));
        releaseFirst.resolve();
        expect(await connection.next()).toMatchObject({ type: "update", revision: 1 });
        expect(await connection.next()).toMatchObject({ type: "update", revision: 2 });
        expect(await connection.next()).toEqual({ type: "finished", text: "done" });
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.effect("releases the stream when a started client goes silent", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend(() =>
          pulls++ === 0
            ? Effect.succeed([
                JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
              ] as const)
            : Effect.never,
        ),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

it.live("negotiates hex-live PCM16 streaming and drains on finish over a real socket", () => {
  const receivedLengths: number[] = [];
  const hex: Pick<HexService["Service"], "openLiveSession"> = {
    openLiveSession: () =>
      Effect.succeed({
        sessionId: "hex-sess-1",
        step: (pcm16, final) =>
          Effect.sync(() => {
            receivedLengths.push(pcm16.byteLength);
            return {
              sessionId: "hex-sess-1",
              seq: receivedLengths.length,
              add: final ? "שלום עולם" : "",
              tentative: final ? "" : "שלום",
              hexMs: 42,
              soonMs: 0,
              open: !final,
              quietMs: 0,
            };
          }),
        cancel: Effect.void,
      }),
  };
  return Effect.gen(function* () {
    const routes = HttpRouter.add(
      "GET",
      "/ws/voice",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* request.upgrade;
        yield* runSpeechSocket(socket, { startStream: () => Effect.die("unused") }, hex).pipe(
          Effect.scoped,
        );
        return HttpServerResponse.empty();
      }),
    );
    yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const url = `ws://127.0.0.1:${address.port}/ws/voice`;

    yield* Effect.promise(async () => {
      const socket = new WebSocket(url);
      const events: SpeechStreamEvent[] = [];
      let waiter: ReturnType<typeof Promise.withResolvers<SpeechStreamEvent>> | undefined;
      socket.addEventListener("message", ({ data }) => {
        const event = decodeEvent(data);
        if (waiter) {
          waiter.resolve(event);
          waiter = undefined;
        } else events.push(event);
      });
      const next = () => {
        const event = events.shift();
        if (event) return Promise.resolve(event);
        waiter = Promise.withResolvers<SpeechStreamEvent>();
        return waiter.promise;
      };
      await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));
      try {
        socket.send(
          JSON.stringify({
            type: "start",
            mode: "hex-live",
            protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
          }),
        );
        expect(await next()).toEqual({
          type: "ready",
          mode: "hex-live",
          protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
          format: "pcm16le",
          maxFrameBytes: HEX_LIVE_MAX_STEP_BYTES,
          maxUnackedFrames: 1,
          maxRecordingSeconds: null,
          sessionId: "hex-sess-1",
        });

        // Send a 200KB PCM16 frame (larger than builtin's 64KB limit, well under Hex's 512KB limit).
        socket.send(new Uint8Array(200_000));
        expect(await next()).toEqual({
          type: "hex-update",
          sessionId: "hex-sess-1",
          seq: 1,
          add: "",
          tentative: "שלום",
          hexMs: 42,
          soonMs: 0,
          open: true,
          quietMs: 0,
        });

        socket.send(JSON.stringify({ type: "finish" }));
        expect(await next()).toEqual({
          type: "finished",
          text: "שלום עולם",
          sessionId: "hex-sess-1",
          seq: 2,
          add: "שלום עולם",
        });
        expect(receivedLengths).toEqual([200_000, 0]);
      } finally {
        socket.close();
      }
    });
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.effect("releases the stream when the engine never answers a frame", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend((): Effect.Effect<readonly [string | Uint8Array]> => {
          const pull = pulls++;
          if (pull === 0)
            return Effect.succeed([
              JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
            ]);
          if (pull === 1) return Effect.succeed([new Uint8Array(new Float32Array([0.25]).buffer)]);
          return Effect.never;
        }),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(false);
    yield* TestClock.adjust("2 minutes");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

const unusedHex: Pick<HexService["Service"], "openLiveSession"> = {
  openLiveSession: () => Effect.die("unused"),
};

it.live.each([
  { client: "float32", sent: {}, expected: { audioEncoding: "float32", partialText: true } },
  {
    client: "PCM16",
    sent: { audioEncoding: "pcm16" },
    expected: { audioEncoding: "pcm16", partialText: true },
  },
] as const)(
  "gives the built-in engine the $client wire while Hex is installed but not selected",
  ({ sent, expected }) => {
    let wire: unknown;
    return withServer(
      (_options, choices) =>
        Effect.sync(() => {
          wire = choices;
          return { feed: () => Effect.never, finish: Effect.never } satisfies SpeechStream;
        }),
      async (url) => {
        const connection = client(url, sent);
        try {
          expect(await connection.next()).toEqual({ type: "ready" });
          expect(wire).toEqual(expected);
        } finally {
          connection.socket.close();
        }
      },
      { hex: unusedHex, isHexActive: Effect.succeed(false) },
    ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
  },
);

it.live.each([
  { client: "float32", sent: {} },
  { client: "PCM16", sent: { audioEncoding: "pcm16" } },
] as const)(
  "sends a $client client to Hex live dictation when Hex is the selected engine",
  ({ sent }) => {
    let started = false;
    return withServer(
      () =>
        Effect.sync(() => {
          started = true;
          return { feed: () => Effect.never, finish: Effect.never } satisfies SpeechStream;
        }),
      async (url) => {
        const connection = client(url, sent);
        try {
          expect(await connection.next()).toMatchObject({
            type: "error",
            message: expect.stringContaining("Hex is selected"),
          });
          expect(started).toBe(false);
        } finally {
          connection.socket.close();
        }
      },
      { hex: unusedHex, isHexActive: Effect.succeed(true) },
    ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
  },
);

/** A whole live dictation, and what the server answered to it. */
const dictateToHex = Effect.fn("test.speech.dictateToHex")(function* (input: {
  readonly start?: object;
  readonly frames: ReadonlyArray<Uint8Array>;
  readonly hex: NonNullable<Parameters<typeof runSpeechSocket>[2]>;
  readonly isHexActive?: Effect.Effect<boolean>;
  readonly steps: Pick<SpeechSteps.SpeechSteps["Service"], "open">;
}) {
  const events: SpeechStreamEvent[] = [];
  const pulls: ReadonlyArray<string | Uint8Array> = [
    JSON.stringify({
      type: "start",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      ...input.start,
    }),
    ...input.frames,
    JSON.stringify({ type: "finish" }),
  ];
  const finished = yield* Deferred.make<void>();
  let pulled = 0;
  const socket = Socket.make({
    reader: Effect.succeed({
      pull: Effect.suspend((): Effect.Effect<readonly [string | Uint8Array]> => {
        const next = pulls[pulled++];
        return next === undefined ? Effect.never : Effect.succeed([next]);
      }),
      upgrade: () => Effect.void,
    }),
    writer: Effect.succeed({
      write: (chunk) => {
        if (typeof chunk !== "string") return Deferred.succeed(finished, undefined);
        return Effect.sync(() => void events.push(decodeEvent(chunk)));
      },
      writeAll: () => Effect.void,
    }),
  });
  yield* runSpeechSocket(
    socket,
    { startStream: () => Effect.die("unused") },
    input.hex,
    undefined,
    input.isHexActive,
    input.steps,
  ).pipe(Effect.raceFirst(Deferred.await(finished)));
  return events;
});

it.live.each([false, true])("streams every sample to Hex once (trial=%s)", (trial) => {
  // `pitch` keeps sound for a tenth of a second; `gtcrn` has no model here and is left out.
  const steps = {
    nodes: [
      { id: "mic", type: "mic", params: {} },
      { id: "clean", type: "gtcrn", params: {} },
      { id: "hold", type: "pitch", params: { steps: 0 } },
      { id: "engine", type: "engine", params: {} },
      { id: "draft", type: "draft", params: {} },
    ],
    wires: [
      { from: "mic", out: "out", to: "clean", in: "in" },
      { from: "clean", out: "out", to: "hold", in: "in" },
      { from: "hold", out: "out", to: "engine", in: "in" },
      { from: "engine", out: "out", to: "draft", in: "in" },
    ],
  };
  const FRAME = 700;
  // A live Studio run must keep processing after the old one-minute cutoff.
  const count = trial ? Math.ceil((61 * 16000) / FRAME) : 5;
  const spoken = Int16Array.from({ length: count * FRAME }, (_, i) => (i % 4093) + 1);
  const frames = Array.from(
    { length: count },
    (_, i) => new Uint8Array(spoken.slice(i * FRAME, (i + 1) * FRAME).buffer),
  );
  const heard: number[] = [];
  const perFrame: number[] = [];
  const hex: Pick<HexService["Service"], "openLiveSession"> = {
    openLiveSession: () =>
      Effect.succeed({
        sessionId: "hex",
        step: (pcm16, final) =>
          Effect.sync(() => {
            const samples = new Int16Array(Uint8Array.from(pcm16).buffer);
            heard.push(...samples);
            perFrame.push(samples.length);
            const add = final ? "שלום עולם" : "";
            const tentative = !final && samples.length ? "של" : "";
            const reply = { add, tentative, hexMs: 0, soonMs: 0, open: !final, quietMs: 0 };
            return { ...reply, sessionId: "hex", seq: perFrame.length };
          }),
        cancel: Effect.void,
      }),
  };
  const layerSteps = SpeechSteps.layer.pipe(
    Layer.provideMerge(
      ServerSettings.ServerSettingsService.layerTest({ speechSteps: trial ? null : steps }),
    ),
    Layer.provide(
      Layer.succeed(
        SpeechModelStore.SpeechModelStore,
        SpeechModelStore.SpeechModelStore.of({
          isReady: () => Effect.succeed(false),
          download: () => Effect.never,
          installedPath: () => Effect.undefined,
          linkedFrom: () => Effect.undefined,
          link: () => Effect.succeed([]),
          remove: () => Effect.void,
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const service = yield* SpeechSteps.SpeechSteps;
    const events = yield* dictateToHex({
      start: trial ? { trial: steps } : {},
      frames,
      hex,
      steps: service,
    });

    expect(events.map(({ type }) => type)).toEqual([
      "ready",
      ...frames.map(() => "hex-update"),
      "finished",
    ]);
    expect(events.at(-1)).toMatchObject({ text: "שלום עולם" });
    expect(perFrame[0]).toBe(0);
    // Pitch by zero semitones is the same sound one sample later.
    expect(heard).toHaveLength(spoken.length);
    expect(heard[0]).toBe(0);
    expect(heard.findIndex((value, i) => i > 0 && value !== spoken[i - 1])).toBe(-1);
    if (trial) {
      expect(events[0]).toMatchObject({ trial: true });
      expect(events[1]).toMatchObject({
        activity: [
          {
            from: "mic",
            to: "hold",
            readings: expect.arrayContaining([
              expect.objectContaining({
                at: 0,
                end: expect.any(Number),
                state: expect.stringMatching(/^(sound|quiet)$/),
              }),
            ]),
          },
        ],
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "hex-update",
          tentative: "של",
          activity: expect.arrayContaining([
            expect.objectContaining({ from: "engine", to: "draft" }),
          ]),
        }),
      );
      expect(events.at(-1)).toMatchObject({
        cards: expect.arrayContaining([
          expect.objectContaining({
            id: "hold",
            previews: [{ port: "out", sound: expect.any(String) }],
          }),
          expect.objectContaining({ id: "clean", failed: "gtcrn is downloading" }),
        ]),
      });
      expect((yield* service.status).stepFailures).toBeUndefined();
      return;
    }
    expect(events[1]).not.toHaveProperty("activity");
    expect(events.at(-1)).not.toHaveProperty("cards");
    expect((yield* service.status).stepFailures).toEqual([
      { id: "clean", type: "gtcrn", message: "gtcrn is downloading", downloading: true },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerSteps));
});

const reply = {
  heard: new Float32Array(0),
  add: "",
  tentative: "",
  open: false,
  usesEngine: false,
  textSteps: false,
  held: "",
  keepFrom: 0,
  problems: [],
};

it.live.each([
  { app: "that puts them into its draft", start: { rehears: true }, heard: 1 },
  { app: "that does not know about it", start: {}, heard: 0 },
])("hears words again for an app $app", ({ start, heard }) => {
  const words = { was: "we meat at noon", text: "We meet at noon." };
  const sounds: Uint8Array[] = [];
  return Effect.gen(function* () {
    const events = yield* dictateToHex({
      start,
      frames: [new Uint8Array(3_200)],
      hex: {
        openLiveSession: () => Effect.die("unused"),
        transcribeFloat32Pcm: (sound) => {
          sounds.push(sound);
          return Effect.succeed(words.text);
        },
      },
      isHexActive: Effect.succeed(true),
      steps: {
        open: (_tried, _localOnly, rehears) =>
          Effect.succeed({
            usesEngine: false,
            rehearing: rehears ? { around: 0.5, wait: 2, steps: null } : undefined,
            sound: (_x, last) =>
              Effect.succeed(
                last
                  ? reply
                  : {
                      ...reply,
                      add: words.was,
                      rehear: [{ was: words.was, sound: Float32Array.of(0.5) }],
                    },
              ),
            said: () => Effect.die("unused"),
            hurry: () => {},
            cards: () => [],
            activity: () => [],
          }),
      },
    });
    const reheard = events.flatMap((event) => ("reheard" in event && event.reheard) || []);
    expect(events.map(({ type }) => type)).toEqual(["ready", "hex-update", "finished"]);
    expect(reheard).toEqual(heard ? [words] : []);
    expect(sounds).toEqual(heard ? [new Uint8Array(Float32Array.of(0.5).buffer)] : []);
  }).pipe(Effect.scoped);
});

it.effect("tells the steps of a stop that waits behind sound they still work on", () => {
  const working = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const order: string[] = [];
  const dictation: SpeechSteps.SteppedDictation = {
    usesEngine: false,
    // The frame is still in work when the socket has read the stop behind it.
    sound: (_x, last) =>
      Effect.promise(async () => {
        if (!last) {
          working.resolve();
          await read.promise;
        }
        order.push(last ? "end" : "sound");
        return reply;
      }),
    said: () => Effect.die("unused"),
    hurry: () => void order.push("hurry"),
    cards: () => [],
    activity: () => [],
  };
  return Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const finished = yield* Deferred.make<void>();
    const start = JSON.stringify({
      type: "start",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
    });
    let pulled = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        // Sound comes once the stream is ready, and the stop while that sound is in work.
        pull: Effect.suspend((): Effect.Effect<readonly [string | Uint8Array]> => {
          const pull = pulled++;
          if (pull === 0) return Effect.succeed([start]);
          if (pull === 1) return Effect.as(Deferred.await(ready), [new Uint8Array(3_200)]);
          if (pull === 2)
            return Effect.as(
              Effect.promise(() => working.promise),
              [JSON.stringify({ type: "finish" })],
            );
          read.resolve();
          return Effect.never;
        }),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({
        write: (chunk) => Deferred.succeed(typeof chunk === "string" ? ready : finished, undefined),
        writeAll: () => Effect.void,
      }),
    });
    yield* runSpeechSocket(
      socket,
      { startStream: () => Effect.die("unused") },
      unusedHex,
      undefined,
      undefined,
      { open: () => Effect.succeed(dictation) },
    ).pipe(Effect.raceFirst(Deferred.await(finished)));
    expect(order).toEqual(["hurry", "sound", "end"]);
  }).pipe(Effect.scoped);
});
