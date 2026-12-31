import { translatableMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react-native";

import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VoiceTranscriptionDestination } from "@t3tools/contracts/settings";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import {
  entersAtOnce,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  prewarmEnvironmentSpeech,
  transcribeEnvironmentPcm,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { voiceM4aMode, effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { requireOptionalNativeModule } from "expo";
import { File } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { createEnvironmentTranscriber } from "./environmentTranscriber";
import { hasNativeHexPcmRecorder } from "../../native/hexPcmRecorder";
import { readVoiceGrant, writeVoiceGrant, type VoiceGrant } from "./voiceGrantStorage";

const storedGrant = Atom.make(Effect.promise(readVoiceGrant)).pipe(Atom.keepAlive);
const choice = Atom.make<VoiceGrant | null | undefined>(undefined).pipe(Atom.keepAlive);
export const voiceGrantLoadedAtom = Atom.make(
  (get) => get(choice) !== undefined || AsyncResult.isSuccess(get(storedGrant)),
);

export const voiceGrantAtom = Atom.make((get) => {
  const chosen = get(choice);
  if (chosen !== undefined) return chosen;
  return AsyncResult.getOrElse(get(storedGrant), () => null);
});

export function chooseVoiceDestination(environmentId: EnvironmentId | null) {
  // A failed change must not leave the old destination armed in this session.
  appAtomRegistry.set(choice, null);
  const destination: VoiceTranscriptionDestination | null =
    environmentId === null ? null : { kind: "environment", environmentId };
  const grant: VoiceGrant | null = destination && { id: uuidv4(), destination };
  writeVoiceGrant(grant);
  appAtomRegistry.set(choice, grant);
}

const native = requireOptionalNativeModule<{
  decodeRecording?: (uri: string) => Promise<Uint8Array>;
  decodeRecordingFrom?: (uri: string, fromMillis: number) => Promise<Uint8Array>;
}>("T3VoiceTranscription");
export const hasEnvironmentVoiceCapture = typeof native?.decodeRecording === "function";

export function decodeRecording(uri: string, fromMillis = 0) {
  if (!native?.decodeRecording)
    throw new VoiceTranscriptionError({
      code: "unavailable",
      ...translatableMessage(msg("Update T3 Code to transcribe on an environment.")),
    });
  return fromMillis > 0 && native.decodeRecordingFrom
    ? native.decodeRecordingFrom(uri, fromMillis)
    : native.decodeRecording(uri);
}

const voiceConnections = (capture: boolean) =>
  Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const environment = get(environmentPresentations.presentationAtom(id));
      const capabilities = environment?.serverConfig?.environment.capabilities;
      if (
        (capture &&
          (!hasEnvironmentVoiceCapture ||
            !(capabilities?.voiceTranscription || capabilities?.hexVoice))) ||
        environment?.connection.phase !== "connected" ||
        !sessionHasScope(
          get(environmentSession.sessionStateAtom(id)),
          AuthOrchestrationOperateScope,
        )
      )
        return null;
      return Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(id)));
    }),
  );
export const voiceConnectionAtom = voiceConnections(true);
/** A computer that can work on words, also one that cannot hear. */
export const wordsConnectionAtom = voiceConnections(false);

// React Native's XMLHttpRequest fetch follows redirects. Expo's native transport honors redirect: "error".
export function runSpeech<A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  signal?: AbortSignal,
  canSend: () => boolean = () => true,
) {
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        effect.pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (url, options) => {
            if (signal?.aborted || !canSend())
              throw new VoiceTranscriptionError({
                code: "cancelled",
                ...translatableMessage(msg("Your transcription choice changed.")),
              });
            return expoFetch(url, { ...options, redirect: "error" });
          }),
          Effect.provide(context),
        ),
      ),
    ),
    { signal },
  );
}

/** The granted environment's connection while it can load a local speech model. */
export const voicePrewarmConnectionAtom = Atom.make((get) => {
  const grant = get(voiceGrantAtom);
  return grant?.destination.kind === "environment"
    ? get(voiceConnectionAtom(grant.destination.environmentId))
    : null;
});

/** Loads the granted environment's model while a composer's mic is on screen. */
export function prewarmVoiceDestination(prepared: PreparedConnection, canStart: () => boolean) {
  prewarmEnvironmentSpeech(
    prepared,
    (effect) => runSpeech(effect),
    () => canStart() && appAtomRegistry.get(voicePrewarmConnectionAtom) === prepared,
  );
}

const RECONNECT_LIMIT_MS = 20_000;

/** The connection to the chosen computer as it is now, which can be newer than the dictation. */
function currentConnection(
  registry: AtomRegistry.AtomRegistry,
  id: EnvironmentId,
  signal: AbortSignal,
) {
  const atom = voiceConnectionAtom(id);
  const connected = registry.get(atom);
  if (connected) return Promise.resolve(connected);
  return new Promise<PreparedConnection>((resolve, reject) => {
    const settle = (next: PreparedConnection | null) => {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", stop);
      if (next) resolve(next);
      else
        reject(
          new VoiceTranscriptionError({
            code: "transcription-failed",
            ...translatableMessage(
              msg("The computer that transcribes is not connected. Your recording is saved."),
            ),
          }),
        );
    };
    const stop = () => settle(null);
    const timer = setTimeout(stop, RECONNECT_LIMIT_MS);
    const unsubscribe = registry.subscribe(atom, (next) => {
      if (next) settle(next);
    });
    signal.addEventListener("abort", stop, { once: true });
  });
}

function environmentTranscriber(
  prepared: PreparedConnection,
  connection: (signal: AbortSignal) => Promise<PreparedConnection>,
  canSend: () => boolean,
) {
  const useM4a = voiceM4aMode(prepared.descriptor?.capabilities) === "decode";
  return createEnvironmentTranscriber({
    canSend,
    prepare: async (signal) => {
      const status = await runSpeech(
        getEnvironmentSpeechStatus(await connection(signal)),
        signal,
        canSend,
      );
      if (!status.supported)
        throw new VoiceTranscriptionError({ code: "unavailable", message: status.reason });
      if (status.state === "missing-model")
        throw new VoiceTranscriptionError({
          code: "unavailable",
          ...translatableMessage(
            msg(
              "Install a transcription model for this environment in Settings → Voice, then try again.",
            ),
          ),
        });
      return status.languages
        ? effectiveSpeechLanguage(
            {
              languages: status.languages,
              supportsLanguageDetection: status.supportsLanguageDetection ?? false,
            },
            "auto",
          )
        : "auto";
    },
    readM4a: useM4a ? (uri) => new File(uri).bytes() : undefined,
    decode: decodeRecording,
    upload: async (pcm, signal) =>
      (
        await runSpeech(
          transcribeEnvironmentPcm(
            await connection(signal),
            pcm,
            DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            canSend,
          ),
          signal,
          canSend,
        )
      ).text,
  });
}

const speechAtom = <A, E>(
  id: EnvironmentId,
  read: (prepared: PreparedConnection) => Effect.Effect<A, E, HttpClient.HttpClient>,
) =>
  Atom.make((get) => {
    const prepared = get(voiceConnectionAtom(id));
    return prepared
      ? Effect.tryPromise({
          try: (signal) => runSpeech(read(prepared), signal),
          catch: (cause) =>
            new VoiceTranscriptionError({
              code: "unavailable",
              message: cause instanceof Error ? cause.message : String(cause),
            }),
        })
      : Effect.succeed(null);
  });

export const voiceSpeechStatusAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, getEnvironmentSpeechStatus),
);
export const voiceSpeechModelsAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, (prepared) => getEnvironmentSpeechModels(prepared)),
);
// Fetched once for the model sheet; download progress polls the lighter list above.
export const voiceSpeechBenchmarksAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, (prepared) => getEnvironmentSpeechModels(prepared, true)),
);

// null selects on-device; a grant with no usable transcriber must never fall back.
export const voiceRouteAtom = Atom.make((get) => {
  const grant = get(voiceGrantAtom);
  if (!grant) return null;
  if (grant.destination.kind === "cloud") return { transcriber: null };
  const { environmentId } = grant.destination;
  const connection = get(voiceConnectionAtom(environmentId));
  const registry = get.registry;
  return {
    transcriber:
      connection &&
      environmentTranscriber(
        connection,
        (signal) => currentConnection(registry, environmentId, signal),
        // The consent names a computer. It stays when the connection to that computer is replaced.
        () => registry.get(voiceGrantAtom) === grant,
      ),
  };
});

/** Active when the chosen environment supports Hex Live and native Android PCM capture is available. */
export const voiceHexLiveRouteAtom = Atom.make((get) => {
  if (!hasNativeHexPcmRecorder()) return null;
  const grant = get(voiceGrantAtom);
  if (!grant || grant.destination.kind !== "environment") return null;
  const id = grant.destination.environmentId;
  const environment = get(environmentPresentations.presentationAtom(id));
  if (
    environment?.connection.phase !== "connected" ||
    environment.serverConfig?.environment.capabilities.hexVoice !== true ||
    environment.serverConfig.settings.speechEngine !== "hex" ||
    environment.serverConfig.settings.hexLive !== true
  ) {
    return null;
  }
  const connection = get(voiceConnectionAtom(id));
  if (!connection) return null;
  const registry = get.registry;
  return {
    environmentId: id,
    prepared: connection,
    grant,
    atOnce: entersAtOnce(environment.serverConfig.settings.speechSteps),
    canSend: () => registry.get(voiceGrantAtom) === grant,
    reconnect: () => registry.get(voiceConnectionAtom(id)),
  };
});
