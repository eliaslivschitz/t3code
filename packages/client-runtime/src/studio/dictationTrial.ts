import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import {
  SPEECH_STEPS_TRY_SECONDS,
  SpeechSteps,
  type SpeechStepCard,
  type SpeechStepActivity,
} from "@t3tools/contracts/speechSteps";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { DictationPerf } from "../voice-input/dictationPerf.ts";
import { REHEARING_CARD, withReheard } from "../voice-input/rehearing.ts";
import { getEnvironmentSpeechStreamUrl } from "../voice-input/environment.ts";
import { openHexLiveStream } from "../voice-input/hexStream.ts";
import type { LiveDraftUpdate } from "../voice-input/stepsPage.ts";
import { openSpeechStream } from "../voice-input/stream.ts";
import { first } from "./coreHandlers.ts";
import type { StudioDictationOps, StudioDictationTopics } from "./dictationProtocol.ts";
import { ensureConnected } from "./environments.ts";
import { StudioError, type OpHandlers, type TopicHandlers } from "./host.ts";

const key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const decode = Schema.decodeUnknownSync(Schema.Uint8ArrayFromBase64);
const join = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join(" ");

/** The watch owns the recognizer. Unmount, cancellation and loss of consent all close it. */
export const liveTrial: TopicHandlers<StudioDictationTopics>["voice.live"] = {
  local: true,
  offered: (host) => !!host.voice,
  input: Schema.Struct({ key, device: Schema.Boolean, steps: SpeechSteps }),
  watch(call, input, emit) {
    const { host, signal, environmentId, trial } = call;
    const voice = host.voice!;
    if (!trial || trial.current) throw new StudioError("conflict", "A trial is already running");
    const check = async () => {
      const { destination } = await voice.read();
      const allowed =
        destination &&
        destination !== "off" &&
        (input.device
          ? destination.kind === "device"
          : destination.kind === "environment" && destination.environmentId === environmentId);
      if (!allowed) throw new StudioError("forbidden", "The dictation destination changed");
      signal.throwIfAborted();
    };
    let consent = check();
    const unsubscribe = voice.onChanged(() => {
      consent = check();
      void consent.catch(emit.lose);
    });
    let committed = "",
      text = "",
      seq = 0;
    let cards: readonly SpeechStepCard[] = [];
    let perf: DictationPerf | undefined;
    let sure: readonly (number | null)[] | undefined;
    const onActivity = (
      activity: readonly SpeechStepActivity[],
      working?: readonly string[],
      now?: DictationPerf,
    ) =>
      emit({
        seq: ++seq,
        text,
        activity,
        ...(working && { working }),
        ...(now && { perf: now }),
      });
    const onUpdate = ({ add, tentative, reheard }: LiveDraftUpdate) => {
      committed = withReheard(join(committed, add), reheard);
      text = join(committed, tentative);
    };
    const open = async () => {
      await consent;
      const { steps } = input;
      const common = { signal, onError: emit.lose };
      if (input.device) {
        if (!voice.openTrial) throw new StudioError("unsupported", "No local dictation");
        const stream = voice.openTrial({ ...common, steps, onUpdate, onActivity });
        return {
          feed: stream.feedPcm16le,
          finish: async () => {
            const result = await stream.finish();
            cards = result.cards ?? [];
            perf = result.perf;
            sure = result.sure;
            return result.text;
          },
        };
      }
      await ensureConnected(host, environmentId, signal);
      const prepared = await first(
        call,
        host.session.preparedConnectionValueAtom(environmentId),
        Option.getOrNull,
      );
      const engine = await first(
        call,
        host.server.settingsValueAtom(environmentId),
        (value) => value?.speechEngine,
      );
      const url = await voice.run(getEnvironmentSpeechStreamUrl(prepared), signal);
      await consent;
      const options = {
        ...common,
        url,
        canSend: () => !signal.aborted,
        trial: {
          steps,
          onActivity,
          onCards: (value: readonly SpeechStepCard[]) => {
            cards = value;
          },
        },
      };
      if (engine === "hex") {
        const stream = openHexLiveStream({ ...options, onUpdate });
        return {
          feed: stream.feedPcm16le,
          finish: async () => {
            const final = await stream.finish();
            const said = withReheard(join(committed, final.add), final.reheard);
            // The computer tells that it heard the words again, and only here they are together.
            cards = cards.map((card) =>
              card.id === REHEARING_CARD && card.failed === undefined
                ? { ...card, text: said }
                : card,
            );
            return said;
          },
        };
      }
      const stream = openSpeechStream({
        ...options,
        options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        audioEncoding: "pcm16",
        onText: (update) => {
          text = join(update.committed, update.tentative);
        },
      });
      return {
        feed: stream.feedPcm16le,
        finish: stream.finish,
      };
    };
    const opened = open();
    void opened.catch(emit.lose);
    let remaining = SPEECH_STEPS_TRY_SECONDS * 32_000;
    let finishing = false;
    trial.current = {
      key: input.key,
      async feed(pcm) {
        if (finishing) throw new StudioError("conflict", "Trial already finishing");
        finishing = pcm === null;
        const stream = await opened;
        await consent;
        signal.throwIfAborted();
        if (pcm !== null) {
          const bytes = decode(pcm);
          remaining -= bytes.byteLength;
          if (remaining < 0 || bytes.byteLength % 2 || !bytes.byteLength)
            throw new StudioError("unsupported", "Invalid trial audio");
          stream.feed(bytes);
          return null;
        }
        const start = performance.now();
        const result = await stream.finish();
        return {
          text: result,
          cards,
          ms: Math.round(performance.now() - start),
          ...(perf && { perf }),
          ...(sure && { sure }),
        };
      },
    };
    return () => {
      unsubscribe();
      delete trial.current;
    };
  },
};

export const trialFrame: OpHandlers<StudioDictationOps>["voice.frame"] = {
  local: true,
  offered: (host) => !!host.voice,
  input: Schema.Struct({
    key,
    pcm: Schema.NullOr(Schema.String.check(Schema.isMaxLength(90_000))),
  }),
  async run({ trial }, input) {
    const current = trial?.current;
    if (!current || current.key !== input.key) throw new StudioError("unknown", "No active trial");
    return current.feed(input.pcm);
  },
};
