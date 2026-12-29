import { expect, it } from "vite-plus/test";
import { checkNpu, dictationPlaces, PLACE, type NpuCheck } from "./npu.ts";
import { f32, type Tensors } from "./types.ts";

const ZIPFORMER = { type: "zipformer", params: { [PLACE]: "npu" } };

it("keeps the encoder on the processor until this phone's check passed and the card asks for the NPU", () => {
  const fold = ["cpu", "gpu", "npu"] as const,
    checked = [...fold, "npu-checked"] as const,
    untouched = { type: "zipformer", params: {} },
    noise = { type: "gtcrn", params: {} };
  expect([...dictationPlaces([noise, ZIPFORMER], fold, false)]).toEqual([["gtcrn", "npu"]]);
  expect(dictationPlaces([ZIPFORMER], fold, true).get("asr-enc")).toBe("cpu");
  expect(dictationPlaces([untouched], checked, false).has("asr-enc")).toBe(false);
  expect(dictationPlaces([untouched, ZIPFORMER], checked, false).has("asr-enc")).toBe(false);
  expect([...dictationPlaces([ZIPFORMER], checked, false)]).toEqual([["asr-enc", "npu-checked"]]);
});

/** Its encoder says token 1 for as long as the numbers are what the processor gives. */
function phone(npu: { off?: number; partial?: boolean; fails?: string; cpuFails?: string }) {
  const kept: NpuCheck[] = [];
  const answer = (model: string, on: string, feeds: Tensors): Tensors => {
    if (model === "asr-dec") return { decoder_out: f32(new Float32Array(2), [1, 2]) };
    if (model === "asr-join") {
      const [a, b] = feeds.encoder_out!.data as Float32Array;
      return { logit: f32(Float32Array.of(0, a! - b!, 0, b! - a!), [1, 4]) };
    }
    return {
      encoder_out: f32(Float32Array.of(2, 1 + (on === "npu" ? (npu.off ?? 0) : 0)), [1, 1, 2]),
    };
  };
  return {
    kept,
    checkIt: (signal = new AbortController().signal, tell: (step: string) => void = () => {}) =>
      checkNpu(
        {
          probe: async (_, model, on, feeds) => {
            const error = on === "npu" ? npu.fails : npu.cpuFails;
            if (error) throw new Error(error);
            return {
              tensors: answer(model, on, feeds),
              ms: 1,
              loadMs: 1,
              compileMs: 0,
              partial: on === "npu" && npu.partial === true,
            };
          },
          judge: async (_, check) => void kept.push(check!),
          power: async () => ({}),
          close: () => {},
          keep: () => {},
        },
        new Float32Array(48000),
        { signal, tell, seconds: 0 },
      ),
  };
}

it("lets a phone use the NPU only after a whole run that agrees with the processor", async () => {
  const good = phone({ off: 0.0001 });
  expect(await good.checkIt()).toMatchObject({ passed: true, report: { tokens: 2 } });
  expect(good.kept).toMatchObject([{ passed: true, report: { long: { npu: { chunks: 1 } } } }]);

  for (const [npu, why] of [
    [{ partial: true }, "CPU"],
    [{ fails: "compile: 1002" }, "compile: 1002"],
    [{ off: 0.3 }, "המספרים"],
    [{ off: NaN }, "המספרים"],
  ] as const) {
    const { kept, checkIt } = phone(npu);
    await checkIt();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ passed: false, why: expect.stringContaining(why) });
  }
});

it("draws no conclusion about the NPU from a cancelled check or a processor that failed", async () => {
  const cancelled = phone({});
  await expect(cancelled.checkIt(AbortSignal.abort())).rejects.toThrow();
  const stop = new AbortController(),
    late = phone({});
  await expect(
    late.checkIt(stop.signal, (step) => step.includes("עומס") && stop.abort()),
  ).rejects.toThrow();
  const offline = phone({ cpuFails: "download" });
  await expect(offline.checkIt()).rejects.toThrow("download");
  expect([...cancelled.kept, ...late.kept, ...offline.kept]).toEqual([]);
});
