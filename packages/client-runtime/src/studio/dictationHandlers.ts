// oxlint-disable effecttsgo/global-timers -- A topic asks again while a model loads, outside any Effect fiber.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CLOUD_SPEECH_LABELS,
  EnvironmentDraftCorrectionRequest,
  SpeechCorrectionCue,
  SpeechPostProcessingPromptSettings,
} from "@t3tools/contracts/speech";
import { EnvironmentSpeechStepsTryRequest, SpeechSteps } from "@t3tools/contracts/speechSteps";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { acceptDraftEdits, replacementForRange } from "../voice-input/draftCorrection.ts";
import { AssistantPipeline } from "../voice-input/assistantPipeline.ts";
import {
  correctEnvironmentDraft,
  getEnvironmentHexStatus,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  trySpeechSteps,
} from "../voice-input/environment.ts";
import { applyChanges, assistantSnapshotKey } from "./changes.ts";
import { liveTrial, trialFrame } from "./dictationTrial.ts";
import { Changes, first, Paths, pick } from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import type {
  StudioDictationOps,
  StudioDictationTopics,
  StudioVoiceDevice,
  StudioVoiceStatus,
} from "./dictationProtocol.ts";
import {
  StudioError,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type StudioVoice,
  type TopicHandlers,
} from "./host.ts";

type Choice = Awaited<ReturnType<StudioVoice["read"]>>;
const hasVoice = (host: StudioHost) => host.voice !== undefined;
const decodeTry = Schema.decodeUnknownPromise(EnvironmentSpeechStepsTryRequest);
/** This device's own recognition takes no recording, so here there are always steps. */
const TryHere = Schema.Struct({ ...EnvironmentSpeechStepsTryRequest.fields, steps: SpeechSteps });
const decodeTryHere = Schema.decodeUnknownPromise(TryHere);
const connectionOf = ({ host, environmentId }: StudioCall) =>
  host.session.preparedConnectionValueAtom(environmentId);

const CHOICES = {
  "voice.correction": "correction",
  "voice.cleanup": "cleanup",
  "voice.cleanupPrompt": "cleanupPrompt",
  "voice.correctionCue": "correctionCue",
} as const;
const isPrompt = Schema.is(SpeechPostProcessingPromptSettings);
const isCue = Schema.is(SpeechCorrectionCue);
const isChoice = (path: string): path is keyof typeof CHOICES => Object.hasOwn(CHOICES, path);
const choicesOf = (choice: Choice, paths: readonly string[]): StudioValues =>
  Object.fromEntries(
    paths.map((path) => {
      if (!isChoice(path)) throw new StudioError("unsupported", `The studio has no ${path}`);
      return [path, choice[CHOICES[path]] ?? null];
    }),
  );

async function saveChoices(voice: StudioVoice, changes: readonly StudioChange[]) {
  const paths = changes.map(({ path }) => path),
    current = choicesOf(await voice.read(), paths),
    merged = applyChanges(current, changes);
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const next: {
    correction?: boolean;
    cleanup?: boolean;
    cleanupPrompt?: SpeechPostProcessingPromptSettings;
    correctionCue?: string;
  } = {};
  for (const path of paths.filter(isChoice)) {
    const value = merged.values[path],
      key = CHOICES[path];
    if (current[path] === null) throw new StudioError("unsupported", "This app does not do that");
    if (key === "cleanupPrompt" && isPrompt(value)) next.cleanupPrompt = value;
    else if (key === "correctionCue" && isCue(value)) next.correctionCue = value;
    else if ((key === "cleanup" || key === "correction") && typeof value === "boolean")
      next[key] = value;
    else throw new StudioError("unsupported", "Invalid dictation preference");
  }
  await voice.save!(next);
  return choicesOf(await voice.read(), paths);
}

/** Tells what this device chose, now and after every change of it. */
function followChoice(
  voice: StudioVoice,
  on: (choice: Choice) => void,
  lose: (e: unknown) => void,
) {
  let latest = 0;
  const again = () => {
      const mine = (latest += 1);
      void voice.read().then(
        (choice) => {
          if (mine === latest) on(choice);
        },
        (error: unknown) => {
          if (mine === latest) lose(error);
        },
      );
    },
    stop = voice.onChanged(again);
  again();
  return () => {
    latest = -1;
    stop();
  };
}

function deviceOf(
  host: StudioHost,
  { destination, terms: _, cleanupPrompt: _prompt, correctionCue: _cue, ...rest }: Choice,
): StudioVoiceDevice {
  const route = (part: Pick<StudioVoiceDevice, "route"> & Partial<StudioVoiceDevice>) => ({
      computer: null,
      computerLive: false,
      service: null,
      model: null,
      ...rest,
      ...part,
    }),
    isLive = (id: EnvironmentId) => {
      const config = host.registry.get(host.presentations.presentationsAtom).get(id)?.serverConfig;
      return (
        config?.environment.capabilities.hexVoice === true &&
        config.settings.speechEngine === "hex" &&
        config.settings.hexLive
      );
    };
  if (destination === null) return route({ route: "unset" });
  if (destination === "off") return route({ route: "off" });
  switch (destination.kind) {
    case "device":
      return route({ route: "device" });
    case "cloud":
      return route({
        route: "cloud",
        computer: destination.environmentId,
        service: CLOUD_SPEECH_LABELS[destination.provider],
        model: destination.provider === "openrouter" ? destination.model : null,
      });
    case "environment":
      return route({
        route: "computer",
        computer: destination.environmentId,
        computerLive: isLive(destination.environmentId),
      });
  }
}

/** The settings that change what a computer answers about itself. */
const BEHIND_STATUS = [
  "speechEngine",
  "hexModel",
  "hexOtherModel",
  "hexOtherModelEnabled",
  "hexLanguage",
  "speechModelId",
  "speechAcceleration",
  "speechSteps",
];
const AGAIN_MS = 2_000;

async function statusOf(call: StudioCall, voice: StudioVoice): Promise<StudioVoiceStatus> {
  const prepared = Option.getOrNull(call.host.registry.get(connectionOf(call)));
  if (prepared === null) return { hex: null, builtin: null, steps: null, failures: [] };
  // An older computer knows only some of these, and an answer that is missing is no failure here.
  const asked = <A>(answer: Promise<A>) => answer.catch(() => null),
    engine = call.host.registry.get(
      call.host.server.settingsValueAtom(call.environmentId),
    )?.speechEngine,
    [hex, status, list] = await Promise.all([
      asked(voice.run(getEnvironmentHexStatus(prepared), call.signal)),
      asked(voice.run(getEnvironmentSpeechStatus(prepared), call.signal)),
      asked(voice.run(getEnvironmentSpeechModels(prepared), call.signal)),
    ]);
  return {
    hex: hex && {
      phase: hex.phase,
      models: hex.models.map(({ id, languages }) => ({ id, languages })),
    },
    builtin: list && {
      // The computer answers for the engine that it uses, so with Hex this one stays unknown.
      supported: engine === "builtin" ? (status?.supported ?? null) : null,
      gpus: status?.supported ? status.gpuDevices.map(({ id, name }) => ({ id, name })) : [],
      models: list.models.map(({ id, name, state, downloaded, size }) => ({
        id,
        name,
        state,
        percent:
          downloaded === undefined || size <= 0
            ? null
            : Math.min(100, Math.floor((100 * downloaded) / size)),
      })),
    },
    steps: status?.steps ?? null,
    failures: status?.stepFailures ?? [],
  };
}
/** Whether something there will be different in a moment, with nobody touching a setting. */
const isMoving = ({ hex, builtin, failures }: StudioVoiceStatus) =>
  (hex !== null && ["starting", "downloading", "loading"].includes(hex.phase)) ||
  failures.some((f) => f.downloading) ||
  builtin?.models.some((m) => m.state === "downloading" || m.state === "verifying") === true;

export const dictationOps: OpHandlers<StudioDictationOps> = {
  "dictation.menu": {
    local: true,
    offered: (host) => !!host.configureDictation && !!host.localCanvases,
    input: Schema.Struct({
      id: Schema.String,
      action: Schema.Literals(["list", "enable", "disable", "default"]),
    }),
    run: ({ host }, input) => host.configureDictation!(host, input),
  },
  "assistant.menu": {
    local: true,
    offered: (host) => !!host.assistantPipelines,
    input: Schema.Struct({
      id: Schema.String,
      action: Schema.Literals(["list", "enable", "disable", "default"]),
      pipeline: Schema.optionalKey(AssistantPipeline),
    }),
    run: async ({ host }, { id, action, pipeline }) => {
      const store = host.assistantPipelines!;
      if (action === "disable") store.offer(id, null);
      if (action === "enable" || action === "default") {
        if (!pipeline || pipeline.id !== id)
          throw new StudioError("unsupported", "Missing assistant pipeline");
        store.offer(id, pipeline);
        if (action === "default") store.select(pipeline);
      }
      return store.options().map((item) => item.id);
    },
  },
  "assistant.select": {
    local: true,
    offered: (host) => !!host.assistantPipelines,
    input: Schema.NullOr(AssistantPipeline),
    run: async ({ host }, pipeline) => {
      host.assistantPipelines!.select(pipeline);
      return null;
    },
  },
  "voice.frame": trialFrame,
  "voice.try": {
    offered: hasVoice,
    input: Schema.Struct({ text: EnvironmentDraftCorrectionRequest.fields.span }),
    run: async (call, { text }) => {
      const voice = call.host.voice!,
        { correction, terms = [] } = await voice.read();
      // The words go to a model, and only the person at this device can agree to that.
      if (!correction) throw new StudioError("forbidden", "Dictation fixes are off on this device");
      const prepared = await first(call, connectionOf(call), Option.getOrNull),
        { edits, decision } = await voice.run(
          correctEnvironmentDraft(
            prepared,
            { span: text, before: "", after: "", terms, explain: true },
            () => !call.signal.aborted,
          ),
          call.signal,
        ),
        range = { start: 0, end: text.length },
        accepted = acceptDraftEdits({ text, range, edits, terms });
      return {
        text: replacementForRange(text, range, accepted) ?? text,
        edits: accepted.map(({ start, end, replacement }) => ({
          old: text.slice(start, end),
          new: replacement,
        })),
        asked: edits.length,
        ...(decision && { decision }),
      };
    },
  },
  "voice.hear": {
    offered: hasVoice,
    input: Schema.toEncoded(EnvironmentSpeechStepsTryRequest),
    run: async (call, input) => {
      const voice = call.host.voice!,
        { destination } = await voice.read(),
        chosen =
          destination !== null &&
          destination !== "off" &&
          destination.kind !== "device" &&
          destination.environmentId === call.environmentId;
      if (!chosen) throw new StudioError("forbidden", "This device does not send its sound there");
      const payload = await decodeTry(input),
        prepared = await first(call, connectionOf(call), Option.getOrNull);
      return voice.run(
        trySpeechSteps(prepared, payload, () => !call.signal.aborted),
        call.signal,
      );
    },
  },
  "voice.hear.device": {
    local: true,
    offered: (host) => host.voice?.hear !== undefined,
    input: Schema.toEncoded(TryHere),
    run: async ({ host, signal }, input) => {
      const { destination } = await host.voice!.read();
      if (destination === null || destination === "off" || destination.kind !== "device")
        throw new StudioError("forbidden", "Dictation does not stay on this device");
      return host.voice!.hear!(await decodeTryHere(input), signal);
    },
  },
  "voice.save": {
    local: true,
    offered: (host) => host.voice?.save !== undefined,
    input: Changes,
    run: ({ host }, { changes }) => saveChoices(host.voice!, changes),
  },
};

const voicePreferences: TopicHandlers<StudioDictationTopics>["voice"] = {
  local: true,
  offered: (host) => host.voice?.save !== undefined,
  input: Paths,
  watch: ({ host }, { paths }, emit) => {
    if (!paths.every(isChoice))
      throw new StudioError("unsupported", "The studio has no such choice");
    return followChoice(host.voice!, (choice) => emit(choicesOf(choice, paths)), emit.lose);
  },
};

export const dictationTopics: TopicHandlers<StudioDictationTopics> = {
  "assistant.active": {
    local: true,
    offered: (host) => !!host.assistantPipelines,
    input: Schema.Null,
    watch: ({ host }, _input, emit) => {
      const store = host.assistantPipelines!;
      const tell = () => {
        let current;
        try {
          current = store.current();
        } catch {
          // A broken snapshot still needs a way to clear or replace it.
          return emit({ id: "", name: "" });
        }
        emit(
          current && {
            id: current.id,
            name: current.name,
            snapshot: assistantSnapshotKey(current),
          },
        );
      };
      tell();
      return store.subscribe(tell);
    },
  },
  "voice.live": liveTrial,
  voice: voicePreferences,
  "voice.preferences": voicePreferences,
  "voice.device": {
    local: true,
    offered: hasVoice,
    input: Schema.Null,
    watch: ({ host }, _input, emit) => {
      let choice: Choice | undefined;
      const tell = () => {
          if (choice) emit(deviceOf(host, choice));
        },
        stops = [
          followChoice(
            host.voice!,
            (next) => {
              choice = next;
              tell();
            },
            emit.lose,
          ),
          host.registry.subscribe(host.presentations.presentationsAtom, tell),
        ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  },
  "voice.status": {
    offered: hasVoice,
    input: Schema.Null,
    watch: (call, _input, emit) => {
      const { host, environmentId } = call,
        voice = host.voice!,
        behind = () =>
          JSON.stringify(
            pick(host.registry.get(host.server.settingsValueAtom(environmentId)), BEHIND_STATUS),
          );
      let latest = 0,
        timer: ReturnType<typeof setTimeout> | undefined,
        asked: string | undefined;
      const ask = async () => {
          clearTimeout(timer);
          const mine = (latest += 1),
            status = await statusOf(call, voice);
          if (mine !== latest) return;
          emit(status);
          if (isMoving(status)) timer = setTimeout(() => void ask(), AGAIN_MS);
        },
        stops = [
          host.registry.subscribe(connectionOf(call), () => void ask(), { immediate: true }),
          host.registry.subscribe(
            host.server.settingsValueAtom(environmentId),
            () => {
              const next = behind();
              if (asked !== undefined && asked !== next) void ask();
              asked = next;
            },
            { immediate: true },
          ),
        ];
      return () => {
        latest = -1;
        clearTimeout(timer);
        for (const stop of stops) stop();
      };
    },
  },
};
