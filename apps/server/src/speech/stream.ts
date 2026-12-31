import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  HEX_LIVE_MAX_STEP_BYTES,
  HEX_LIVE_PROTOCOL_VERSION,
  SPEECH_STREAM_PATH,
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  SpeechStreamCommand,
  SPEECH_MAX_OPTIONS_BYTES,
  type SpeechStreamEvent,
} from "@t3tools/contracts/speech";
import { SPEECH_STEPS_TRY_SECONDS } from "@t3tools/contracts/speechSteps";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HexService from "./hex/HexService.ts";
import * as SpeechService from "./SpeechService.ts";
import {
  secondHearing,
  steppedHexLive,
  steppedStream,
  type SecondHearing,
} from "./steps/connect.ts";
import * as SpeechSteps from "./steps/SpeechSteps.ts";

// A recording client streams audio continuously; behind a proxy a vanished
// client never closes the server side, so silence is the only sign it is gone.
const SPEECH_SOCKET_IDLE_TIMEOUT = "15 seconds";
// Hex live dictation stays open up to 90s of quiet on the client (and bounds stalled steps too).
const HEX_LIVE_SOCKET_IDLE_TIMEOUT = "95 seconds";
// A frame left unanswered this many idle periods (two minutes) means the engine is stuck;
// the client gives up after the same time.
const SPEECH_SOCKET_STALLED_PERIODS = 8;

const isHexServiceError = Schema.is(HexService.HexServiceError);
const decodeCommand = Schema.decodeUnknownEffect(Schema.fromJsonString(SpeechStreamCommand));

/** One socket owns one stream. Audio is processed and acknowledged in arrival order. */
export const runSpeechSocket = Effect.fn("speech.runSocket")(function* (
  socket: Socket.Socket,
  speech: Pick<SpeechService.SpeechService["Service"], "startStream">,
  hex?: Pick<HexService.HexService["Service"], "openLiveSession"> &
    Partial<Pick<HexService.HexService["Service"], "status" | "transcribeFloat32Pcm">>,
  defaultClientKey?: string,
  isHexActive: Effect.Effect<boolean> = Effect.succeed(false),
  steps?: Pick<SpeechSteps.SpeechSteps["Service"], "open">,
) {
  const scope = yield* Scope.Scope;
  const writer = yield* socket.writer;
  const send = (event: SpeechStreamEvent) => writer.write(JSON.stringify(event));
  let stream: SpeechService.SpeechStream | undefined;
  let hexStream: HexService.HexLiveSession | undefined;
  let stepped: SpeechSteps.SteppedDictation | undefined;
  let trial: SpeechSteps.SteppedDictation | undefined;
  let second: SecondHearing | undefined;
  let remaining = SPEECH_STEPS_TRY_SECONDS * 32_000;
  const trace = () => (trial ? { activity: trial.activity() } : {});
  let hexMode = false;
  let ended = false;
  const fail = Effect.fn("speech.failSocket")(function* (message: string) {
    if (ended) return;
    ended = true;
    yield* send({ type: "error", message });
    yield* writer.write(new Socket.CloseEvent(1008, "Speech stream ended"));
  });
  const receive = (data: string | Uint8Array) => {
    if (ended) return Effect.void;
    return Effect.gen(function* () {
      if (typeof data === "string") {
        if (Buffer.byteLength(data, "utf8") > SPEECH_MAX_OPTIONS_BYTES)
          return yield* fail("Invalid speech stream command.");
        const command = yield* decodeCommand(data);
        if (command.type === "start") {
          if (stream || hexStream) return yield* fail("Speech stream already started.");
          if (command.trial && "options" in command && command.audioEncoding !== "pcm16")
            return yield* fail("A dictation trial requires PCM16.");
          // Only Hex hears words again, because it runs on the graphics card.
          const again =
            "rehears" in command && command.rehears && (yield* isHexActive)
              ? hex?.transcribeFloat32Pcm
              : undefined;
          const dictation = yield* (
            steps?.open(command.trial, false, again !== undefined) ?? Effect.undefined
          ).pipe(Scope.provide(scope));
          if (command.trial && !dictation)
            return yield* fail("Live dictation trials are unavailable.");
          stepped = dictation;
          if (command.trial) trial = dictation;
          if ("mode" in command && command.mode === "hex-live") {
            if (!hex)
              return yield* fail("Hex live dictation is not available on this environment.");
            const clientKey = command.clientKey ?? defaultClientKey;
            const openHex = hex.openLiveSession(
              clientKey !== undefined ? { clientKey } : undefined,
            );
            if (again && steps && dictation)
              second = yield* secondHearing(dictation, steps, (sound) =>
                again(new Uint8Array(sound.buffer), clientKey),
              ).pipe(Scope.provide(scope));
            // Hex takes seconds to load, so it begins while the person speaks.
            if (second && hex.status) yield* hex.status.pipe(Effect.ignore, Effect.forkIn(scope));
            hexStream = yield* (
              dictation ? steppedHexLive(dictation, openHex, second) : openHex
            ).pipe(Scope.provide(scope));
            hexMode = true;
            yield* send({
              type: "ready",
              ...(trial && { trial: true as const }),
              mode: "hex-live",
              protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
              format: "pcm16le",
              maxFrameBytes: HEX_LIVE_MAX_STEP_BYTES,
              maxUnackedFrames: 1,
              maxRecordingSeconds: null,
              sessionId: hexStream.sessionId,
            });
            return;
          }
          if (!("options" in command)) return yield* fail("Invalid speech stream command.");
          if (yield* isHexActive) {
            return yield* fail(
              "Hex is selected as the speech engine on this environment. Use Hex live dictation or batch transcription.",
            );
          }
          const wire = {
            audioEncoding: command.audioEncoding,
            partialText: command.partialText,
          };
          const openStream = speech.startStream(command.options, wire);
          stream = yield* (
            dictation ? steppedStream(dictation, openStream, wire) : openStream
          ).pipe(Scope.provide(scope));
          yield* send({ type: "ready", ...(trial && { trial: true as const }) });
          return;
        }
        if (command.type === "cancel") {
          ended = true;
          if (hexStream) yield* hexStream.cancel;
          yield* writer.write(new Socket.CloseEvent(1000));
          return;
        }
        if (hexStream) {
          const reply = yield* hexStream.step(new Uint8Array(0), true);
          ended = true;
          yield* send({
            type: "finished",
            ...(trial && { cards: [...trial.cards(), ...(second ? [second.card()] : [])] }),
            text: reply.add,
            sessionId: reply.sessionId,
            seq: reply.seq,
            add: reply.add,
            ...(reply.unsaid && { unsaid: true as const }),
            ...(reply.reheard && { reheard: reply.reheard }),
          });
          yield* writer.write(new Socket.CloseEvent(1000));
          return;
        }
        if (!stream) return yield* fail("Start speech transcription before finishing.");
        const text = yield* stream.finish;
        ended = true;
        yield* send({ type: "finished", text, ...(trial && { cards: trial.cards() }) });
        yield* writer.write(new Socket.CloseEvent(1000));
      } else {
        if (trial) {
          remaining -= data.byteLength;
          if (remaining < 0 || data.byteLength % 2 || !data.byteLength)
            return yield* fail("Invalid dictation trial length.");
        }
        if (hexStream) {
          if (data.byteLength > HEX_LIVE_MAX_STEP_BYTES)
            return yield* fail("Speech audio chunk is too large.");
          const reply = yield* hexStream.step(data, false);
          yield* send({ type: "hex-update", ...reply, ...trace() });
          return;
        }
        if (data.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES)
          return yield* fail("Speech audio chunk is too large.");
        if (!stream) return yield* fail("Start speech transcription before sending audio.");
        const update = yield* stream.feed(data);
        yield* send({ type: "update", ...update, ...trace() });
      }
    }).pipe(
      Effect.catch((cause) =>
        Effect.logError("live transcription operation failed", { cause }).pipe(
          Effect.andThen(
            fail(
              isHexServiceError(cause)
                ? cause.message
                : "Live transcription failed. Please try recording again.",
            ),
          ),
        ),
      ),
    );
  };
  const reader = yield* socket.reader;
  // Silence only counts while every received frame has been answered.
  let unanswered = 0;
  const activity = yield* Queue.sliding<void>(1);
  const idle = Effect.gen(function* () {
    let silentPeriods = 0;
    while (true) {
      const timeout = hexMode ? HEX_LIVE_SOCKET_IDLE_TIMEOUT : SPEECH_SOCKET_IDLE_TIMEOUT;
      const heard = yield* Queue.take(activity).pipe(Effect.timeoutOption(timeout));
      if (Option.isNone(heard) && hexMode) {
        if (unanswered > 0) {
          yield* fail("Live transcription timed out waiting for the speech engine.").pipe(
            Effect.ignore,
          );
        }
        return;
      }
      if (Option.isSome(heard)) silentPeriods = 0;
      else if (unanswered === 0 || ++silentPeriods >= SPEECH_SOCKET_STALLED_PERIODS) return;
    }
  });
  const read = Effect.gen(function* () {
    const pending = yield* Queue.bounded<string | Uint8Array>(2);
    yield* Effect.forever(
      Queue.take(pending).pipe(
        Effect.flatMap(receive),
        Effect.andThen(() => {
          unanswered--;
          return Queue.offer(activity, undefined);
        }),
      ),
    ).pipe(Effect.forkScoped);
    while (true) {
      const frames = yield* reader.pull;
      unanswered += frames.length;
      // A command after the start ends the dictation, and it waits here behind sound in work.
      if (frames.some((frame) => typeof frame === "string")) stepped?.hurry();
      yield* Queue.offer(activity, undefined);
      yield* Effect.forEach(frames, (frame) => Queue.offer(pending, frame), {
        discard: true,
      });
    }
  });
  yield* Effect.raceFirst(read, idle).pipe(Effect.ignore);
});

export const speechStreamRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const speech = yield* SpeechService.SpeechService;
    const hex = Option.getOrUndefined(yield* Effect.serviceOption(HexService.HexService));
    const steps = Option.getOrUndefined(yield* Effect.serviceOption(SpeechSteps.SpeechSteps));
    const serverSettingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const isHexActive = Option.isSome(serverSettingsOption)
      ? serverSettingsOption.value.getSettings.pipe(
          Effect.map((settings) => settings.speechEngine === "hex"),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false);
    return HttpRouter.add(
      "GET",
      SPEECH_STREAM_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth
          .authenticateWebSocketUpgrade(request, "media")
          .pipe(Effect.result);
        if (session._tag === "Failure") return HttpServerResponse.empty({ status: 401 });
        if (!session.success.scopes.includes(AuthOrchestrationOperateScope))
          return HttpServerResponse.empty({ status: 403 });
        const socket = yield* request.upgrade;
        yield* runSpeechSocket(
          socket,
          speech,
          hex,
          session.success.sessionId,
          isHexActive,
          steps,
        ).pipe(Effect.scoped);
        return HttpServerResponse.empty();
      }),
    );
  }),
);
