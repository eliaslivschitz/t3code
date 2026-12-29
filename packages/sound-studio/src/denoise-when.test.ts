import { expect, it } from "vite-plus/test";
import { Chain } from "./chain.ts";
import { sha256 } from "./hash.ts";
import { f32, SR, type AudioItem, type EventItem, type GateItem, type Params } from "./types.ts";

const ENDS = {
  mic: { inputs: [], outputs: [{ id: "out", kind: "audio" }] },
  end: { inputs: [{ id: "in", kind: "audio" }], outputs: [] },
} as const;
const WORD = 0.45,
  GAP = 0.25,
  voiced = (t: number) => Math.sin((Math.PI * Math.min(WORD, t % (WORD + GAP))) / WORD) ** 2;
/** Words with pauses between them, and noise of its own level from one moment to another. */
function talk(seconds: number, noise: (t: number) => number) {
  let seed = 0x2545f491;
  return Float32Array.from({ length: seconds * SR }, (_, i) => {
    const t = i / SR;
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    let v = 0;
    for (let h = 1; h < 24; h++) v += Math.sin(2 * Math.PI * 130 * h * t) / (h + 4);
    return 0.08 * v * voiced(t) + noise(t) * (seed / 2 ** 31);
  });
}
/** `answer` stands in for the model: what it makes of a spectrum, given all it heard since a reset. */
async function clean(
  type: "gtcrn" | "dpdfnet",
  params: Params,
  x: Float32Array,
  answer: (heard: readonly Float32Array[]) => Float32Array,
) {
  let heard: Float32Array[] = [],
    calls = 0;
  const out: AudioItem[] = [],
    ran: GateItem[] = [],
    why = new Set<string>(),
    failed: string[] = [];
  const chain = new Chain(
    {
      nodes: [
        { id: "mic", type: "mic", params: {} },
        { id: "card", type, params },
        { id: "end", type: "end", params: {} },
      ],
      wires: [
        { from: "mic", out: "out", to: "card", in: "in" },
        { from: "card", out: "out", to: "end", in: "in" },
      ],
    },
    ENDS,
    {
      run: async (_node, _model, feeds, options) => {
        calls++;
        if (options.reset) heard = [];
        const { data, dims } = (feeds.mix ?? feeds.spec)!;
        heard.push(data as Float32Array);
        return { [type === "gtcrn" ? "enh" : "spec_e"]: f32(answer(heard), dims) };
      },
      bytes: () => Promise.reject(new Error("no files")),
      take: (_node, _port, _kind, item) => out.push(item as AudioItem),
      gave: (_node, kind, item) => {
        if (kind === "gate") ran.push(item as GateItem);
        if (kind === "events") why.add((item as EventItem).label);
      },
      fail: (_node, message) => failed.push(message),
    },
  );
  for (let t = 0; t < x.length; t += 3200)
    chain.push("mic", "out", "audio", { t, x: x.slice(t, t + 3200) });
  chain.end("mic");
  await chain.idle();
  expect(failed).toEqual([]);
  const sound = new Float32Array(x.length);
  let until = 0;
  for (const item of out) {
    expect(item.t).toBe(until);
    sound.set(item.x, item.t);
    until += item.x.length;
  }
  expect(until).toBe(x.length);
  return { sound, calls, ran, why: [...why] };
}
const furthest = (a: Float32Array, b: Float32Array) =>
  a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0);

const FULL = "8dc938ae796c2f6c8d4a14009b58d77c76d0ea3a2d5bfdba5095dc115504f577";
it.each([
  [{}, FULL],
  [{ strength: 1, adaptive: false }, FULL],
  [
    { strength: 1, adaptive: true },
    "21849a8149920a204e96214171dfc4299143191c04848d8afe7fd2a68998d192",
  ],
  [{ strength: 1, adaptive: false, when: "always" }, FULL],
] as const)("cleans with %o to the same samples as before it could wait", async (params, sha) => {
  const { sound } = await clean(
    "gtcrn",
    params,
    talk(3, (t) => 0.02 * t),
    (heard) => heard.at(-1)!.map((v, i) => (v * (1 + (heard.length % 7))) / (8 + (i >> 5))),
  );
  expect(await sha256(new Uint8Array(sound.buffer))).toBe(sha);
});

it("leaves clear speech alone without running the model", async () => {
  const x = talk(12, () => 0.0005);
  const { sound, calls, ran, why } = await clean("gtcrn", { when: "noisy" }, x, () => {
    throw new Error("not needed");
  });
  expect(calls).toBe(0);
  expect(furthest(sound, x)).toBeLessThan(1e-6);
  expect(ran.some((g) => g.on)).toBe(false);
  expect(why).toEqual([]);
});

it.each([
  ["gtcrn", 0],
  // This model answers four frames late.
  ["dpdfnet", 4],
] as const)(
  "%s comes and goes between words, in step with the sound it leaves alone",
  async (type, late) => {
    const x = talk(30, (t) => (t > 8 && t < 18 ? 0.05 : 0.0005));
    // A model that changes nothing shows any slip, gap or jump where the two paths meet.
    const { sound, ran, why } = await clean(
      type,
      { when: "noisy" },
      x,
      (heard) => heard.at(-1 - late) ?? new Float32Array(heard[0]!.length),
    );
    expect(furthest(sound, x)).toBeLessThan(1e-6);
    const turns = ran.filter((g, i) => i > 0 && g.on !== ran[i - 1]!.on);
    expect(turns.map((g) => g.on)).toEqual([true, false]);
    for (const { t } of turns) expect(voiced(t / SR)).toBeLessThan(0.4);
    const [from, to] = turns.map((g) => g.t / SR);
    expect(from).toBeGreaterThan(8);
    expect(from).toBeLessThan(13);
    expect(to).toBeGreaterThan(18);
    expect(to).toBeLessThan(22);
    expect(why).toEqual(["רעש קבוע"]);
  },
);
