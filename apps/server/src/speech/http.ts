import { decodeSpeechPcmRequest } from "@t3tools/shared/speech";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  type EnvironmentHexStatus,
  type EnvironmentSpeechModels,
  EnvironmentVoiceBodyLimit,
  requiredScopesForServerSettingsPatch,
  SPEECH_MAX_OPTIONS_BYTES,
  TextGenerationError,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SpeechDraftCorrection from "./draftCorrection.ts";
import * as SpeechPostProcessing from "./postProcessing.ts";
import { mintGeminiLiveToken, listGeminiLiveVoices } from "./geminiLive.ts";
import * as LiveThreadAsk from "./liveThreadAsk.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as HexService from "./hex/HexService.ts";
import * as SpeechService from "./SpeechService.ts";

const MAX_TRANSCRIBE_BODY_BYTES = SpeechService.MAX_SPEECH_BYTES + SPEECH_MAX_OPTIONS_BYTES + 4;
const parseAudio = Option.liftThrowable(decodeSpeechPcmRequest);
const isTextGenerationError = Schema.is(TextGenerationError);

const bodyLimit = Layer.succeed(EnvironmentVoiceBodyLimit, (effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (Number(request.headers["content-length"]) > MAX_TRANSCRIBE_BODY_BYTES)
      return yield* failEnvironmentInvalidRequest("invalid_audio");
    return yield* effect.pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.bytes(MAX_TRANSCRIBE_BODY_BYTES),
      ),
    );
  }),
);

const mapSpeechError = <A, R>(effect: Effect.Effect<A, SpeechService.SpeechError, R>) =>
  effect.pipe(
    Effect.catchTags({
      SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
      SpeechUnsupportedPlatformError: () => failEnvironmentInvalidRequest("speech_unavailable"),
      SpeechBusyError: () => failEnvironmentInvalidRequest("speech_busy"),
      SpeechDownloadCancelledError: () => failEnvironmentInvalidRequest("speech_busy"),
      SpeechModelNotFoundError: () => failEnvironmentInvalidRequest("invalid_command"),
      SpeechOperationError: (error) => failEnvironmentInternal("internal_error", error),
    }),
  );

// A linked model's origin is a path on this machine; only filesystem readers may see it.
// Untraced: it runs inside each handler's own span.
const withoutHostPaths = Effect.fnUntraced(function* <Fields extends EnvironmentSpeechModels>({
  models,
  ...fields
}: Fields) {
  const session = yield* EnvironmentAuthenticatedPrincipal;
  return {
    ...fields,
    models: session.scopes.has(AuthFilesystemReadScope)
      ? models
      : models.map(({ linkedFrom: _, ...model }) => model),
  };
});

const withoutHexHostPaths = Effect.fnUntraced(function* (status: EnvironmentHexStatus) {
  const session = yield* EnvironmentAuthenticatedPrincipal;
  if (session.scopes.has(AuthFilesystemReadScope)) return status;
  const { resolvedPath: _resolved, ...rest } = status;
  const { hexPath: _path, ...restSettings } = rest.settings;
  return { ...rest, settings: restSettings };
});

export const speechHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "voice",
  Effect.fnUntraced(function* (handlers) {
    const speech = yield* SpeechService.SpeechService;
    const cloud = yield* CloudSpeech.CloudSpeech;
    const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
    const draftCorrection = yield* SpeechDraftCorrection.SpeechDraftCorrection;
    const hexOption = yield* Effect.serviceOption(HexService.HexService);
    const serverSettingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const readSpeechEngine = () =>
      Option.isSome(serverSettingsOption)
        ? serverSettingsOption.value.getSettings.pipe(
            Effect.map((settings) => settings.speechEngine),
            Effect.orElseSucceed(() => "builtin" as const),
          )
        : Effect.succeed("builtin" as const);
    const guard = Effect.fnUntraced(function* (
      endpoint: string,
      scope: AuthEnvironmentScope = AuthOrchestrationOperateScope,
    ) {
      yield* annotateEnvironmentRequest(endpoint);
      yield* requireEnvironmentScope(scope);
    });
    const voices = yield* Effect.cachedWithTTL(listGeminiLiveVoices(), (exit) =>
      Exit.isSuccess(exit) ? "1 hour" : 0,
    );
    const threadAsk = yield* LiveThreadAsk.LiveThreadAsk;
    return handlers
      .handle(
        "geminiLiveVoices",
        Effect.fn("environment.voice.geminiLiveVoices")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* voices.pipe(Effect.catch(() => failEnvironmentInternal("internal_error")));
        }),
      )
      .handle(
        "geminiLiveToken",
        Effect.fn("environment.voice.geminiLiveToken")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* mintGeminiLiveToken(
            args.query.threadMessage === "1",
            args.query.threadSearch === "1",
          ).pipe(Effect.catch(() => failEnvironmentInternal("internal_error")));
        }),
      )
      .handle(
        "askThread",
        Effect.fn("environment.voice.askThread")(function* (args) {
          yield* guard(args.endpoint.name);
          yield* Effect.annotateCurrentSpan({ threadId: args.payload.threadId });
          return yield* threadAsk.answer(args.payload).pipe(
            Effect.map((answer) => ({ answer })),
            Effect.catchTags({
              LiveThreadAskNotFoundError: () =>
                Effect.succeed({ answer: "The thread was not found." }),
              LiveThreadAskError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
        }),
      )
      .handle(
        "openaiRealtimeToken",
        Effect.fn("environment.voice.openaiRealtimeToken")(function* (args) {
          yield* guard(args.endpoint.name);
          const token = yield* cloud
            .mintRealtimeToken()
            .pipe(Effect.catch(() => failEnvironmentInternal("internal_error")));
          // ask_thread answers with the Gemini key, so an OpenAI-only server must not offer it.
          const gemini = yield* Config.Redacted("GEMINI_API_KEY").pipe(Effect.option);
          return { token, threadSearch: args.query.threadSearch === "1" && Option.isSome(gemini) };
        }),
      )
      .handle(
        "cloudKeys",
        Effect.fn("environment.voice.cloudKeys")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* cloud.configured.pipe(
            Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
          );
        }),
      )
      .handle(
        "setCloudKey",
        Effect.fn("environment.voice.setCloudKey")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          // The key is a setting, so saving it needs what the same settings patch would.
          const { key } = args.payload;
          const value = key === null || Redacted.isRedacted(key) ? "" : key;
          for (const scope of requiredScopesForServerSettingsPatch({
            cloudSpeechCredentials: { [args.params.provider]: value },
          })) {
            yield* requireEnvironmentScope(scope);
          }
          yield* cloud
            .setKey(args.params.provider, args.payload.key)
            .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
        }),
      )
      .handle(
        "cloudModels",
        Effect.fn("environment.voice.cloudModels")(function* (args) {
          yield* guard(args.endpoint.name);
          return { models: yield* cloud.models };
        }),
      )
      .handle(
        "transcribeCloud",
        Effect.fn("environment.voice.transcribeCloud")(function* (args) {
          yield* guard(args.endpoint.name);
          const decoded = parseAudio(args.payload);
          if (Option.isNone(decoded)) return yield* failEnvironmentInvalidRequest("invalid_audio");
          const text = yield* cloud
            .transcribe(
              args.params.provider,
              decoded.value.pcm,
              decoded.value.options,
              args.query.model,
            )
            .pipe(
              Effect.catchTags({
                ServerSettingsError: (error) => failEnvironmentInternal("internal_error", error),
                SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
              }),
            );
          return { text };
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.voice.status")(function* (args) {
          yield* guard(args.endpoint.name);
          const engine = yield* readSpeechEngine();
          if (engine === "hex" && Option.isSome(hexOption)) {
            const hexStatus = yield* hexOption.value.status.pipe(
              Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
            );
            if (
              !hexStatus.available ||
              hexStatus.phase === "failed" ||
              hexStatus.phase === "unavailable"
            ) {
              return { supported: false as const, reason: hexStatus.message };
            }
            const languages = [...new Set(hexStatus.models.flatMap((model) => model.languages))];
            return {
              supported: true as const,
              state: "ready" as const,
              engine: "hex" as const,
              hexLive: hexStatus.settings.hexLive,
              modelId: hexStatus.settings.hexModel,
              model: "Hex",
              size: 0,
              // Legacy builtin streaming (/ws/voice without mode:"hex-live") is disabled when Hex is active;
              // live Hex composers read engine === "hex" && hexLive directly, while non-live fields use Hex batch.
              supportsStreaming: false,
              supportsBufferedStreaming: false,
              supportsModelLinking: false,
              supportsTranslation: false,
              languages: languages.length > 0 ? languages : ["he", "en"],
              supportsLanguageDetection: hexStatus.settings.hexLanguage === "auto",
              acceleration: "auto" as const,
              benchmarkTier: "accelerated" as const,
              modelUnloadTimeout: "never" as const,
              gpuDevices: [],
            };
          }
          const builtin = yield* speech.status.pipe(mapSpeechError);
          return builtin.supported ? { ...builtin, engine: "builtin" as const } : builtin;
        }),
      )
      .handle(
        "hexStatus",
        Effect.fn("environment.voice.hexStatus")(function* (args) {
          yield* guard(args.endpoint.name);
          if (Option.isNone(hexOption)) {
            return yield* failEnvironmentInternal(
              "internal_error",
              new Error("Hex service is not available."),
            );
          }
          return yield* hexOption.value.status.pipe(
            Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
            Effect.flatMap(withoutHexHostPaths),
          );
        }),
      )
      .handle(
        "prepareModel",
        Effect.fn("environment.voice.prepareModel")(function* (args) {
          yield* guard(args.endpoint.name);
          yield* speech.prepareModel.pipe(mapSpeechError);
        }),
      )
      .handle(
        "models",
        Effect.fn("environment.voice.models")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* speech
            .models(args.query.benchmarks === "1")
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "downloadModel",
        Effect.fn("environment.voice.downloadModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          return yield* speech
            .downloadModel(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "selectModel",
        Effect.fn("environment.voice.selectModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          return yield* speech
            .selectModel(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "cancelModelDownload",
        Effect.fn("environment.voice.cancelModelDownload")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          return yield* speech
            .cancelDownload(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "removeModel",
        Effect.fn("environment.voice.removeModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          return yield* speech
            .removeModel(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "linkModels",
        Effect.fn("environment.voice.linkModels")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          // The request names a path on this machine and the result reveals what is there.
          yield* requireEnvironmentScope(AuthFilesystemReadScope);
          return yield* speech.linkModels(args.payload.path).pipe(mapSpeechError);
        }),
      )
      .handle(
        "updateAcceleration",
        Effect.fn("environment.voice.updateAcceleration")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          return yield* speech.updateAcceleration(args.payload.acceleration).pipe(mapSpeechError);
        }),
      )
      .handle(
        "updateModelUnloadTimeout",
        Effect.fn("environment.voice.updateModelUnloadTimeout")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          return yield* speech.updateModelUnloadTimeout(args.payload.timeout).pipe(mapSpeechError);
        }),
      )
      .handle(
        "transcribe",
        Effect.fn("environment.voice.transcribe")(function* (args) {
          yield* guard(args.endpoint.name);
          const decoded = parseAudio(args.payload);
          if (Option.isNone(decoded)) return yield* failEnvironmentInvalidRequest("invalid_audio");
          const engine = yield* readSpeechEngine();
          if (engine === "hex" && Option.isSome(hexOption)) {
            const principal = yield* EnvironmentAuthenticatedPrincipal;
            const text = yield* hexOption.value
              .transcribeFloat32Pcm(decoded.value.pcm, principal.sessionId)
              .pipe(
                Effect.catchTags({
                  SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
                  HexServiceError: (error) =>
                    failEnvironmentInternal("internal_error", error, error.message),
                }),
              );
            return { text };
          }
          const text = yield* speech
            .transcribe(decoded.value.pcm, decoded.value.options)
            .pipe(mapSpeechError);
          return { text };
        }),
      )
      .handle(
        "correctDraft",
        Effect.fn("environment.voice.correctDraft")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* draftCorrection
            .correct(args.payload)
            .pipe(
              Effect.catch((error) =>
                failEnvironmentInternal(
                  "internal_error",
                  error,
                  isTextGenerationError(error.cause) ? error.cause.detail : undefined,
                ),
              ),
            );
        }),
      )
      .handle(
        "postProcess",
        Effect.fn("environment.voice.postProcess")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* postProcessing
            .process(args.payload)
            .pipe(
              Effect.catch((error) =>
                failEnvironmentInternal(
                  "internal_error",
                  error,
                  isTextGenerationError(error.cause) ? error.cause.detail : undefined,
                ),
              ),
            );
        }),
      );
  }),
).pipe(
  Layer.provide(bodyLimit),
  Layer.provide(SpeechPostProcessing.layer),
  Layer.provide(SpeechDraftCorrection.layer),
);
