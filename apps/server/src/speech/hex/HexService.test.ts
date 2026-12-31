// oxlint-disable effecttsgo/node-builtin-import -- HexService unit tests with mocked child processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerSettings from "../../serverSettings.ts";
import { chooseHexModels, HexService, makeHexService, parseHexHandshake } from "./HexService.ts";
import { english } from "./english.ts";
import { LETTERS, newMind, write } from "./language.ts";
import { float32ToPcm16, LiveSession, RATE } from "./live.ts";
import { resolveHexProgram } from "./program.ts";

const FIXED_NOW = 1_700_000_000_000;

function tonePcm16(ms: number, amplitude = 0.2): Buffer {
  const samples = Math.floor((RATE * ms) / 1000);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / RATE) * amplitude * 32767);
    buf.writeInt16LE(val, i * 2);
  }
  return buf;
}

function silencePcm16(ms: number): Buffer {
  return Buffer.alloc(Math.floor((RATE * ms) / 1000) * 2);
}

function fakeChild(options: {
  readonly port: number;
  readonly token?: string;
  readonly cpuMarker?: string;
}): NodeChildProcess.ChildProcessWithoutNullStreams & { readonly killed: () => boolean } {
  const emitter = new NodeEvents.EventEmitter();
  const stdout = new NodeStream.PassThrough();
  const stderr = new NodeStream.PassThrough();
  const stdin = new NodeStream.PassThrough();
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  let killed = false;

  const child = Object.defineProperties(
    Object.assign(emitter, {
      stdout,
      stderr,
      stdin,
      kill: () => {
        killed = true;
        signalCode = "SIGTERM";
        emitter.emit("exit", null, "SIGTERM");
        return true;
      },
      killed: () => killed,
    }),
    {
      exitCode: { get: () => exitCode, enumerable: true },
      signalCode: { get: () => signalCode, enumerable: true },
    },
  ) as unknown as NodeChildProcess.ChildProcessWithoutNullStreams & {
    readonly killed: () => boolean;
  };

  stdin.on("finish", () => {
    if (exitCode === null && signalCode === null) {
      exitCode = 0;
      emitter.emit("exit", 0, null);
    }
  });

  queueMicrotask(() => {
    stdout.write(
      `${JSON.stringify({
        type: "ready",
        apiVersion: "2",
        url: `http://127.0.0.1:${options.port}`,
        token: options.token ?? "tok",
      })}\n`,
    );
    if (options.cpuMarker) {
      stderr.write(`WARN transcribing on the CPU due to marker=${options.cpuMarker}\n`);
    }
  });

  return child;
}

function sseOkResponse(): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"type":"loading"}\n\n'));
      controller.enqueue(encoder.encode('data: {"type":"ok"}\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("Hex pure logic (BB parity)", () => {
  it("parses valid loopback handshakes and rejects non-loopback or wrong API versions", () => {
    expect(
      parseHexHandshake(
        '{"type":"ready","apiVersion":"2","url":"http://127.0.0.1:4321","token":"abc"}',
      ),
    ).toEqual({ url: "http://127.0.0.1:4321", token: "abc" });
    expect(() =>
      parseHexHandshake(
        '{"type":"ready","apiVersion":"1","url":"http://127.0.0.1:4321","token":"abc"}',
      ),
    ).toThrow(/API 2/);
    expect(() =>
      parseHexHandshake(
        '{"type":"ready","apiVersion":"2","url":"http://0.0.0.0:4321","token":"abc"}',
      ),
    ).toThrow(/unexpected/);
  });

  it("selects dual models for Hebrew ivrit + multilingual detector on auto", () => {
    const catalog = [
      { id: "ivrit_whisper_large_v3_turbo", languages: ["he"] },
      { id: "whisper_large_v3_turbo", languages: ["auto", "he", "en", "fr"] },
    ];
    expect(
      chooseHexModels(catalog, {
        model: "ivrit_whisper_large_v3_turbo",
        otherModel: "whisper_large_v3_turbo",
        language: "auto",
      }),
    ).toEqual({
      model: "ivrit_whisper_large_v3_turbo",
      language: "he",
      detector: "whisper_large_v3_turbo",
    });
    expect(
      chooseHexModels(catalog, {
        model: "ivrit_whisper_large_v3_turbo",
        otherModel: "",
        language: "auto",
      }),
    ).toEqual({
      model: "ivrit_whisper_large_v3_turbo",
      language: "he",
    });
    expect(
      chooseHexModels(catalog, {
        model: "ivrit_whisper_large_v3_turbo",
        otherModel: "whisper_large_v3_turbo",
        language: "en",
      }),
    ).toEqual({
      model: "whisper_large_v3_turbo",
      language: "en",
    });
  });

  it("routes Hebrew and English phrases accurately via language.ts + english.ts", async () => {
    expect(english("open the file and check the stream")).toBe(true);
    expect(english("slá hla vau")).toBe(false);

    const mind = newMind(false);
    const hebrew = await write(
      mind,
      { phrase: 0, ms: 1600 },
      {
        own: async () => "שלום עולם",
        other: async () => "שלום עולם",
        letters: LETTERS.he!,
      },
    );
    expect(hebrew).toBe("שלום עולם");
    expect(mind.own).toBe(true);
    expect(mind.sure).toBe(true);

    const eng = await write(
      mind,
      { phrase: 1, ms: 1600 },
      {
        own: async () => "בדוק את זה",
        other: async () => "check this file please right now",
        letters: LETTERS.he!,
      },
    );
    expect(eng).toBe("check this file please right now");
    expect(mind.own).toBe(false);
  });

  it("segments speech with 600ms first threshold and 800ms pause lock in LiveSession", async () => {
    const session = new LiveSession();
    const calls: number[] = [];
    const hear = async (audio: Buffer) => {
      calls.push(audio.byteLength);
      return calls.length === 1 ? "שלום" : "שלום עולם";
    };

    const r1 = await session.push(tonePcm16(400), false, hear);
    expect(r1.add).toBe("");
    expect(r1.tentative).toBe("");
    expect(r1.heldMs).toBe(400);
    expect(r1.soonMs).toBeGreaterThan(0);
    expect(calls.length).toBe(0);

    const r2 = await session.push(tonePcm16(300), false, hear);
    expect(r2.add).toBe("");
    expect(r2.tentative).toBe("שלום");
    expect(r2.heldMs).toBe(700);
    expect(calls.length).toBe(1);

    const r3 = await session.push(silencePcm16(900), false, hear);
    expect(r3.add).toBe("שלום עולם");
    expect(r3.tentative).toBe("");
    // A client that has to open a new stream sends only this much again.
    expect(r3.heldMs).toBeLessThan(200);
    expect(calls.length).toBe(2);
  });

  it("does not fall back when an explicit hexPath does not exist or is a directory", () => {
    expect(
      resolveHexProgram("C:\\nonexistent\\definitely-missing-hex.exe", { platform: "win32" }),
    ).toBeNull();
    expect(resolveHexProgram(".", { platform: "win32" })).toBeNull();
  });

  it("rejects retained audio exceeding the 60s buffer limit in LiveSession", async () => {
    const session = new LiveSession();
    // 61s of audio in one burst exceeds the 60s cap
    await expect(session.push(tonePcm16(61_000), false, async () => "hello")).rejects.toThrow(
      /60s limit/,
    );
  });
});

describe("HexService (Effect integration with mocked Hex processes)", () => {
  effectIt.effect(
    "starts two models sequentially, streams live PCM16, and transcribes batch Float32 PCM",
    () => {
      const spawnOrder: number[] = [];
      const preparedModels: string[] = [];
      let nextPort = 41000;

      const hexLayer = Layer.effect(
        HexService,
        makeHexService({
          resolveProgram: () => ({ path: "C:\\fake\\hex.exe", version: "3.4.0" }),
          spawn: () => {
            const port = nextPort++;
            spawnOrder.push(port);
            return fakeChild({ port });
          },
          fetch: async (input) => {
            const url = new URL(String(input));
            if (url.pathname === "/models") {
              return new Response(
                JSON.stringify([
                  { id: "ivrit_whisper_large_v3_turbo", languages: ["he"] },
                  { id: "whisper_large_v3_turbo", languages: ["auto", "he", "en"] },
                ]),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            if (url.pathname.endsWith("/prepare")) {
              const model = url.pathname.split("/")[2]!;
              preparedModels.push(`${url.port}:${model}`);
              return sseOkResponse();
            }
            if (url.pathname === "/transcriptions") {
              return new Response(JSON.stringify({ transcript: "שלום עולם" }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            }
            return new Response("not found", { status: 404 });
          },
          now: () => FIXED_NOW,
          wait: async () => undefined,
        }),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "win32"),
            ServerSettings.layerTest({
              speechEngine: "hex",
              hexLive: true,
              hexLanguage: "auto",
            }),
          ),
        ),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hex = yield* HexService;
          const live = yield* hex.openLiveSession({ clientKey: "client-a" });
          const step1 = yield* live.step(tonePcm16(700), false);
          const step2 = yield* live.step(silencePcm16(900), true);

          const floatSamples = new Float32Array(1600).fill(0.1);
          const floatBytes = new Uint8Array(
            floatSamples.buffer,
            floatSamples.byteOffset,
            floatSamples.byteLength,
          );
          const batchText = yield* hex.transcribeFloat32Pcm(floatBytes, "client-a");

          expect(spawnOrder).toEqual([41000, 41001]);
          expect(preparedModels).toEqual([
            "41000:ivrit_whisper_large_v3_turbo",
            "41001:whisper_large_v3_turbo",
          ]);
          expect(step1.tentative).toBe("שלום עולם");
          expect(step2.add).toBe("שלום עולם");
          expect(batchText).toBe("שלום עולם");
          expect(float32ToPcm16(new Float32Array([0, 1, -1])).byteLength).toBe(6);
        }),
      ).pipe(Effect.provide(hexLayer));
    },
  );

  effectIt.effect(
    "never removes external gpu-start.pending marker and reports a clear error without leaking host paths",
    () => {
      const markerPath = "C:\\Users\\test\\AppData\\Local\\hex\\gpu-start.pending";
      let spawnCount = 0;

      const hexLayer = Layer.effect(
        HexService,
        makeHexService({
          resolveProgram: () => ({ path: "C:\\fake\\hex.exe", version: "3.4.0" }),
          spawn: () => {
            spawnCount += 1;
            return fakeChild({ port: 42000 + spawnCount, cpuMarker: markerPath });
          },
          fetch: async (input) => {
            const url = new URL(String(input));
            if (url.pathname === "/models") {
              return new Response(
                JSON.stringify([{ id: "ivrit_whisper_large_v3_turbo", languages: ["he"] }]),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            if (url.pathname.endsWith("/prepare")) {
              return new Response(
                new ReadableStream<Uint8Array>({
                  start() {},
                }),
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            }
            return new Response("not found", { status: 404 });
          },
          now: () => FIXED_NOW,
          wait: async () => undefined,
        }),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "win32"),
            ServerSettings.layerTest({
              speechEngine: "hex",
              hexOtherModelEnabled: false,
            }),
          ),
        ),
      );

      return Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            const hex = yield* HexService;
            const live = yield* hex.openLiveSession();
            return yield* live.step(tonePcm16(700), true);
          }),
        ),
      ).pipe(
        Effect.provide(hexLayer),
        Effect.map((exit) => {
          expect(exit._tag).toBe("Failure");
          expect(spawnCount).toBe(8);
          if (exit._tag === "Failure") {
            expect(String(exit.cause)).toContain("gpu-start.pending");
            expect(String(exit.cause)).not.toContain("C:\\Users\\test");
          }
        }),
      );
    },
  );

  effectIt.effect(
    "waits for in-flight GPU model preparation to finish before closing Hex on shutdown",
    () =>
      Effect.gen(function* () {
        const encoder = new TextEncoder();
        const state: {
          spawnCount: number;
          child: ReturnType<typeof fakeChild> | null;
          prepareController: ReadableStreamDefaultController<Uint8Array> | null;
          prepareSignal: AbortSignal | null;
        } = {
          spawnCount: 0,
          child: null,
          prepareController: null,
          prepareSignal: null,
        };
        let prepareStartedResolve!: () => void;
        const prepareStarted = new Promise<void>((resolve) => {
          prepareStartedResolve = resolve;
        });
        let graceWaitStartedResolve!: () => void;
        const graceWaitStarted = new Promise<void>((resolve) => {
          graceWaitStartedResolve = resolve;
        });

        const scope = yield* Scope.make();
        const hex = yield* makeHexService({
          resolveProgram: () => ({ path: "C:\\fake\\hex.exe", version: "3.4.0" }),
          spawn: () => {
            state.spawnCount += 1;
            state.child = fakeChild({ port: 43000 + state.spawnCount });
            return state.child;
          },
          fetch: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/models") {
              return new Response(
                JSON.stringify([
                  { id: "ivrit_whisper_large_v3_turbo", languages: ["he"] },
                  { id: "whisper_large_v3_turbo", languages: ["auto", "en", "he"] },
                ]),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            if (url.pathname.endsWith("/prepare")) {
              state.prepareSignal = init?.signal ?? null;
              const body = new ReadableStream<Uint8Array>({
                start(controller) {
                  state.prepareController = controller;
                  controller.enqueue(encoder.encode('data: {"type":"loading"}\n\n'));
                  prepareStartedResolve();
                },
              });
              return new Response(body, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }
            return new Response("not found", { status: 404 });
          },
          now: () => FIXED_NOW,
          wait: async (ms) => {
            if (ms >= 6_000) {
              graceWaitStartedResolve();
              await new Promise<void>(() => {});
            }
          },
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Platform, "win32"),
              ServerSettings.layerTest({
                speechEngine: "hex",
                hexOtherModelEnabled: true,
              }),
            ),
          ),
          Scope.provide(scope),
        );

        // Kick off service startup via status and wait until Hex is mid-GPU-load.
        yield* hex.status;
        yield* Effect.promise(() => prepareStarted);
        expect(state.spawnCount).toBe(1);
        expect(state.child?.exitCode).toBeNull();

        // Begin shutdown while GPU init is in-flight.
        let closed = false;
        const closeFiber = yield* Effect.forkChild(
          Scope.close(scope, Exit.void).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                closed = true;
              }),
            ),
          ),
        );

        // Wait until shutdown enters the GPU grace wait: Hex must NOT be aborted or closed mid-GPU-init.
        yield* Effect.promise(() => graceWaitStarted);
        expect(closed).toBe(false);
        expect(state.prepareSignal?.aborted).toBe(false);
        expect(state.child?.exitCode).toBeNull();

        // Finish GPU init: Hex removes its marker, then T3 Code closes the child cleanly without spawning a detector.
        state.prepareController!.enqueue(encoder.encode('data: {"type":"ok"}\n\n'));
        state.prepareController!.close();
        yield* Fiber.join(closeFiber);

        expect(closed).toBe(true);
        expect(state.spawnCount).toBe(1);
        expect(state.child?.exitCode).toBe(0);
      }),
  );
});
