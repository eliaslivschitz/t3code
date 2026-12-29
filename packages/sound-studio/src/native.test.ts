import { expect, it } from "vite-plus/test";
import { MODELS, placeOf } from "./models.ts";
import { connect, pack, unpack, type Pipe } from "./native.ts";
import { devicesOf } from "./registry.ts";
import { f32 } from "./types.ts";

type Head = Record<string, unknown>;
/** The app's side of the line: what it says about itself, and how it answers a run. */
async function phone(hello: Head, answer: (head: Head) => Head = () => ({})) {
  const asked: Head[] = [],
    places: string[] = [],
    pipe: Pipe = {
      onmessage: null,
      postMessage(message) {
        const { head } = unpack(message);
        if (head.op === "run") asked.push(head);
        const reply = head.op === "hello" ? { tools: [], takes: [], ...hello } : answer(head);
        queueMicrotask(() => pipe.onmessage?.({ data: pack({ id: head.id, ...reply }) }));
      },
    },
    native = (await connect(pipe))!;
  native.onPlace = (_, text) => places.push(text);
  const run = () =>
    native.run(
      "card",
      "whisper-enc",
      "npu-trial",
      { input_features: f32(new Float32Array(1), [1]) },
      {},
    );
  return { native, asked, places, run };
}
const FOLD = { devices: ["cpu", "gpu", "npu"], chip: "SM8850" };
const CARD = { type: "whisper", params: {} };
const READY = { ...FOLD, trialFolder: "https://files.example/models" };

it("offers a model on trial only where it can really run, and never chooses it by itself", async () => {
  const offered = async (hello: Head) => {
    const { native } = await phone(hello);
    return devicesOf(CARD, { gpu: true, native: native.devices, tools: native.tools });
  };
  expect(await offered(FOLD)).not.toContain("npu-trial");
  expect(await offered({ ...READY, trialFolder: "http://files.example" })).not.toContain(
    "npu-trial",
  );
  const unsupported = await phone({ ...READY, chip: "SM8750" });
  await expect(unsupported.run()).rejects.toThrow("NPU");
  expect(unsupported.asked).toEqual([]);
  expect(await offered(READY)).toEqual(["cpu", "gpu", "npu-trial"]);
  expect(await offered({ ...READY, chip: "SM8750" })).not.toContain("npu-trial");
  expect(await offered({ ...READY, chip: undefined })).not.toContain("npu-trial");
  // Dictation asks for "npu" wherever a model has it, and must go on without this one.
  expect(placeOf(MODELS["whisper-enc"]!, "npu", ["cpu", "npu", "npu-trial"])).toBe("cpu");
});

it("says NPU only after the phone answered without the processor", async () => {
  const good = await phone(READY, () => ({ partial: false, ms: 400, loadMs: 6000 }));
  await good.run();
  const trial = MODELS["whisper-enc"]!.trial!;
  expect(good.asked[0]).toMatchObject({
    device: "npu",
    model: { url: `${READY.trialFolder}/${trial.open.sha256}.onnx` },
    data: { bytes: 1375850496, url: `${READY.trialFolder}/${trial.data.sha256}.bin` },
  });
  expect(good.places).toHaveLength(1);
  const mixed = await phone(READY, () => ({ partial: true, ms: 400, loadMs: 6000 }));
  await expect(mixed.run()).rejects.toThrow("NPU");
  expect(mixed.places).toEqual([]);
});

it("stops a failed trial with the phone's reason instead of moving to the processor", async () => {
  const { asked, places, run } = await phone(READY, () => ({
    error: "המודל לא נפתח על ה־NPU. פירוט: 1002",
  }));
  await expect(run()).rejects.toThrow("המודל לא נפתח על ה־NPU. פירוט: 1002");
  expect(asked.map((r) => r.device)).toEqual(["npu"]);
  expect(places).toEqual([]);
});

it("tells the phone when a run only looks at what a model remembers", async () => {
  const { native, asked } = await phone(FOLD),
    feeds = { x: f32(new Float32Array(1), [1]) };
  await native.run("card", "asr-enc", "cpu", feeds, { carry: {}, peek: true });
  await native.run("card", "asr-enc", "cpu", feeds, { carry: {} });
  expect(asked.map((head) => head.peek)).toEqual([true, undefined]);
});
