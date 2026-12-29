import { expect, it } from "vite-plus/test";
import { clearPerf, keepPerf, keptPerf, PerfMeter } from "./perf.ts";
import { Store } from "./store.ts";

const quiet = new Float32Array(1600),
  loud = new Float32Array(1600).fill(0.1);

it("counts from when somebody spoke, also when the page started later than they did", () => {
  const meter = new PerfMeter(1000);
  // Half a second waited for the page. The speech in it began after 200 ms.
  for (const x of [quiet, quiet, loud, loud, loud]) meter.sound(x, 1000);
  meter.sound(loud, 1100);
  meter.worked(3200);
  meter.text("", "maybe", 1400);
  meter.sound(loud, 1500);
  meter.text("sure", "", 3500);
  meter.stop(4000);
  expect(meter.end("finished", 4250)).toMatchObject({
    soundMs: -500,
    speechMs: -300,
    tentativeMs: 400,
    finalMs: 2500,
    gapMs: 2000,
    endMs: 250,
    queuedMs: 600,
    audioMs: 700,
  });
});

it("tells of a wait that no text has ended", () => {
  const speak = (worked: boolean) => {
    const meter = new PerfMeter(0);
    for (let at = 100; at <= 5000; at += 100) {
      meter.sound(loud, at);
      if (worked) meter.worked(loud.length);
    }
    return meter;
  };
  expect(speak(true).live(5000)).toMatchObject({ gapMs: 4900 });
  // Whatever was said is behind it, so it does not wait for what comes after that.
  expect(speak(true).end("finished", 9000)).toMatchObject({ gapMs: 4900 });
  expect(speak(false).end("cancelled", 9000)).toMatchObject({ gapMs: 8900 });
});

it("tells the usual run from the slow ones, and where they ran", () => {
  const meter = new PerfMeter(0);
  for (let i = 0; i < 100; i++)
    meter.ran("asr-enc", {
      place: i < 90 ? "npu" : "cpu",
      ms: i < 90 ? 10 : 80,
      tripMs: i ? 12 + (i < 90 ? 0 : 70) : 900,
      partial: i === 3,
      loadMs: 850,
    });
  const [model] = meter.end("finished", 0).models;
  expect(model).toMatchObject({
    runs: 100,
    totalMs: 1700,
    on: { npu: 90, cpu: 10 },
    partial: 1,
    loadMs: 850,
    bridgeMs: 198,
  });
  expect(Math.abs(model!.p50Ms / 10 - 1)).toBeLessThan(0.06);
  expect(Math.abs(model!.p95Ms / 80 - 1)).toBeLessThan(0.06);
});

it("keeps the last fifty dictations until they are cleared", async () => {
  const store = Store.temporary();
  for (let i = 0; i < 52; i++)
    await keepPerf(store, { ...new PerfMeter(0).end("finished", 0), at: i });
  const kept = await keptPerf(store);
  expect(kept.map((p) => p.at)).toEqual(Array.from({ length: 50 }, (_, i) => 51 - i));
  await clearPerf(store);
  expect(await keptPerf(store)).toEqual([]);
});
