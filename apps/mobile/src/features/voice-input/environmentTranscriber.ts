import { translatableMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react-native";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechUpload } from "@t3tools/shared/speech";
import { cutQuietly } from "./cutQuietly";
import * as Schema from "effect/Schema";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export function createEnvironmentTranscriber(input: {
  readonly canSend: () => boolean;
  readonly prepare: (signal: AbortSignal) => Promise<string>;
  readonly readM4a?: ((path: string) => Promise<Uint8Array>) | undefined;
  readonly decode: (uri: string, fromMillis?: number) => Promise<Uint8Array>;
  readonly upload: (pcm: SpeechUpload, signal: AbortSignal) => Promise<string>;
}): VoiceTranscriber {
  function check(signal: AbortSignal) {
    throwIfVoiceTranscriptionAborted(signal);
    if (!input.canSend()) {
      throw new VoiceTranscriptionError({
        code: "cancelled",
        ...translatableMessage(msg("Your transcription choice changed.")),
      });
    }
  }
  return {
    async prepare({ signal }) {
      check(signal);
      let locale = "auto";
      const read = (signal: AbortSignal) =>
        input.prepare(signal).then((resolved) => {
          check(signal);
          locale = resolved;
        });
      let ready = read(signal);
      void ready.catch(() => {});
      const settle = async (signal: AbortSignal) => {
        await ready.catch(() => {
          check(signal);
          return (ready = read(signal));
        });
        check(signal);
      };
      const requireSound = (sound: Uint8Array, wholeSamples: boolean) => {
        if (sound.length && (!wholeSamples || sound.length % 2 === 0)) return;
        throw new VoiceTranscriptionError({
          code: "transcription-failed",
          ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
        });
      };
      return {
        get locale() {
          return locale;
        },
        async start(_uri, { signal }) {
          try {
            await ready;
          } catch (error) {
            check(signal);
            // Only a computer that cannot transcribe at all is worth stopping a recording for.
            if (isVoiceTranscriptionError(error) && error.code === "unavailable") throw error;
            ready = read(signal);
            void ready.catch(() => {});
          }
          return null;
        },
        async transcribe(uri, { signal, fromMillis }) {
          await settle(signal);
          const m4a = uri.endsWith(".m4a") && !fromMillis ? input.readM4a : undefined;
          const decoded = await (m4a ? m4a(uri) : input.decode(uri, fromMillis));
          check(signal);
          requireSound(decoded, !m4a);
          const text = await input.upload(m4a ? { m4a: decoded } : { s16le: decoded }, signal);
          check(signal);
          return text;
        },
        async transcribeParts(uri, { signal, cutsMillis }) {
          await settle(signal);
          const decoded = await input.decode(uri);
          check(signal);
          requireSound(decoded, true);
          const texts: string[] = [];
          for (const part of cutQuietly(decoded, cutsMillis)) {
            texts.push(part ? await input.upload({ s16le: part }, signal) : "");
            check(signal);
          }
          return texts;
        },
      };
    },
  };
}
