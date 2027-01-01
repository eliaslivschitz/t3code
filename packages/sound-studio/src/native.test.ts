import { expect, it } from "vite-plus/test";
import { FILES, MODELS, placeOf, TINYASR_NPU } from "./models.ts";
import { connect, pack, unpack, type Pipe } from "./native.ts";
import { devicesOf } from "./registry.ts";
import { tinyasr } from "./tinyasr.ts";
import { f32, type NodeContext, type TextItem } from "./types.ts";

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
  const tell = (head: Head) => pipe.onmessage?.({ data: pack(head) });
  return { native, asked, places, run, tell };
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

it("goes on from the same place on the processor when a checked NPU stops, and forgets the check", async () => {
  const { cpu, checked } = MODELS["asr-enc"]!,
    file = checked!.file.sha256,
    ran = checked!.edits.sha256,
    passed = { [ran]: { passed: true, at: 1 } },
    judged: Head[] = [];
  const { native, asked } = await phone({ ...FOLD, npuChecks: passed }, (head) => {
    if (head.op === "npu-check") judged.push(head);
    return head.device === "npu"
      ? asked.length > 1
        ? { error: "stopped" }
        : { partial: false }
      : {};
  });
  const next = (reset: boolean) =>
    native.run("card", "asr-enc", "npu-checked", {}, { carry: {}, reset });
  expect(native.devices).toContain("npu-checked");
  await next(true);
  await next(false);
  await next(false);
  expect(asked).toMatchObject([
    { device: "npu", edits: { sha256: ran }, model: { sha256: file }, reset: true },
    { device: "npu", edits: { sha256: ran }, model: { sha256: file } },
    { device: "cpu", model: { sha256: cpu.sha256 }, adopt: file },
    { device: "cpu", model: { sha256: cpu.sha256 } },
  ]);
  expect(asked.slice(1).filter((head) => head.reset)).toEqual([]);
  expect(judged).toMatchObject([{ model: ran, check: { passed: false } }]);
  expect(native.devices).not.toContain("npu-checked");

  const failed = { [ran]: { passed: false, at: 1, why: "" } };
  for (const hello of [FOLD, { ...FOLD, npuChecks: {} }, { ...FOLD, npuChecks: failed }])
    expect((await phone(hello)).native.devices).not.toContain("npu-checked");
});

it("keeps a stream on the processor once it moved there, also when the NPU is allowed again", async () => {
  const found = (passed: boolean) => ({
    npuChecks: { [MODELS["asr-enc"]!.checked!.edits.sha256]: { passed, at: 1 } },
  });
  const { native, asked, tell } = await phone({ ...FOLD, ...found(true) }, (head) =>
    head.device === "npu" ? { partial: false } : {},
  );
  const next = (key: string, reset: boolean) =>
    native.run(key, "asr-enc", "npu-checked", {}, { carry: {}, reset });
  await next("first", true);
  tell({ event: "npu-checks", ...found(false) });
  await next("first", false);
  tell({ event: "npu-checks", ...found(true) });
  await next("first", false);
  await next("second", true);
  expect(asked.map(({ node, device }) => [node, device])).toEqual([
    ["first", "npu"],
    ["first", "cpu"],
    ["first", "cpu"],
    ["second", "npu"],
  ]);
});

it("tells the phone when a run only looks at what a model remembers", async () => {
  const { native, asked } = await phone(FOLD),
    feeds = { x: f32(new Float32Array(1), [1]) };
  await native.run("card", "asr-enc", "cpu", feeds, { carry: {}, peek: true });
  await native.run("card", "asr-enc", "cpu", feeds, { carry: {} });
  expect(asked.map((head) => head.peek)).toEqual([true, undefined]);
});

it("leaves TinyASR's heavy part to the NPU only where it can, and says what came of it", async () => {
  const open = { do: "open", lang: "he", known: "", npu: true } as const,
    answers: Record<string, unknown>[] = [
      { runs: 0, ms: 0, why: null, next: "on its way" },
      { runs: 2, ms: 60, why: null },
      { runs: 1, ms: 30, why: "stopped" },
    ];
  const able = { ...READY, tinyasr: true, tinyasrNpu: true },
    asked: Head[] = [],
    { native } = await phone(able, (head) => {
      asked.push(head);
      return { loadMs: 300, threads: 2, events: "[]", npu: answers.shift() };
    }),
    push = { do: "push", x: new Float32Array(8) } as const,
    run = native.tinyasr!.run;
  expect((await run("card", open)).npu).toEqual({ runs: 0, ms: 0, next: "on its way" });
  expect((await run("card", push)).npu).toEqual({ runs: 2, ms: 60 });
  expect((await run("card", push)).npu).toEqual({ runs: 3, ms: 90, why: "stopped" });
  expect(TINYASR_NPU.of).toBe(FILES["tinyasr-he"]!.sha256);
  const sets = asked[0]!.npu as { sizes: { frames: number; data: { url: string } }[] }[];
  expect(sets.map(({ sizes }) => sizes.map(({ frames }) => frames))).toEqual([
    [148, 500, 1228],
    [148, 500, 1228],
  ]);
  expect(sets[0]!.sizes[0]).toMatchObject({
    open: { url: `${READY.trialFolder}/${TINYASR_NPU.sets[0]![0]!.open.sha256}.onnx` },
    data: { url: `${READY.trialFolder}/${TINYASR_NPU.sets[0]![0]!.data.sha256}.bin` },
  });
  expect(new Set(sets[0]!.sizes.map(({ data }) => data.url)).size).toBe(1);

  for (const other of [
    { ...able, chip: "SM8750" },
    { ...able, tinyasrNpu: undefined },
  ]) {
    const { native } = await phone(other, (head) => {
      expect(head.npu).toBeUndefined();
      return { loadMs: 1, threads: 1 };
    });
    expect((await native.tinyasr!.run("card", open)).npu?.why).toBeTruthy();
  }
});

it("runs TinyASR as the phone's own code, without the page's files, where the app offers it", async () => {
  expect((await phone(FOLD)).native.tinyasr).toBeUndefined();
  const asked: Head[] = [],
    word = (text: string, start: number) => ({ text, start, end: start + 0.5 });
  const { native } = await phone({ ...FOLD, tinyasr: true }, (head) => {
    asked.push(head);
    if (head.do === "open") return { loadMs: 300, threads: 2 };
    const event =
      head.do === "push"
        ? { type: "partial", open: [word("hello", 0)], tail: [] }
        : { type: "commit", words: [word("Hello,", 0), word("Tal.", 1)] };
    return { events: JSON.stringify([event]), ms: 5 };
  });
  const texts: TextItem[] = [];
  const noFiles = () => Promise.reject(new Error("the page must not download anything"));
  const processor = await tinyasr({
    params: { lang: "en", known: " Tal " },
    emit: (_, __, item) => texts.push(item as TextItem),
    tinyasr: async (ask) => (await native.tinyasr!.run("card", ask)).events,
    bytes: noFiles,
    text: noFiles,
  } as Partial<NodeContext> as NodeContext);
  await processor.push("in", { t: 16_000, x: new Float32Array(8) });
  await processor.flush!();
  expect(asked.map((head) => head.do)).toEqual(["open", "push", "finish"]);
  expect(asked[0]).toMatchObject({ op: "tinyasr", node: "card", lang: "en", known: "Tal" });
  expect(texts.map(({ text, t0, final }) => [text, t0, final])).toEqual([
    ["hello", 1, false],
    ["Hello, Tal.", 1, true],
  ]);
});
