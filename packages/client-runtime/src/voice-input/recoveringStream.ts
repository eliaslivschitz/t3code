// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- imperative stream callbacks own their retry clock and final deadline.
import type { LiveDraftUpdate, StepsPageStream } from "./stepsPage.ts";

const BYTES_PER_MS = 32;
/** Sound that waits for a new stream. Past this, the recording itself is the only copy. */
const BACKLOG_LIMIT_BYTES = 10 * 60_000 * BYTES_PER_MS;
/** Kept below the 60 seconds that a Hex stream accepts before it gives up. */
const STREAM_LIMIT_BYTES = 20_000 * BYTES_PER_MS;
/**
 * The phone's own steps do not say how far they listened. A phrase only ends after most of a second
 * of quiet, so its words are never this close to its answer, and little that follows is missed.
 */
const UNTOLD_LAG_BYTES = 1_000 * BYTES_PER_MS;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 15_000;
const FINISH_LIMIT_MS = 60_000;

type Result = Awaited<ReturnType<StepsPageStream["finish"]>>;
type Frame = { readonly at: number; readonly pcm: Uint8Array };
type Update = Omit<LiveDraftUpdate, "seq" | "sessionId">;

/**
 * Live dictation that goes on while its stream is gone. The microphone keeps feeding it, the sound
 * waits, and a new stream hears again whatever has no final words yet, so its answer takes the place
 * of the open phrase. Retries are driven by arriving sound, because Android can hold back an app's
 * timers while the microphone runs in the background.
 */
export function openRecoveringStream(input: {
  readonly signal: AbortSignal;
  readonly open: (handlers: {
    readonly signal: AbortSignal;
    readonly onUpdate: (update: LiveDraftUpdate) => void;
    readonly onError: (error: Error) => void;
  }) => Promise<StepsPageStream>;
  /** `heardMillis` is how much of all the sound so far these words answer. */
  readonly onUpdate: (update: LiveDraftUpdate, heardMillis: number) => void;
  /** Whether words still arrive. */
  readonly onConnected?: ((connected: boolean) => void) | undefined;
  readonly finishLimitMs?: number;
}) {
  let stream: StepsPageStream | null = null;
  let generation = 0;
  let opening: Promise<void> | null = null;
  /** Sound without final words, in one piece up to now. The stream has the first `sent` of it. */
  let frames: Frame[] = [];
  let sent = 0;
  /** Where that sound ends. It stops growing once this gives up. */
  let keptBytes = 0;
  let heardBytes = 0;
  let answeredBytes = 0;
  /** Everything before this point has its final words. */
  let settledBytes = 0;
  /** Up to here a new stream only repeats what the lost one already showed. */
  let repeatsUntil = 0;
  let restartedAt: number | undefined;
  let failures = 0;
  let retryAt = 0;
  let missingFrom: number | undefined;
  let gaveUp = false;
  let lastError: Error | undefined;
  let tentative = "";
  let seq = 0;
  let sessionId = "";
  let connected = true;
  let progress = Promise.withResolvers<void>();

  const moved = () => {
    progress.resolve();
    progress = Promise.withResolvers<void>();
  };
  const tell = (next: boolean) => {
    if (connected === next) return;
    connected = next;
    input.onConnected?.(next);
  };
  const forward = (update: Update) => {
    tentative = update.tentative;
    input.onUpdate({ ...update, sessionId, seq: ++seq }, answeredBytes / BYTES_PER_MS);
  };
  const startOf = (index: number) => frames[index]?.at ?? keptBytes;
  /** New sound that no stream got. A phrase that a stream already heard is not part of an outage. */
  const unheardBytes = () => heardBytes - Math.max(startOf(sent), repeatsUntil);
  const miss = (from: number) => {
    missingFrom = Math.min(missingFrom ?? from, from);
  };
  /** The recording has the rest. */
  const giveUp = () => {
    miss(startOf(sent));
    gaveUp = true;
    keptBytes = startOf(sent);
    frames = frames.slice(0, sent);
  };
  /** Keeps the frame that `until` is in. */
  const forget = (until: number) => {
    let count = 0;
    while (count < sent && startOf(count + 1) <= until) count += 1;
    if (count === 0) return;
    frames = frames.slice(count);
    sent -= count;
  };

  function settle(update: LiveDraftUpdate) {
    const told = stream?.bufferedBytes?.();
    const before = answeredBytes;
    answeredBytes = startOf(sent) - (told ?? 0);
    let settled = settledBytes;
    if (update.heldMs !== undefined) settled = answeredBytes - update.heldMs * BYTES_PER_MS;
    else if (told === undefined) {
      if (update.add && !update.tentative) settled = answeredBytes - UNTOLD_LAG_BYTES;
    } else if (!update.open && !update.tentative) settled = answeredBytes;
    // An older server. The pause that ended the phrase came before the next one began.
    else if (update.add) settled = before;
    settledBytes = Math.max(settledBytes, settled);
    forget(settledBytes);
  }

  function lost(error: Error) {
    generation += 1;
    const told = stream?.bufferedBytes !== undefined;
    if (stream && !told) restartedAt = Math.min(restartedAt ?? settledBytes, settledBytes);
    stream = null;
    lastError = error;
    if (input.signal.aborted) return moved();
    if (startOf(0) > settledBytes) {
      // The start of the open phrase is too old to hear again, so its words stay as they are.
      miss(settledBytes);
      if (tentative.trim()) forward({ add: tentative, tentative: "" });
      settledBytes = answeredBytes;
      forget(answeredBytes);
    }
    sent = 0;
    repeatsUntil = answeredBytes;
    retryAt = Date.now() + Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(failures, 4));
    failures += 1;
    tell(false);
    moved();
  }

  function flush() {
    while (stream && sent < frames.length) {
      if ((stream.bufferedBytes?.() ?? 0) >= STREAM_LIMIT_BYTES) return;
      const frame = frames[sent]!;
      sent += 1;
      stream.feedPcm16le(frame.pcm);
    }
  }

  function connect(): Promise<void> {
    if (stream || input.signal.aborted) return Promise.resolve();
    if (opening) return opening;
    const own = ++generation;
    const isCurrent = () => own === generation;
    const attempt = (async () => {
      try {
        const next = await input.open({
          signal: input.signal,
          onUpdate: (update) => {
            if (!isCurrent()) return;
            const { reheard } = update;
            // The phone's own steps tell this by itself, and then it answers no new sound.
            if (reheard && !update.add && !stream?.bufferedBytes)
              return forward({ add: "", tentative, reheard });
            failures = 0;
            sessionId = update.sessionId;
            settle(update);
            tell(true);
            const repeats = answeredBytes < repeatsUntil && !update.add;
            forward({
              add: update.add,
              tentative: repeats ? tentative : update.tentative,
              ...(update.unsaid && { unsaid: true as const }),
              ...(reheard && { reheard }),
            });
            flush();
            moved();
          },
          onError: (error) => {
            if (isCurrent()) lost(error);
          },
        });
        // It can fail while it opens.
        if (!isCurrent() || input.signal.aborted) return next.cancel();
        stream = next;
        flush();
      } catch (error) {
        if (isCurrent()) lost(error instanceof Error ? error : new Error(String(error)));
      } finally {
        opening = null;
      }
    })();
    opening = attempt;
    return attempt;
  }

  async function finishStreams(deadline: number): Promise<Result | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // A new stream could only repeat what the last one already answered.
      if (attempt > 0 && frames.length === 0) return null;
      if (!gaveUp) await connect();
      else if (!stream) return null;
      while (stream && sent < frames.length && !input.signal.aborted && Date.now() < deadline) {
        flush();
        if (sent < frames.length) await progress.promise;
      }
      if (input.signal.aborted) return null;
      if (!stream) continue;
      // Without the rest of the sound this end would pass for a whole one.
      if (sent < frames.length) return null;
      try {
        const result = await stream.finish();
        stream = null;
        return result;
      } catch (error) {
        if (stream) lost(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return null;
  }

  const unansweredFromMillis = (): number | undefined => {
    const from =
      settledBytes < keptBytes ? Math.min(settledBytes, missingFrom ?? Infinity) : missingFrom;
    return from === undefined ? undefined : from / BYTES_PER_MS;
  };

  void connect();

  return {
    feedPcm16le(pcm: Uint8Array) {
      const frame = { at: heardBytes, pcm };
      heardBytes += pcm.byteLength;
      if (gaveUp) return;
      frames.push(frame);
      keptBytes = heardBytes;
      flush();
      if (unheardBytes() > BACKLOG_LIMIT_BYTES) return giveUp();
      if (heardBytes - startOf(0) > BACKLOG_LIMIT_BYTES) forget(heardBytes - BACKLOG_LIMIT_BYTES);
      if (!stream && !opening && Date.now() >= retryAt) void connect();
    },
    /** Where the sound begins that has no final words yet, or undefined when all of it has. */
    unansweredFromMillis,
    heardMillis: () => heardBytes / BYTES_PER_MS,
    /** How long the sound has waited for a stream. Text that a step holds back does not count. */
    unheardMillis: () => Math.max(0, unheardBytes()) / BYTES_PER_MS,
    /** Sound from here on never reaches this stream. */
    stopListening: giveUp,
    /**
     * `missingFromMillis` is where the recording still has words that are not in the draft.
     * `restartedFromMillis` is where a stream began again that cannot tell whether all words came.
     */
    async finish(): Promise<{
      readonly result: Result | null;
      readonly missingFromMillis?: number;
      readonly restartedFromMillis?: number;
      readonly error?: Error;
    }> {
      const limit = input.finishLimitMs ?? FINISH_LIMIT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        finishStreams(Date.now() + limit),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), limit);
        }),
      ]).finally(() => clearTimeout(timer));
      if (result)
        return {
          result,
          ...(missingFrom === undefined ? {} : { missingFromMillis: missingFrom / BYTES_PER_MS }),
          ...(restartedAt === undefined ? {} : { restartedFromMillis: restartedAt / BYTES_PER_MS }),
        };
      generation += 1;
      stream?.cancel();
      stream = null;
      moved();
      const missing = unansweredFromMillis();
      return {
        result: null,
        ...(missing === undefined ? {} : { missingFromMillis: missing }),
        ...(lastError ? { error: lastError } : {}),
      };
    },
    cancel() {
      generation += 1;
      stream?.cancel();
      stream = null;
      frames = [];
      sent = 0;
      moved();
    },
  };
}
export type RecoveringStream = ReturnType<typeof openRecoveringStream>;
