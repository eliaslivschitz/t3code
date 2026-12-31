// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- imperative WebSocket callbacks own their pacing clock and response deadlines.
import { msg } from "gt-i18n";
import { translatableError } from "../errors/translatable.ts";
import {
  HEX_LIVE_MAX_CLIENT_BUFFERED_BYTES,
  HEX_LIVE_MAX_STEP_BYTES,
  HEX_LIVE_PROTOCOL_VERSION,
  SpeechStreamEvent,
  type SpeechReheard,
} from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import type { SpeechTrial } from "./stream.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechStreamEvent));

const STEP_MS = 400;
const STEP_TIMEOUT_MS = 25_000;
const FINAL_TIMEOUT_MS = 50_000;
const QUIET_LIMIT_MS = 90_000;

export type HexLiveUpdate = {
  readonly sessionId: string;
  readonly seq: number;
  readonly add: string;
  readonly tentative: string;
  /**
   * A phrase that `tentative` showed ended without words, so no `add` closes it: a draft that
   * waits for those words waits no more.
   */
  readonly unsaid?: true;
  readonly hexMs: number;
  readonly soonMs: number;
  readonly open: boolean;
  readonly quietMs: number;
  /** Sound that has no final words yet, back from the last that was answered. */
  readonly heldMs?: number;
  /** Words that are in the draft, or in `add`, and were heard again. */
  readonly reheard?: readonly SpeechReheard[];
};

export type HexLiveFinishResult = {
  readonly sessionId: string;
  readonly seq: number;
  readonly add: string;
  readonly unsaid?: true;
  readonly reheard?: readonly SpeechReheard[];
  readonly text: string;
};

export function float32ToPcm16Bytes(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    view.setInt16(
      i * 2,
      sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767),
      true,
    );
  }
  return bytes;
}

function takeBufferedBytes(
  chunks: Uint8Array<ArrayBuffer>[],
  maxBytes: number,
): Uint8Array<ArrayBuffer> {
  if (chunks.length === 0 || maxBytes <= 0) return new Uint8Array(0);
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
    if (total >= maxBytes) break;
  }
  const take = Math.min(total, maxBytes) & ~1;
  if (take <= 0) return new Uint8Array(0);
  const out = new Uint8Array(take);
  let offset = 0;
  while (offset < take && chunks.length > 0) {
    const head = chunks[0]!;
    const needed = take - offset;
    if (head.byteLength <= needed) {
      out.set(head, offset);
      offset += head.byteLength;
      chunks.shift();
    } else {
      out.set(head.subarray(0, needed), offset);
      chunks[0] = head.slice(needed);
      offset += needed;
    }
  }
  return out;
}

/** Negotiates Hex live mode (v1, PCM16 LE), paces 1 in-flight step by `hexMs`/`soonMs`, and bounds buffer to 60s. */
export function openHexLiveStream(input: {
  readonly url: string;
  readonly trial?: SpeechTrial;
  readonly clientKey?: string;
  readonly signal: AbortSignal;
  readonly canSend: () => boolean;
  readonly onReady?: (sessionId: string) => void;
  readonly onUpdate: (update: HexLiveUpdate) => void;
  readonly onQuietLimit?: () => void;
  readonly onError: (error: Error) => void;
  readonly stepMs?: number;
  readonly quietLimitMs?: number;
  readonly stepTimeoutMs?: number;
  readonly createSocket?: (url: string) => WebSocket;
}) {
  input.signal.throwIfAborted();
  const stepMs = input.stepMs ?? STEP_MS;
  const quietLimitMs = input.quietLimitMs ?? QUIET_LIMIT_MS;
  const stepTimeoutMs = input.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const socket = (input.createSocket ?? ((url) => new WebSocket(url)))(input.url);

  let resolveFinal!: (result: HexLiveFinishResult) => void;
  let rejectFinal!: (error: Error) => void;
  const finalPromise = new Promise<HexLiveFinishResult>((resolve, reject) => {
    resolveFinal = resolve;
    rejectFinal = reject;
  });
  void finalPromise.catch(() => undefined);

  let buffered: Uint8Array<ArrayBuffer>[] = [];
  let bufferedBytes = 0;
  let maxFrameBytes = HEX_LIVE_MAX_STEP_BYTES;
  let sessionId = "";
  let lastSeq = 0;
  let isReady = false;
  let inFlight = false;
  let finishing = false;
  let finishSent = false;
  let closed = false;
  let quietTriggered = false;
  let stepSentAt = 0;
  let stepTimer: ReturnType<typeof setTimeout> | undefined;
  let paceTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (stepTimer !== undefined) clearTimeout(stepTimer);
    if (paceTimer !== undefined) clearTimeout(paceTimer);
    stepTimer = undefined;
    paceTimer = undefined;
  };

  const cleanup = () => {
    clearTimers();
    input.signal.removeEventListener("abort", abort);
    buffered = [];
    bufferedBytes = 0;
  };

  const fail = (error: Error, notify = true) => {
    if (closed) return;
    closed = true;
    cleanup();
    rejectFinal(error);
    try {
      socket.close();
    } catch {
      // Ignore already-closed sockets.
    }
    if (notify) input.onError(error);
  };

  const armStepTimeout = (isFinal: boolean) => {
    if (stepTimer !== undefined) clearTimeout(stepTimer);
    stepTimer = setTimeout(
      () => fail(translatableError(msg("Hex live transcription stopped responding."))),
      isFinal ? Math.max(stepTimeoutMs * 2, FINAL_TIMEOUT_MS) : stepTimeoutMs,
    );
  };

  const abort = () => {
    if (closed) return;
    if (socket.readyState === 1) {
      try {
        socket.send(JSON.stringify({ type: "cancel" }));
      } catch {
        // Ignore send errors during cancel.
      }
    }
    fail(translatableError(msg("Voice transcription was cancelled.")), false);
  };

  // Bound the WebSocket handshake itself so a stalled proxy/tunnel cannot hang indefinitely.
  armStepTimeout(false);

  const scheduleNextPump = (delayMs: number) => {
    if (closed || inFlight || finishSent) return;
    if (paceTimer !== undefined) clearTimeout(paceTimer);
    paceTimer = setTimeout(
      () => {
        paceTimer = undefined;
        pump();
      },
      Math.max(0, delayMs),
    );
  };

  const pump = () => {
    if (!isReady || closed || finishSent) return;
    if (!input.canSend()) return fail(translatableError(msg("Voice consent was revoked.")));

    if (bufferedBytes > 0) {
      if (inFlight) return;
      const frame = takeBufferedBytes(buffered, maxFrameBytes);
      bufferedBytes -= frame.byteLength;
      if (frame.byteLength > 0) {
        inFlight = true;
        stepSentAt = Date.now();
        socket.send(frame);
        armStepTimeout(false);
      }
    }

    // The server processes commands in order, so finish can follow the last audio frame immediately.
    if (finishing && bufferedBytes === 0) {
      finishSent = true;
      socket.send(JSON.stringify({ type: "finish" }));
      armStepTimeout(true);
    }
  };

  socket.addEventListener("open", () => {
    if (!input.canSend()) return fail(translatableError(msg("Voice consent was revoked.")));
    if (closed) return;
    socket.send(
      JSON.stringify({
        type: "start",
        mode: "hex-live",
        ...(input.trial && { trial: input.trial.steps }),
        protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
        ...(input.clientKey ? { clientKey: input.clientKey } : {}),
        rehears: true,
      }),
    );
    armStepTimeout(false);
  });

  socket.addEventListener("message", (event) => {
    if (closed) return;
    if (!input.canSend()) return fail(translatableError(msg("Voice consent was revoked.")));
    try {
      const message = decodeEvent(event.data);
      switch (message.type) {
        case "ready": {
          if (
            isReady ||
            (input.trial && !message.trial) ||
            message.mode !== "hex-live" ||
            message.protocolVersion !== HEX_LIVE_PROTOCOL_VERSION ||
            message.format !== "pcm16le"
          ) {
            throw translatableError(msg("This environment does not support Hex live dictation."));
          }
          isReady = true;
          sessionId = message.sessionId ?? "";
          if (typeof message.maxFrameBytes === "number" && message.maxFrameBytes > 0) {
            maxFrameBytes = Math.min(message.maxFrameBytes, HEX_LIVE_MAX_STEP_BYTES);
          }
          clearTimers();
          input.onReady?.(sessionId);
          pump();
          break;
        }
        case "hex-update": {
          if (!inFlight) {
            throw translatableError(msg("Unexpected speech stream response."));
          }
          inFlight = false;
          if (!finishSent) clearTimers();
          lastSeq = message.seq;
          const elapsed = Date.now() - stepSentAt;
          input.onUpdate({
            sessionId: message.sessionId,
            seq: message.seq,
            add: message.add,
            tentative: message.tentative,
            ...(message.unsaid && { unsaid: true as const }),
            hexMs: message.hexMs,
            soonMs: message.soonMs,
            open: message.open,
            quietMs: message.quietMs,
            ...(message.heldMs !== undefined && { heldMs: message.heldMs }),
            ...(message.reheard && { reheard: message.reheard }),
          });
          if (message.activity) input.trial?.onActivity(message.activity);
          if (!finishing && !quietTriggered && message.quietMs >= quietLimitMs) {
            quietTriggered = true;
            input.onQuietLimit?.();
            return;
          }
          if (finishing) {
            pump();
            return;
          }
          const regular = Math.max(stepMs - elapsed, Math.min(message.hexMs, 3_000));
          const rest = message.soonMs > 0 ? Math.min(regular, message.soonMs) : regular;
          scheduleNextPump(rest);
          break;
        }
        case "finished": {
          if (!finishSent || inFlight)
            throw translatableError(msg("Unexpected speech stream response."));
          closed = true;
          cleanup();
          const finalSeq = message.seq ?? lastSeq + 1;
          if (message.cards) input.trial?.onCards(message.cards);
          resolveFinal({
            sessionId: message.sessionId ?? sessionId,
            seq: finalSeq,
            add: message.add ?? message.text,
            ...(message.unsaid && { unsaid: true as const }),
            ...(message.reheard && { reheard: message.reheard }),
            text: message.text,
          });
          socket.close();
          break;
        }
        case "error":
          fail(new Error(message.message));
          break;
        case "update":
          throw translatableError(msg("Unexpected speech stream response."));
      }
    } catch (error) {
      fail(
        error instanceof Error ? error : translatableError(msg("Invalid speech stream response.")),
      );
    }
  });

  socket.addEventListener("close", () =>
    fail(translatableError(msg("The voice connection closed. Already received text was kept."))),
  );
  socket.addEventListener("error", () =>
    fail(translatableError(msg("Could not connect to Hex live dictation."))),
  );
  input.signal.addEventListener("abort", abort, { once: true });
  if (input.signal.aborted) abort();

  const enqueuePcm16le = (pcm16: Uint8Array<ArrayBuffer>) => {
    if (closed || finishing || pcm16.byteLength === 0) return;
    if (bufferedBytes + pcm16.byteLength > HEX_LIVE_MAX_CLIENT_BUFFERED_BYTES) {
      fail(
        translatableError(
          msg("Hex could not keep up with the audio buffer (60s limit). Dictation stopped."),
        ),
      );
      return;
    }
    buffered.push(pcm16);
    bufferedBytes += pcm16.byteLength;
    if (isReady && !inFlight && paceTimer === undefined) {
      pump();
    }
  };

  return {
    feedFloat32(pcm: Float32Array) {
      if (closed || finishing || pcm.length === 0) return;
      enqueuePcm16le(float32ToPcm16Bytes(pcm));
    },
    feedPcm16le(pcm16: Uint8Array) {
      if (closed || finishing || pcm16.byteLength < 2) return;
      const evenLen = pcm16.byteLength & ~1;
      // Copy into an exact-length owned ArrayBuffer so React Native WebSocket sends only the view slice.
      const owned = new Uint8Array(evenLen);
      owned.set(pcm16.subarray(0, evenLen));
      enqueuePcm16le(owned);
    },
    bufferedBytes: () => bufferedBytes,
    finish(): Promise<HexLiveFinishResult> {
      if (closed) return finalPromise;
      finishing = true;
      if (paceTimer !== undefined) {
        clearTimeout(paceTimer);
        paceTimer = undefined;
      }
      if (isReady) {
        try {
          pump();
        } catch {
          fail(translatableError(msg("Could not finish Hex live dictation.")));
        }
      }
      return finalPromise;
    },
    cancel: abort,
  };
}
