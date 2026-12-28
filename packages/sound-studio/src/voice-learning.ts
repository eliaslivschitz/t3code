import { dot, Framer, meanUnit, peak, rms, unit } from "./dsp.ts";
import { Store } from "./store.ts";
import { SR } from "./types.ts";

type Profile = { generation: number; count: number; models: Record<string, Float32Array> };
const keyOf = (who: string) => `voice-learning:${who}`;
export const forgetLearning = (store: Store, who: string) =>
  store.update<Profile>(keyOf(who), (old) => ({
    generation: (old?.generation ?? 0) + 1,
    count: 0,
    models: {},
  }));

/** Audio never enters the profile. A new sample cannot move the original enrollment. */
export class VoiceLearning {
  private readonly profile: Promise<Profile | undefined>;
  private readonly anchors = new Map<string, Float32Array>();
  private readonly rows = new Map<string, Float32Array[]>();
  private readonly phrase: Float32Array[] = [];
  private next = -1;
  private best: { vector: Float32Array; score: number } | undefined;
  private readonly frames = new Framer(320, 320);
  private quiet = 0;
  private tail = 0;
  get ended() {
    return this.tail >= (2 * SR) / 320;
  }
  private total = 0;
  private clipped = 0;
  private uncertain = false;
  private readonly key: string;
  private readonly store: Promise<Store>;
  constructor(who: string, models: readonly string[], store = Store.open()) {
    this.key = keyOf(who);
    this.store = store;
    this.profile = store.then((s) => s.get<Profile>(this.key)).catch(() => undefined);
    for (const model of models) this.rows.set(model, []);
  }
  hear(x: Float32Array) {
    for (const frame of this.frames.push(x)) {
      this.total++;
      if (rms(frame) < 0.003) {
        this.quiet++;
        this.tail++;
      } else this.tail = 0;
      if (peak(frame) > 0.995) this.clipped++;
    }
  }
  async reference(model: string, anchor: Float32Array) {
    this.anchors.set(model, anchor);
    const prior = (await this.profile)?.models[model];
    if (!prior || prior.length !== anchor.length || !(dot(prior, anchor) >= 0.55)) return anchor;
    return meanUnit([anchor, anchor, anchor, prior]);
  }
  observe(model: string, vector: Float32Array, similarity: number, acceptedAt?: number) {
    if (!(similarity >= 0.25)) this.uncertain = true;
    const rows = this.rows.get(model);
    if (rows && rows.length < 24 && similarity >= 0.32) rows.push(vector);
    // Never join fragments across a pause, a veto, or different verification models.
    const anchor = this.anchors.get(model);
    if (!anchor || !rows || this.rows.size !== 1) return;
    if (acceptedAt === undefined || !(similarity >= 0.45)) {
      this.phrase.length = 0;
      return;
    }
    if (acceptedAt !== this.next) this.phrase.length = 0;
    this.next = acceptedAt + SR / 2;
    this.phrase.push(vector);
    if (this.phrase.length < 4) return;
    const sample = meanUnit(this.phrase);
    this.phrase.shift();
    const score = dot(sample, anchor);
    if (score >= 0.65 && score > (this.best?.score ?? 0)) this.best = { vector: sample, score };
  }
  candidate(allowPhrase = false) {
    // Only manual dictation can use a verified phrase in noisy surroundings. Automatic
    // stopping still requires the full message to meet the original quiet checks.
    const best = allowPhrase ? this.best : undefined;
    // At least 400 ms of quiet in the original microphone signal, not the filtered output.
    if (
      !best &&
      (this.uncertain ||
        this.clipped > this.total * 0.02 ||
        this.quiet < Math.max((0.4 * SR) / 320, this.total * 0.1) ||
        !this.rows.size)
    )
      return;
    const samples = new Map<string, Float32Array>();
    for (const [model, rows] of this.rows) {
      if (rows.length < 4) return;
      // Compare a phrase to the enrollment. Individual half-second vowels vary much more.
      const sample = best?.vector ?? meanUnit(rows),
        anchor = this.anchors.get(model);
      if (!anchor || !(dot(sample, anchor) >= 0.55)) return;
      samples.set(model, sample);
    }
    const { store, key } = this;
    return async () => {
      const generation = (await this.profile)?.generation ?? 0;
      const db = await store;
      await db.update<Profile>(key, (old) => {
        if (old && old.generation !== generation) return old;
        const models = { ...old?.models };
        for (const [model, sample] of samples) {
          const prev = models[model];
          const weight = Math.min(9, old?.count ?? 0);
          models[model] =
            prev && prev.length === sample.length
              ? unit(sample.map((v, i) => v + weight * prev[i]!))
              : sample;
        }
        return { generation, count: (old?.count ?? 0) + 1, models };
      });
    };
  }
}
