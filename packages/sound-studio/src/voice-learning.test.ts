import { expect, it } from "vite-plus/test";
import { Store } from "./store.ts";
import { VoiceLearning, forgetLearning } from "./voice-learning.ts";

const anchor = Float32Array.of(1, 0);
const model = "spk-base";
const four = (v: VoiceLearning, first: number, x: Float32Array) => {
  for (let i = first; i < first + 4; i++) v.observe(model, x, x[0]!, 8000 * i);
};
it("uses the best continuous verified phrase only after acceptance, without relaxing automatic stopping", async () => {
  const store = Store.temporary();
  const v = new VoiceLearning("me", [model], Promise.resolve(store));
  await v.reference(model, anchor);
  v.hear(new Float32Array(16000 * 8).fill(0.15));
  v.observe(model, Float32Array.of(0, 1), 0);
  four(v, 2, Float32Array.of(0.8, -0.6));
  four(v, 9, Float32Array.of(0.96, 0.28));
  expect(v.candidate()).toBeUndefined();
  const accept = v.candidate(true);
  expect(accept).toBeDefined();
  expect(await store.get("voice-learning:me")).toBeUndefined();
  await accept!();
  const next = new VoiceLearning("me", [model], Promise.resolve(store));
  const adapted = await next.reference(model, anchor);
  expect(adapted[1]).toBeGreaterThan(0);
  expect(adapted[1]).toBeLessThan(0.28);
  await forgetLearning(store, "me");
  await accept!();
  expect(
    await new VoiceLearning("me", [model], Promise.resolve(store)).reference(model, anchor),
  ).toEqual(anchor);
});
it("does not stitch partial matches across pauses, clipping, or other speakers", async () => {
  const v = new VoiceLearning("me", [model], Promise.resolve(Store.temporary()));
  await v.reference(model, anchor);
  for (const i of [0, 1, 3, 4, 5]) v.observe(model, anchor, 1, 8000 * i);
  v.observe(model, anchor, 1);
  v.observe(model, anchor, 1, 48000);
  v.observe(model, Float32Array.of(0, 1), 0);
  four(v, 10, Float32Array.of(0.6, 0.8));
  expect(v.candidate(true)).toBeUndefined();
});
