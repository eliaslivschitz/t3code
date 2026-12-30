/** The quietest peak that can be speech; a phone's noise suppression leaves a silent room far below. */
const SPEECH_PEAK = 650;
const LOUDEST_ROOM_PEAK = 1_350;
/** Sound this long is speech rather than a click or a key press, and still catches a short "yes". */
const SPEECH_MS = 160;
/** How much audio before the detected start still belongs to the words. */
const LEAD_IN_MS = 400;
/** Words nobody answered for this long are not waiting for an answer. */
const UNANSWERED_MS = 30_000;
const KEPT_MS = 20_000;

export type LiveHearing = ReturnType<typeof createLiveHearing>;

/**
 * Follows the caller's voice in the microphone of a running call: whether they are speaking, when
 * they stopped, and the audio of the words that still wait for an answer, so that a new connection
 * can hear them too. A provider's own detection answers none of these while its socket is down.
 */
export function createLiveHearing(now: () => number, quietMs: number) {
  let frames: { readonly at: number; readonly data: string; readonly rate: number }[] = [];
  let room = 0;
  let loudMs = 0;
  let startedAt = -Infinity;
  let voiceAt = -Infinity;
  let ended = true;
  let unansweredFrom: number | null = null;

  const speaking = () => now() - voiceAt < quietMs;
  return {
    /** Takes one microphone frame and the base64 the socket gets. */
    hear(
      pcm: Int16Array,
      data: string,
      rate: number,
    ): { readonly peak: number; readonly wordsEnded: boolean } {
      const at = now();
      const ms = (pcm.length * 1_000) / rate;
      let peak = 0;
      for (let i = 0; i < pcm.length; i += 8) peak = Math.max(peak, Math.abs(pcm[i]!));
      const loud = peak > Math.max(SPEECH_PEAK, 3 * Math.min(room, LOUDEST_ROOM_PEAK));
      // Speech dips to the room's own level between words, so the level only creeps up from there.
      room = Math.min(peak, room + ((peak - room) * ms) / 10_000);
      loudMs = loud ? Math.min(SPEECH_MS, loudMs + ms) : Math.max(0, loudMs - ms);
      if (loud && (speaking() || loudMs >= SPEECH_MS)) {
        if (!speaking()) {
          startedAt = at - SPEECH_MS - LEAD_IN_MS;
          unansweredFrom ??= startedAt;
        }
        voiceAt = at;
        ended = false;
      }
      if (unansweredFrom !== null && at - voiceAt > UNANSWERED_MS) unansweredFrom = null;
      frames.push({ at, data, rate });
      const keepFrom = Math.max(at - KEPT_MS, unansweredFrom ?? at - SPEECH_MS - LEAD_IN_MS);
      const stale = frames.findIndex((frame) => frame.at >= keepFrom);
      if (stale > 0) frames = frames.slice(stale);
      const wordsEnded = !ended && !speaking();
      if (wordsEnded) ended = true;
      return { peak, wordsEnded };
    },
    speaking,
    /** When the caller's voice was last heard, or -Infinity. */
    voiceAt: () => voiceAt,
    waiting: () => unansweredFrom !== null,
    /** The caller's words were answered or acted on. What they are still saying is not. */
    answered() {
      unansweredFrom = speaking() ? startedAt : null;
    },
    /** Whether a microphone is connected to this call at all. */
    listening: () => frames.length > 0,
    /** The words that wait for an answer, or the last moment in case some are just beginning. */
    kept: (): readonly { readonly data: string; readonly rate: number }[] => frames,
  };
}
