// oxlint-disable effecttsgo/global-timers -- A topic asks again while a model loads, outside any Effect fiber.
import {
  CLOUD_SPEECH_LABELS,
  EnvironmentDraftCorrectionRequest,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { acceptDraftEdits, replacementForRange } from "../voice-input/draftCorrection.ts";
import {
  correctEnvironmentDraft,
  getEnvironmentHexStatus,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
} from "../voice-input/environment.ts";
import { first, pick } from "./coreHandlers.ts";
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
const connectionOf = ({ host, environmentId }: StudioCall) =>
  host.session.preparedConnectionValueAtom(environmentId);

function deviceOf(host: StudioHost, { destination, terms: _, ...rest }: Choice): StudioVoiceDevice {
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
];
const AGAIN_MS = 2_000;

async function statusOf(call: StudioCall, voice: StudioVoice): Promise<StudioVoiceStatus> {
  const prepared = Option.getOrNull(call.host.registry.get(connectionOf(call)));
  if (prepared === null) return { hex: null, builtin: null };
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
  };
}
/** Whether something there will be different in a moment, with nobody touching a setting. */
const isMoving = ({ hex, builtin }: StudioVoiceStatus) =>
  (hex !== null && ["starting", "downloading", "loading"].includes(hex.phase)) ||
  builtin?.models.some((m) => m.state === "downloading" || m.state === "verifying") === true;

export const dictationOps: OpHandlers<StudioDictationOps> = {
  "voice.try": {
    offered: hasVoice,
    input: Schema.Struct({ text: EnvironmentDraftCorrectionRequest.fields.span }),
    run: async (call, { text }) => {
      const voice = call.host.voice!,
        { correction, terms = [] } = await voice.read();
      // The words go to a model, and only the person at this device can agree to that.
      if (!correction) throw new StudioError("forbidden", "Dictation fixes are off on this device");
      const prepared = await first(call, connectionOf(call), Option.getOrNull),
        { edits } = await voice.run(
          correctEnvironmentDraft(
            prepared,
            { span: text, before: "", after: "", terms },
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
      };
    },
  },
};

export const dictationTopics: TopicHandlers<StudioDictationTopics> = {
  "voice.device": {
    local: true,
    offered: hasVoice,
    input: Schema.Null,
    watch: ({ host }, _input, emit) => {
      const voice = host.voice!;
      let choice: Choice | undefined,
        latest = 0;
      const tell = () => {
          if (choice) emit(deviceOf(host, choice));
        },
        again = () => {
          const mine = (latest += 1);
          void voice.read().then(
            (next) => {
              if (mine !== latest) return;
              choice = next;
              tell();
            },
            (error) => {
              if (mine === latest) emit.lose(error);
            },
          );
        },
        stops = [
          voice.onChanged(again),
          host.registry.subscribe(host.presentations.presentationsAtom, tell),
        ];
      again();
      return () => {
        latest = -1;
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
