import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { deviceDictationSteps } from "./drawnSteps.ts";
import type { StepsPageStreamInput, StepsPageStream } from "./stepsPage.ts";
import { msg } from "gt-i18n";
import type { VoiceTranscriber } from "./transcription.ts";

export const RECORDING_TRANSCRIPT_LABEL = msg("Local transcript · Only audio sent to the agent");

export const RECORDING_PLAYER = {
  original: msg("Original recording"),
  sent: msg("Original sent to the model"),
  filtered: msg("After the pipeline · Local only"),
  replay: msg("Run current pipeline locally"),
  missing: msg("No transcript yet."),
  processing: msg("Transcribing"),
  unavailable: msg("Pipeline audio unavailable"),
};

/** Signed recording URLs can expire while the player is open. Local files keep their own URL. */
export async function recordingReplayUrl(
  uri: string,
  refresh: (() => Promise<string | null>) | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const source = refresh ? await refresh() : uri;
  signal.throwIfAborted();
  if (!source) throw new Error("Recording unavailable");
  return source;
}

// Reprocessing is explicit. It must never update a voice profile, send a rewrite request,
// or overwrite the caption made when the recording was sent.
export async function replayRecording(
  pcm: Uint8Array,
  steps: SpeechSteps | null | undefined,
  signal: AbortSignal,
  open: (
    input: Pick<StepsPageStreamInput, "steps" | "signal" | "previewAudio" | "onUpdate" | "onError">,
  ) => StepsPageStream,
) {
  signal.throwIfAborted();
  const local = deviceDictationSteps(steps);
  const stream = open({
    signal,
    previewAudio: true,
    steps: {
      ...local,
      nodes: local.nodes.map((node) =>
        node.type === "voiceprint" ? { ...node, params: { ...node.params, learn: false } } : node,
      ),
    },
    onUpdate: () => {},
    onError: () => {},
  });
  stream.feedPcm16le(pcm);
  const result = await stream.finish();
  signal.throwIfAborted();
  if (!result.previewPcm) throw new Error("Missing recognition audio");
  return { pcm: result.previewPcm, text: result.text };
}

type Recording = { readonly name: string; readonly sizeBytes: number };
type Storage = {
  readonly read: () => string | undefined | null;
  readonly write: (value: string) => void | Promise<void>;
};

// The upload replaces the draft id. The recorder's timestamped filename survives that handoff.
function key(environmentId: string, recording: Recording) {
  return JSON.stringify([environmentId, recording.name, recording.sizeBytes]);
}

export function recordingTranscripts(storage: Storage) {
  const listeners = new Set<() => void>();
  const texts = new Map<string, string>();
  let loaded = false;
  let writing = Promise.resolve();
  function changed() {
    for (const listener of listeners) listener();
    writing = writing.then(() => storage.write(JSON.stringify([...texts]))).catch(() => {});
  }
  function load() {
    if (loaded) return;
    loaded = true;
    try {
      const entries: unknown = JSON.parse(storage.read() ?? "[]");
      if (!Array.isArray(entries)) return;
      for (const entry of entries.slice(-128)) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string")
          texts.set(entry[0], entry[1]);
      }
    } catch {
      // Local cache access may be disabled.
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    read(environmentId: string, recording: Recording) {
      load();
      return texts.get(key(environmentId, recording));
    },
    // Only the editor sees these words. Sending still reads the original draft until a user edit.
    draft(environmentId: string, recordings: readonly Recording[], live?: string) {
      if (!recordings.length) return live ?? "";
      load();
      const captions = recordings.map((file) => texts.get(key(environmentId, file)));
      return [...captions, live].filter(Boolean).join("\n");
    },
    // The edited draft now owns the text, including when the user cleared it completely.
    edited(environmentId: string, recordings: readonly Recording[]) {
      load();
      let removed = false;
      for (const file of recordings) {
        if (texts.delete(key(environmentId, file))) removed = true;
      }
      if (removed) changed();
    },
    async capture(
      environmentId: string,
      recording: Recording,
      transcribe: (signal: AbortSignal) => Promise<string>,
    ) {
      const controller = new AbortController();
      // oxlint-disable-next-line effecttsgo/global-timers -- The native recorder owns this file outside an Effect runtime.
      const timer = setTimeout(() => controller.abort(), 5 * 60_000);
      try {
        const text = (await transcribe(controller.signal)).trim();
        if (!text || controller.signal.aborted) return;
        load();
        texts.set(key(environmentId, recording), text);
        if (texts.size > 128) texts.delete(texts.keys().next().value!);
        changed();
      } catch {
        // A missing local model or failed recognition leaves the original player available.
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function recordingEditorText(text: string, caption: string) {
  if (!caption) return text;
  return text && !/\s$/.test(text) ? `${text} ${caption}` : text + caption;
}

export async function transcribeLocalRecording(
  transcriber: VoiceTranscriber | null,
  uri: string,
  signal: AbortSignal,
) {
  if (!transcriber) return "";
  const prepared = await transcriber.prepare({ signal });
  return prepared.transcribe(uri, { signal });
}
