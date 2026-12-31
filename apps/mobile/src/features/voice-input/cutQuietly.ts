const BYTES_PER_MS = 32;
const STEP_MS = 20;
const STEP_SAMPLES = STEP_MS * (BYTES_PER_MS / 2);
/** Far enough to reach the gap between two words, near enough to stay with the picture. */
const REACH_MS = 500;
/** Below this there is no voice, and a recognizer can invent words for silence. */
const SILENT_LEVEL = 100;
const SHORTEST_MS = 200;

/** The loudness of each 20 ms step. */
function levels(samples: Int16Array): Float64Array {
  const out = new Float64Array(Math.ceil(samples.length / STEP_SAMPLES));
  for (let step = 0; step < out.length; step += 1) {
    const part = samples.subarray(step * STEP_SAMPLES, (step + 1) * STEP_SAMPLES);
    let sum = 0;
    for (const sample of part) sum += sample * sample;
    out[step] = Math.sqrt(sum / part.length);
  }
  return out;
}

/**
 * Cuts 16 kHz mono sound near the given moments, each at the quietest point around it so that no
 * word is cut in two. A part without a voice is null.
 */
export function cutQuietly(
  pcm: Uint8Array,
  cutsMillis: ReadonlyArray<number>,
): ReadonlyArray<Uint8Array | null> {
  const aligned = pcm.byteOffset % 2 === 0 ? pcm : pcm.slice();
  const samples = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength >> 1);
  const loudness = levels(samples);
  const reach = REACH_MS / STEP_MS;
  const steps = [0];
  for (const atMillis of cutsMillis) {
    const wanted = Math.min(loudness.length, Math.max(0, Math.round(atMillis / STEP_MS)));
    let best = wanted;
    for (let away = 1; away <= reach; away += 1) {
      for (const step of [wanted - away, wanted + away]) {
        if (step >= 0 && step < loudness.length && loudness[step]! < (loudness[best] ?? 0))
          best = step;
      }
    }
    steps.push(Math.max(steps.at(-1)!, best));
  }
  steps.push(loudness.length);
  return steps.slice(1).map((end, index) => {
    const start = steps[index]!;
    const speaks = loudness.subarray(start, end).some((level) => level > SILENT_LEVEL);
    if (!speaks || (end - start) * STEP_MS < SHORTEST_MS) return null;
    return aligned.slice(start * STEP_SAMPLES * 2, end * STEP_SAMPLES * 2);
  });
}
