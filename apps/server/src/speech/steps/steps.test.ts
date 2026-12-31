import type { Tensors } from "@t3tools/sound-studio/chain";
import { expect, it } from "vite-plus/test";

import {
  concat,
  shape,
  shapeForAssistant,
  StepsDictation,
  type StepsReply,
} from "@t3tools/sound-studio/steps";

const nobody = () => Promise.reject(new Error("no model was expected"));
const node = (id: string, type = id, params = {}) => ({ id, type, params });
const wire = (from: string, to: string) => {
  const [a = "", out = "out"] = from.split(".");
  const [b = "", into = "in"] = to.split(".");
  return { from: a, out, to: b, in: into };
};
it("keeps the selected recognizer when the Studio also monitors the microphone locally", () => {
  for (const type of ["zipformer", "whisper"]) {
    const recognizer = {
      nodes: [node("words", type)],
      wires: [wire("mic", "words"), wire("words", "draft")],
    };
    const expected = shape(recognizer);
    expect(expected.problems).toEqual([]);
    expect(expected.graph.nodes.some((n) => n.type === type)).toBe(true);
    expect(
      shape({
        nodes: [...recognizer.nodes, node("phones", "listen")],
        wires: [...recognizer.wires, wire("mic", "phones")],
      }),
    ).toEqual(expected);
  }
});

const FRAME = 3_200;
const spoken = Float32Array.from({ length: 20 * FRAME }, (_, i) => (i % 997) / 1_000);

/** Hears speech in every frame until the given call, and fails from then on. */
const vadUntil = (calls: number) => {
  let called = 0;
  return async (): Promise<Tensors> => {
    if (++called > calls) throw new Error("the model broke");
    return { output: { type: "float32", data: Float32Array.of(1), dims: [1, 1] } };
  };
};

it("never repairs a disconnected assistant gate or replays raw sound when its detector fails", async () => {
  const steps = {
    nodes: [node("vad"), node("gate", "gate-audio", { before: 0 })],
    wires: [
      wire("mic", "vad"),
      wire("mic", "gate"),
      wire("vad", "gate.gate"),
      wire("gate", "engine"),
      wire("engine", "draft"),
    ],
  };
  for (const missing of steps.wires) {
    const disconnected = { ...steps, wires: steps.wires.filter((w) => w !== missing) };
    expect(shapeForAssistant(disconnected, "audio").graph.wires).toEqual([]);
  }
  const { graph, problems } = shapeForAssistant(steps, "audio");
  expect(problems).toEqual([]);
  const assistant = new StepsDictation(graph, "live", {
    assistant: true,
    run: vadUntil(8),
    bytes: nobody,
    drop: () => undefined,
    rewrite: nobody,
  });
  try {
    const first = await assistant.sound(spoken.slice(0, FRAME), false);
    expect(first.heard.some((sample) => sample !== 0)).toBe(true);
    await expect(assistant.sound(spoken.slice(FRAME, FRAME * 2), false)).rejects.toThrow(
      "the model broke",
    );
  } finally {
    await assistant.close();
  }
});

it("only permits a recorded keyword that gates all speech reaching a local assistant transcript", () => {
  const nodes = [
    node("keyword", "keyword", { who: "word" }),
    node("gate", "gate-audio"),
    node("zipformer"),
  ];
  const wires = [
    wire("mic", "keyword"),
    wire("mic", "gate"),
    wire("keyword.on", "gate.gate"),
    wire("gate", "zipformer"),
    wire("zipformer", "draft"),
  ];
  const voices = { word: { name: "word", word: true, sound: btoa("a".repeat(8_000)) } };
  expect(shapeForAssistant({ nodes, wires, voices }, "text").problems).toEqual([]);
  expect(shapeForAssistant({ nodes, wires }, "text").graph.wires).toEqual([]);
  expect(
    shapeForAssistant({ nodes, wires: [...wires, wire("mic", "zipformer")], voices }, "text").graph
      .wires,
  ).toEqual([]);
  expect(
    shapeForAssistant(
      {
        nodes: [...nodes, node("mix")],
        wires: [
          ...wires.filter((w) => w.to !== "zipformer"),
          wire("mic", "mix.a"),
          wire("gate", "mix.b"),
          wire("mix", "zipformer"),
        ],
        voices,
      },
      "text",
    ).graph.wires,
  ).toEqual([]);
});

it("reports local inference only for a model that returned during the trial", async () => {
  const graph = {
    nodes: [node("voice", "vad"), node("gate", "gate-audio")],
    wires: [
      wire("mic", "voice"),
      wire("mic", "gate"),
      wire("voice", "gate.gate"),
      wire("gate", "engine"),
      wire("engine", "draft"),
    ],
  };
  for (const success of [true, false]) {
    const trial = new StepsDictation(
      graph,
      "trial",
      {
        localDevice: "cpu",
        run: vadUntil(success ? 100 : 0),
        bytes: nobody,
        rewrite: nobody,
        drop: () => undefined,
      },
      [],
      true,
    );
    try {
      const result = await trial.sound(spoken.slice(0, FRAME), true);
      const ran = result.cards?.filter((c) => c.localRun);
      if (success)
        expect(ran).toMatchObject([{ id: "voice", localRun: { device: "cpu", models: ["vad"] } }]);
      else {
        expect(result.problems.some((p) => p.id === "voice")).toBe(true);
        expect(ran).toEqual([]);
      }
    } finally {
      await trial.close();
    }
  }
});

it("hears again what a step held when it failed in the middle of a dictation", async () => {
  // The gate holds a second back, so it dies with sound that nobody else has.
  const dictation = new StepsDictation(
    {
      nodes: [node("vad"), node("gate", "gate-audio")],
      wires: [
        wire("mic", "vad"),
        wire("mic", "gate"),
        wire("vad", "gate.gate"),
        wire("gate", "engine"),
        wire("engine", "draft"),
      ],
    },
    "d0",
    {
      run: vadUntil(70),
      bytes: async () => new Uint8Array(),
      drop: () => undefined,
      rewrite: nobody,
    },
  );
  const heard: Float32Array[] = [];
  const problems: string[] = [];
  for (let at = 0; at < spoken.length; at += FRAME) {
    const last = at + FRAME === spoken.length;
    const reply = await dictation.sound(spoken.slice(at, at + FRAME), last);
    heard.push(reply.heard);
    problems.push(...reply.problems.map(({ type }) => type));
  }
  expect(problems).toEqual(["vad"]);
  const all = concat(heard);
  expect(all.length).toBe(spoken.length);
  // The gate opens with a short fade; from there on it is the very sound that was spoken.
  expect(all.subarray(1_600)).toEqual(spoken.subarray(1_600));
  expect((await dictation.said("שלום עולם", "", true)).add).toBe("שלום עולם");
});

it("keeps sound that a step made too loud within what a recognition takes", async () => {
  const dictation = new StepsDictation(
    {
      nodes: [node("highpass")],
      wires: [wire("mic", "highpass"), wire("highpass", "engine"), wire("engine", "draft")],
    },
    "d0",
    { run: nobody, bytes: nobody, drop: () => undefined, rewrite: nobody },
  );
  // A filter that takes the level out of a full-scale square wave jumps to nearly twice as much.
  const square = Float32Array.from({ length: FRAME }, (_, i) => (i % 800 < 400 ? 1 : -1));
  const { heard } = await dictation.sound(square, true);
  expect(Math.max(...heard.map(Math.abs))).toBe(1);
});

it("asks the recognition from the first unwritten word when a transcription fails", async () => {
  const dictation = new StepsDictation(
    {
      nodes: [node("zipformer")],
      wires: [wire("mic", "zipformer"), wire("zipformer", "draft")],
    },
    "d0",
    {
      run: () => Promise.reject(new Error("the model broke")),
      bytes: async () => new TextEncoder().encode("a 0\nb 1\n"),
      drop: () => undefined,
      rewrite: nobody,
    },
  );
  const heard: Float32Array[] = [];
  for (let at = 0; at < spoken.length; at += FRAME)
    heard.push(
      (await dictation.sound(spoken.slice(at, at + FRAME), at + FRAME === spoken.length)).heard,
    );
  expect(concat(heard)).toEqual(spoken);
  const reply = await dictation.said("שלום", "", true);
  expect(reply).toMatchObject({ add: "שלום", usesEngine: true });
});

it("gives a rewriting step every word once, and lets the words go on when its model fails", async () => {
  const asked: [string, string][] = [];
  // The gate breaks in the middle, after the first words already wait for their rewriting.
  const dictation = new StepsDictation(
    {
      nodes: [node("vad"), node("gate-text"), node("short", "rewrite"), node("list", "rewrite")],
      wires: [
        wire("mic", "engine"),
        wire("mic", "vad"),
        wire("vad", "gate-text.gate"),
        wire("engine", "gate-text"),
        wire("gate-text", "short"),
        wire("short", "list"),
        wire("list", "draft"),
      ],
    },
    "d0",
    {
      run: vadUntil(70),
      bytes: async () => new Uint8Array(),
      drop: () => undefined,
      rewrite: async (step, text) => {
        asked.push([step, text]);
        if (step === "list") throw new Error("the model is away");
        return "קצר";
      },
    },
  );
  const said = ["אחת שתיים", "שלוש", "ארבע", "חמש"];
  const shown: string[] = [];
  for (const [i, text] of said.entries()) {
    for (let at = i * 5; at < i * 5 + 5; at++)
      await dictation.sound(spoken.slice(at * FRAME, (at + 1) * FRAME), at === 19);
    const reply = await dictation.said(text, "", false);
    expect(reply.add).toBe("");
    shown.push(reply.tentative);
  }
  expect(shown.at(-1)).toBe("אחת שתיים שלוש ארבע חמש");
  expect(shown[0]).toBe("אחת שתיים");
  const end = await dictation.said("", "", true);
  expect(asked).toEqual([
    ["short", "אחת שתיים שלוש ארבע חמש"],
    ["list", "קצר"],
  ]);
  expect(end).toMatchObject({
    add: "קצר",
    tentative: "",
    held: "",
    problems: [{ id: "list", type: "rewrite", message: "the model is away" }],
  });
});

it("never replays unverified sound when a required voice check is missing or fails", async () => {
  const graph = {
    nodes: [node("voiceprint", "voiceprint", { verify: true }), node("gate", "gate-audio")],
    wires: [
      wire("mic", "voiceprint"),
      wire("mic", "gate"),
      wire("voiceprint", "gate.gate"),
      wire("gate", "engine"),
      wire("engine", "draft"),
    ],
  };
  for (const left of [[], ["voiceprint"], ["gate"]]) {
    const dictation = new StepsDictation(
      graph,
      "verified",
      { run: nobody, bytes: nobody, drop: () => undefined, rewrite: nobody },
      left,
    );
    const first = await dictation.sound(spoken, false);
    expect(first.heard).toHaveLength(0);
    expect(first.usesEngine).toBe(false);
    expect((await dictation.sound(spoken, true)).heard).toHaveLength(0);
    await dictation.close();
  }
});

it("reports silence and a closed gate separately even when every wire carried data", async () => {
  const { graph } = shape({
    nodes: [node("vad"), node("gate", "gate-audio", { before: 0 })],
    wires: [
      wire("mic", "vad"),
      wire("mic", "gate"),
      wire("vad", "gate.gate"),
      wire("gate", "engine"),
      wire("engine", "draft"),
    ],
  });
  for (const [on, audio, expected] of [
    [0, spoken, "blocked"],
    [1, spoken, "open"],
    [1, new Float32Array(FRAME), "quiet"],
  ] as const) {
    const trial = new StepsDictation(
      graph,
      "trial",
      {
        run: async () => ({ output: { type: "float32", data: Float32Array.of(on), dims: [1, 1] } }),
        bytes: nobody,
        drop: () => undefined,
        rewrite: nobody,
      },
      [],
      true,
    );
    try {
      const reply = await trial.sound(audio.slice(0, FRAME), false);
      const first = (from: string) => reply.activity?.find((w) => w.from === from)?.readings?.[0];
      expect(first("vad")).toMatchObject({ at: 0, state: on ? "yes" : "no", value: on });
      expect(first("gate")).toMatchObject({ at: 0, state: expected });
      expect(reply.heard.some((x) => x !== 0)).toBe(expected === "open");
      expect(trial.progress()?.activity).toHaveLength(0);
    } finally {
      await trial.close();
    }
  }
});

it("keeps other-voices sink wired without mixing secondary speech into the draft", async () => {
  const graph = {
    nodes: [
      node("vad", "vad"),
      node("mine", "gate-text", { invert: false }),
      node("others", "gate-text", { invert: true }),
      node("other-voices", "other-voices"),
    ],
    wires: [
      wire("mic", "engine"),
      wire("mic", "vad"),
      wire("vad", "mine.gate"),
      wire("vad", "others.gate"),
      wire("engine", "mine"),
      wire("engine", "others"),
      wire("mine", "draft"),
      wire("others", "other-voices"),
    ],
  };
  const shaped = shape(graph);
  expect(shaped.problems).toEqual([]);
  expect(shaped.graph.nodes.some((n) => n.type === "other-voices")).toBe(true);
  expect(shaped.graph.wires.some((w) => w.to === "other-voices")).toBe(true);
  expect(shaped.graph.wires.some((w) => w.from === "others" && w.to === "draft")).toBe(false);
});

it("previews only the processed samples reaching the draft recognizer, even with a second voice channel", async () => {
  const { graph, problems } = shape({
    nodes: [
      node("volume", "gain", { auto: false, db: -12 }),
      node("mine", "zipformer"),
      node("others", "zipformer"),
      node("other-voices"),
    ],
    wires: [
      wire("mic", "volume"),
      wire("volume", "mine"),
      wire("mine", "draft"),
      wire("mic", "others"),
      wire("others", "other-voices"),
    ],
  });
  expect(problems).toEqual([]);
  const captured: Float32Array[] = [];
  const trial = new StepsDictation(graph, "caption", {
    recognitionAudio: (pcm) => captured.push(pcm),
    run: nobody,
    bytes: async () => new TextEncoder().encode("<blk> 0\na 1\n"),
    drop: () => {},
    rewrite: nobody,
  });
  try {
    const input = new Float32Array(512).fill(0.5);
    await trial.sound(input, false);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.length).toBe(input.length);
    expect(captured[0]?.at(-1)).toBeCloseTo(0.126, 2);
    expect(input[511]).toBe(0.5);
  } finally {
    await trial.close();
  }
});

it("holds one speaker frame, recovers a weak syllable and closes on another voice without extra inference", async () => {
  const block = new Float32Array(8000).fill(0.1);
  const graph = {
    nodes: [
      {
        ...node("check", "voiceprint", { continuous: true, span: 3.5, threshold: 0.35 }),
        voice: new Float32Array(16000).fill(0.2),
      },
      node("gate", "gate-audio", { before: 0 }),
    ],
    wires: [
      wire("mic", "check"),
      wire("check", "gate.gate"),
      wire("mic", "gate"),
      wire("gate", "engine"),
      wire("engine", "draft"),
    ],
  };
  // Two enrollment vectors, then weak speech, a strong match, a new speaker and a short final word.
  const similarities = [1, 1, 0.12, 1, 0, 0, 0, 0, 0, 0, 0, 1];
  const trial = new StepsDictation(graph, "continuous", {
    run: async (_key, _model, feeds) => {
      expect(feeds.x?.dims).toEqual([1, 50, 80]);
      const score = similarities.shift()!;
      return {
        output: {
          type: "float32",
          data: Float32Array.of(score, Math.sqrt(1 - score ** 2)),
          dims: [1, 2],
        },
      };
    },
    bytes: nobody,
    drop: () => {},
    rewrite: nobody,
  });
  try {
    expect((await trial.sound(block, false)).heard).toHaveLength(0);
    const word = await trial.sound(block, false);
    expect(word.problems).toEqual([]);
    expect(word.heard).toHaveLength(8000);
    expect(word.heard[7000]).toBeGreaterThan(0);
    expect((await trial.sound(block, false)).heard[7000]).toBeGreaterThan(0);
    // Fill the window with another speaker, then return to the enrolled voice.
    for (let i = 0; i < 6; i++) {
      const rejected = await trial.sound(block, false);
      expect(rejected.heard).toHaveLength(8000);
      expect(rejected.heard.some(Boolean)).toBe(false);
    }
    const end = await trial.sound(block.slice(0, 5000), true);
    expect(end.heard).toHaveLength(13000);
    expect(end.heard.slice(0, 8000).some(Boolean)).toBe(false);
    expect(end.heard.at(-1)).toBeGreaterThan(0);
    expect(similarities).toHaveLength(0);
  } finally {
    await trial.close();
  }
});

// My voice is a low tone and another person's a high one, so a recognizer can tell them apart.
const tone = (seconds: number, hz: number) =>
  Float32Array.from(
    { length: seconds * 16_000 },
    (_, i) => Math.sin((i * hz * Math.PI) / 8_000) / 2,
  );
const said = concat([tone(2, 500), tone(2.5, 5_000), tone(1.5, 500)]);
/**
 * Dictates that to a Zipformer that writes whose voice it hears, a tenth of a second at a time. The
 * clock is the test's own: every tenth comes `paceMs` after the one before it.
 */
async function dictateTones(
  early: boolean,
  check?: Record<string, boolean>,
  paceMs = 100,
  {
    sound = said,
    rehear,
    clean = false,
  }: { sound?: Float32Array; rehear?: { around: number }; clean?: boolean } = {},
) {
  // Two half-seconds of the saved voice, then every half-second of what is said.
  const checks = [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1],
    f32 = (data: Float32Array, dims: number[]) => ({ type: "float32" as const, data, dims }),
    clock = { ms: 0 },
    windows: { peek: boolean; mine: boolean; other: boolean }[] = [],
    heard: Float32Array[] = [],
    texts: string[] = [],
    replies: StepsReply[] = [];
  const dictation = new StepsDictation(
    {
      nodes: [
        ...(check
          ? [
              { ...node("check", "voiceprint", check), voice: tone(1, 500) },
              node("gate", "gate-audio", { before: 0 }),
            ]
          : []),
        ...(clean ? [node("clean", "gain", { auto: false, db: 0 })] : []),
        node("words", "zipformer", { early }),
      ],
      wires: [
        ...(check ? [wire("mic", "check"), wire("check", "gate.gate"), wire("mic", "gate")] : []),
        ...(clean ? [wire(check ? "gate" : "mic", "clean")] : []),
        wire(clean ? "clean" : check ? "gate" : "mic", "words"),
        wire("words", "draft"),
      ],
    },
    "d0",
    {
      now: () => clock.ms,
      recognitionAudio: (pcm) => heard.push(pcm),
      rehear,
      run: async (_key, model, feeds, options) => {
        if (model === "spk-base") {
          const same = checks.shift()!;
          return { output: f32(Float32Array.of(same, 1 - same), [1, 2]) };
        }
        if (model === "asr-dec") return { decoder_out: f32(new Float32Array(2), [1, 2]) };
        if (model === "asr-join") {
          const [voice, k] = feeds.encoder_out!.data as Float32Array,
            logit = new Float32Array(4);
          logit[voice && k! % 8 === 0 ? (voice === 1 ? 1 : 3) : 0] = 1;
          return { logit: f32(logit, [1, 4]) };
        }
        // Every fourth row of the window: silence, the low tone or the high one.
        const x = feeds.x!.data as Float32Array,
          out = new Float32Array(32 * 2);
        for (let k = 0; k < 32; k++) {
          const row = x.subarray(4 * k * 80, (4 * k + 1) * 80),
            top = row.indexOf(Math.max(...row));
          out.set([row[top]! < -10 ? 0 : top < 40 ? 1 : 2, k], k * 2);
        }
        const voices = out.filter((_, i) => i % 2 === 0);
        windows.push({
          peek: options.peek === true,
          mine: voices.includes(1),
          other: voices.includes(2),
        });
        return { encoder_out: f32(out, [1, 32, 2]) };
      },
      bytes: async () => new TextEncoder().encode("<blk> 0\n\u2581mine 1\n<sk> 2\n\u2581other 3\n"),
      drop: () => undefined,
      rewrite: nobody,
    },
  );
  try {
    for (let at = 0; at < sound.length; at += 1_600) {
      clock.ms += paceMs;
      const reply = await dictation.sound(sound.slice(at, at + 1_600), at + 1_600 === sound.length);
      texts.push(`${reply.add} ${reply.tentative}`.trim());
      replies.push(reply);
    }
  } finally {
    await dictation.close();
  }
  return {
    text: texts.join(" "),
    // How much was said before the first words were shown, in seconds.
    first: (texts.findIndex(Boolean) + 1) / 10,
    // Looks at a window that holds a voice.
    looks: windows.filter((w) => w.peek && (w.mine || w.other)).length,
    other: windows.some((w) => w.other),
    heard: concat(heard),
    written: replies.map(({ add }) => add).filter(Boolean),
    stretches: replies.flatMap((reply) => reply.rehear ?? []),
  };
}

it("gives an early draft nothing of a voice that the check did not let in", async () => {
  // Without the check, this recognizer does write what the other person says.
  const open = await dictateTones(true);
  expect(open.other).toBe(true);
  expect(open.text).toContain("other");
  // A check that decides on each half-second alone, and one that waits for the next to decide.
  for (const check of [{ verify: true }, { continuous: true }]) {
    const early = await dictateTones(true, check);
    expect(early.looks).toBeGreaterThan(0);
    expect(early.other).toBe(false);
    expect(early.text).toContain("mine");
    expect(early.text).not.toContain("other");
    expect(early.heard).toHaveLength(said.length);
    expect(early.heard.subarray(2 * 16_000, 4.5 * 16_000).some(Boolean)).toBe(false);
  }
  // The check judges half a second at a time, so the first words wait for it.
  const first = async (early: boolean) => (await dictateTones(early, { verify: true })).first;
  expect([open.first, await first(true), await first(false)]).toEqual([0.4, 0.5, 1.5]);
});

it("times an early draft by the clock of its host: sound that comes as it is said gets looks, a recording given at once gets none", async () => {
  expect((await dictateTones(true)).looks).toBeGreaterThan(0);
  expect((await dictateTones(true, undefined, 5)).looks).toBe(0);
});

it("gives every written word once to be heard again, with more sound than its gate let through", async () => {
  const long = concat(Array.from({ length: 10 }, () => said));
  const all = await dictateTones(false, undefined, 100, { sound: long, rehear: { around: 0.5 } });
  expect(all.stretches.length).toBeGreaterThan(1);
  expect(all.stretches.map(({ was }) => was).join(" ")).toBe(all.written.join(" "));

  const loud = (sound: Float32Array, from: number, to: number) =>
    sound.subarray(from * 16_000, to * 16_000).some(Boolean);
  // What is cleaned after the gate is as clipped as what comes straight from it.
  for (const clean of [false, true]) {
    const rehear = { around: 0.5 };
    const own = await dictateTones(false, { verify: true }, 100, { rehear, clean });
    const [stretch, another] = own.stretches;
    expect(another).toBeUndefined();
    expect(stretch!.was).toBe(own.written.join(" "));
    // The other voice speaks from 2 s to 4.5 s: a clipped word may go on for a moment, not more.
    expect([loud(own.heard, 2, 2.4), loud(stretch!.sound, 2, 2.4)]).toEqual([false, true]);
    expect(loud(stretch!.sound, 2.6, 3.9)).toBe(false);
  }
});
