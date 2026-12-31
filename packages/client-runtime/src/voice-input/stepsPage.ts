import type {
  SpeechStepCard,
  SpeechSteps,
  SpeechStepActivity,
} from "@t3tools/contracts/speechSteps";
import type { SpeechReheard } from "@t3tools/contracts/speech";
import type { DictationPerf } from "./dictationPerf.ts";
import { MAX_PREVIEW_BYTES } from "./drawnSteps.ts";
import { decodeBase64Bytes } from "./livePcm.ts";
import { openRehearing, rehearingOf, withReheard } from "./rehearing.ts";
import { msg } from "gt-i18n";

import { translatableError } from "../errors/translatable.ts";
import type { HexLiveFinishResult, HexLiveUpdate } from "./hexStream.ts";

/**
 * What an app and its hidden dictation page say to each other. The page
 * (`packages/sound-studio/src/dictation-page.ts`) runs the models of the drawn steps; the app has
 * the microphone, the draft and the way to the user's computers.
 */
export type ToStepsPage =
  | {
      readonly op: "open";
      readonly key: string;
      readonly steps: SpeechSteps;
      readonly previewAudio?: true;
      readonly assistant?: "audio" | "text";
      readonly stopOnQuiet?: boolean;
      /** The way is only tried: `finished` tells what each card did. */
      readonly tried?: true;
      /** The app has a computer to hear the words again, if the way asks for that. */
      readonly rehears?: true;
    }
  /** 16 kHz PCM16LE as base64. */
  | { readonly op: "sound"; readonly key: string; readonly pcm: string }
  | { readonly op: "accepted"; readonly key: string }
  | { readonly op: "finish"; readonly key: string }
  | { readonly op: "close"; readonly key: string }
  | {
      readonly op: "rewritten";
      readonly ask: number;
      readonly text?: string;
      readonly error?: string;
    };
export type StepsPageProblem = {
  readonly id: string;
  readonly type: string;
  readonly message: string;
};
/** Words that `add` told, with their sound as base64 of 16 kHz PCM16LE. */
export type StepsPageStretch = { readonly was: string; readonly pcm: string };
export type StepsPageRewrite = {
  readonly text: string;
  /** What the step asks of its model. */
  readonly wants: string;
  /** The model that its card names, as it is saved there. */
  readonly model: unknown;
};
export type FromStepsPage =
  | { readonly op: "here" }
  /** Filtered assistant input or an explicitly requested local recognition preview, PCM16LE at 16 kHz. */
  | { readonly op: "audio"; readonly key: string; readonly pcm: string }
  /** The page itself does not work, so no dictation in it does. */
  | { readonly op: "broken"; readonly message: string }
  /** Files on their way from the internet, in bytes. Never sent when all of them were kept. */
  | { readonly op: "loading"; readonly key: string; readonly got: number; readonly total: number }
  | {
      readonly op: "update";
      readonly activity?: readonly SpeechStepActivity[];
      /** The steps of a tried way that still hold what they were given. */
      readonly working?: readonly string[];
      /** Of a tried way, about once a second. */
      readonly perf?: DictationPerf;
      readonly key: string;
      readonly add: string;
      readonly tentative: string;
      readonly unsaid?: true;
      readonly rehear?: readonly StepsPageStretch[];
    }
  /** A minute and a half of sound brought no words. */
  | { readonly op: "quiet"; readonly key: string }
  /** A step that this dictation goes on without. */
  | { readonly op: "problem"; readonly key: string; readonly problem: StepsPageProblem }
  | ({ readonly op: "rewrite"; readonly key: string; readonly ask: number } & StepsPageRewrite)
  | {
      readonly op: "finished";
      readonly key: string;
      readonly add: string;
      readonly unsaid?: true;
      readonly rehear?: readonly StepsPageStretch[];
      readonly verifiedQuiet?: boolean;
      readonly cards?: ReadonlyArray<SpeechStepCard>;
      readonly perf?: DictationPerf;
      /** Of a tried way that marks doubtful words: the raw score of every word, null for none. */
      readonly sure?: ReadonlyArray<number | null>;
    }
  | { readonly op: "failed"; readonly key: string; readonly message: string };

/** Five seconds. A whole recording in one message would be many megabytes at once. */
const MOST_BYTES = 5 * 2 * 16_000;

/** What a live dictation changes in the draft. */
export type LiveDraftUpdate = Pick<
  HexLiveUpdate,
  "sessionId" | "seq" | "add" | "tentative" | "unsaid" | "heldMs" | "reheard"
> &
  Partial<Pick<HexLiveUpdate, "open">>;
type StepsPageResult = HexLiveFinishResult & {
  readonly previewPcm?: Uint8Array;
  readonly verifiedQuiet?: boolean;
  /** Of a way that was only tried. */
  readonly cards?: ReadonlyArray<SpeechStepCard>;
  readonly perf?: DictationPerf;
  readonly sure?: ReadonlyArray<number | null>;
};
export type StepsPageStream = {
  readonly feedPcm16le: (pcm: Uint8Array) => void;
  /** A single microphone frame already encoded for the page. */
  readonly feedBase64?: (pcm: string) => void;
  /** Sound that was fed and not sent yet, from a stream that paces what it sends. */
  readonly bufferedBytes?: () => number;
  readonly finish: () => Promise<StepsPageResult>;
  readonly cancel: () => void;
};
export type StepsPageStreamInput = {
  readonly previewAudio?: boolean;
  readonly key: string;
  readonly steps: SpeechSteps;
  readonly assistant?: {
    readonly mode: "audio" | "text";
    readonly onAudio: (pcmBase64: string) => void;
  };
  readonly stopOnQuiet?: boolean;
  readonly tried?: boolean;
  readonly signal: AbortSignal;
  readonly post: (message: ToStepsPage) => void;
  readonly encodeBase64: (bytes: Uint8Array) => string;
  readonly rewrite: (ask: StepsPageRewrite, signal: AbortSignal) => Promise<string>;
  /** What a computer hears in this sound, through the steps that its words go through. */
  readonly rehear?: (
    pcm: Uint8Array,
    steps: SpeechSteps | null,
    signal: AbortSignal,
  ) => Promise<string>;
  readonly onUpdate: (update: LiveDraftUpdate) => void;
  readonly onActivity?: (
    wires: readonly SpeechStepActivity[],
    working?: readonly string[],
    perf?: DictationPerf,
  ) => void;
  readonly onQuietLimit: () => void;
  /** Part of the files that came, from 0 to 1, and null once all are here or it is `over`. */
  readonly onLoading: (share: number | null, over?: true) => void;
  readonly onProblem: (problem: StepsPageProblem) => void;
  readonly onError: (error: Error) => void;
};

/** One dictation in the page, with the face of a live dictation on a computer. */
export function openStepsPageStream(input: StepsPageStreamInput) {
  const { key, post } = input;
  // Best effort only. Never return a partial stream after a bypass, an error or the memory cap.
  let chunks: Uint8Array[] | undefined = input.previewAudio && !input.assistant ? [] : undefined;
  let bytes = 0;
  const preview = () => {
    if (!chunks || !bytes) return {};
    const pcm = new Uint8Array(bytes);
    let offset = 0;
    for (const part of chunks) {
      pcm.set(part, offset);
      offset += part.length;
    }
    chunks = undefined;
    return { previewPcm: pcm };
  };
  let resolveFinal!: (result: StepsPageResult) => void;
  let rejectFinal!: (error: Error) => void;
  const final = new Promise<StepsPageResult>((resolve, reject) => {
    resolveFinal = resolve;
    rejectFinal = reject;
  });
  void final.catch(() => undefined);
  let seq = 0;
  let said = "";
  let tentative = "";
  let closed = false;
  let finishing = false;
  /** What was heard again since the last words came. The end of the dictation tells it. */
  let late: SpeechReheard[] | undefined;
  /** Some of the words are no longer the recognizer's, so its scores are not about them. */
  let better = false;
  const { rehear } = input;
  const wanted = rehear && !input.assistant ? rehearingOf(input.steps) : undefined;
  const rehearing =
    rehear &&
    wanted &&
    openRehearing<StepsPageStretch>({
      wait: wanted.wait,
      ask: ({ pcm }, signal) => rehear(decodeBase64Bytes(pcm), wanted.steps, signal),
      onReheard: (words) => {
        if (closed) return;
        const before = said;
        said = withReheard(said, [words]);
        better ||= said !== before;
        if (late) return void late.push(words);
        input.onUpdate({ sessionId: key, seq: ++seq, add: "", tentative, reheard: [words] });
        input.onActivity?.([]);
      },
    });
  const hearAgain = (stretches: readonly StepsPageStretch[] = []) => {
    for (const stretch of stretches) rehearing?.add(stretch);
  };

  const end = () => {
    closed = true;
    rehearing?.close();
    input.signal.removeEventListener("abort", cancel);
    input.onLoading(null, true);
  };
  const fail = (error: Error, tell = true) => {
    if (closed) return;
    end();
    post({ op: "close", key });
    rejectFinal(error);
    if (tell) input.onError(error);
  };
  function cancel() {
    fail(translatableError(msg("Voice transcription was cancelled.")), false);
  }
  const add = (text: string) => {
    said = [said, text].filter(Boolean).join(" ");
  };

  const stream: StepsPageStream = {
    feedBase64(pcm) {
      if (!closed && !finishing && pcm) post({ op: "sound", key, pcm });
    },
    feedPcm16le(pcm) {
      if (closed || finishing || pcm.byteLength < 2) return;
      for (let at = 0; at < pcm.byteLength; at += MOST_BYTES)
        post({
          op: "sound",
          key,
          pcm: input.encodeBase64(pcm.subarray(at, at + MOST_BYTES)),
        });
    },
    finish() {
      if (!closed && !finishing) {
        finishing = true;
        post({ op: "finish", key });
      }
      return final;
    },
    cancel,
  };
  const receive = (message: FromStepsPage) => {
    if (closed || !("key" in message) || message.key !== key) return;
    switch (message.op) {
      case "audio":
        if (input.assistant?.mode === "audio") input.assistant.onAudio(message.pcm);
        else if (chunks) {
          try {
            const part = decodeBase64Bytes(message.pcm);
            bytes += part.length;
            if (part.length % 2 || bytes > MAX_PREVIEW_BYTES) chunks = undefined;
            else chunks.push(part);
          } catch {
            chunks = undefined;
          }
        }
        break;
      case "loading":
        input.onLoading(message.got < message.total ? message.got / message.total : null);
        break;
      case "update":
        if (input.assistant?.mode === "audio") break;
        add(message.add);
        ({ tentative } = message);
        input.onUpdate({
          sessionId: key,
          seq: ++seq,
          add: message.add,
          tentative,
          ...(message.unsaid && { unsaid: true as const }),
        });
        input.onActivity?.(message.activity ?? [], message.working, message.perf);
        hearAgain(message.rehear);
        break;
      case "quiet":
        input.onQuietLimit();
        break;
      case "problem":
        chunks = undefined;
        if (input.assistant) return fail(new Error(message.problem.message));
        input.onProblem(message.problem);
        break;
      case "rewrite":
        input.rewrite(message, input.signal).then(
          (text) => {
            if (!closed) post({ op: "rewritten", ask: message.ask, text });
          },
          (error: unknown) => {
            if (closed) return;
            post({
              op: "rewritten",
              ask: message.ask,
              error: error instanceof Error ? error.message : String(error),
            });
          },
        );
        break;
      case "finished": {
        // The page has nothing left to say, so what happens to it now loses no words.
        post({ op: "close", key });
        add(message.add);
        const reheard = (late = [] as SpeechReheard[]);
        const complete = () => {
          if (closed) return;
          end();
          resolveFinal({
            sessionId: key,
            seq: ++seq,
            add: message.add,
            ...(message.unsaid && { unsaid: true as const }),
            ...(reheard.length && { reheard }),
            text: said,
            ...preview(),
            ...(message.verifiedQuiet ? { verifiedQuiet: true } : {}),
            ...(message.cards && {
              cards: rehearing ? [...message.cards, rehearing.card(said)] : message.cards,
            }),
            ...(message.perf && { perf: message.perf }),
            ...(message.sure && !better && { sure: message.sure }),
          });
        };
        if (!rehearing) return complete();
        hearAgain(message.rehear);
        void rehearing.settle().then(complete);
        break;
      }
      case "failed":
        fail(new Error(message.message));
        break;
    }
  };

  input.signal.throwIfAborted();
  input.signal.addEventListener("abort", cancel, { once: true });
  post({
    op: "open",
    key,
    steps: input.steps,
    ...(chunks && { previewAudio: true }),
    ...(input.assistant && { assistant: input.assistant.mode }),
    ...(input.tried && { tried: true }),
    ...(rehearing && { rehears: true }),
    ...(input.stopOnQuiet ? { stopOnQuiet: true } : {}),
  });
  return { stream, receive, fail };
}
