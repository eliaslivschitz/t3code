#!/usr/bin/env node
// Compares many ways through the dictation cards over recordings on this computer. The recordings
// and everything written from them hold what people said, so the results must stay out of the repo.
import * as NodeOS from "node:os";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { deviceDictationSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { filesOf } from "@t3tools/sound-studio/chain";
import * as Lab from "@t3tools/sound-studio/lab";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { makeOrt } from "../src/speech/steps/ort.ts";

class DictationLabError extends Schema.TaggedError<DictationLabError>()("DictationLabError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const Value = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);
const GridFile = Schema.fromJsonString(
  Schema.Array(
    Schema.Array(
      Schema.Struct({
        card: Schema.optionalKey(Schema.String),
        params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Value))),
      }),
    ),
  ),
);
const StepsFile = Schema.fromJsonString(
  Schema.Union([Schema.Struct({ speechSteps: SpeechSteps }), SpeechSteps]),
);
/** `[[12.5, 18], …]`: the seconds in which somebody else talks. */
const SpansFile = Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite])));
const isRun = (value: unknown): value is Lab.LabRun =>
  typeof value === "object" && value !== null && "v" in value && value.v === 1 && "set" in value;
const Json = Schema.fromJsonString(Schema.Unknown);
const readGrid = Schema.decodeEffect(GridFile),
  readSteps = Schema.decodeEffect(StepsFile),
  readSpans = Schema.decodeEffect(SpansFile),
  readJson = Schema.decodeOption(Json),
  writeJson = Schema.encodeEffect(Json);
const plain = (text: string) => text.replace(/^\uFEFF/, "");

/** The models of the server's own dictation, timed. */
function labHost(
  models: ReadonlyMap<string, string>,
  texts: ReadonlyMap<string, Uint8Array>,
): Lab.LabHost {
  const here = <T>(files: ReadonlyMap<string, T>, name: string) => {
      const file = files.get(name);
      if (file === undefined) throw new Error(`${name} is not on this computer`);
      return file;
    },
    { session, run, drop } = makeOrt(import.meta.url, (name) => here(models, name)),
    opened = new Set<string>(),
    now = () => performance.now();
  return {
    now,
    load: async (name) => {
      if (opened.has(name)) return 0;
      const began = now();
      await session(name);
      opened.add(name);
      return now() - began;
    },
    run,
    bytes: async (name) => here(texts, name),
    drop,
  };
}

const readCase = Effect.fn("readCase")(function* (folder: string, file: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    name = file.replace(/\.wav$/i, ""),
    beside = (ending: string) =>
      fs.readFileString(path.join(folder, name + ending)).pipe(Effect.option),
    bytes = yield* fs.readFile(path.join(folder, file)),
    samples = yield* Effect.try({
      try: () => Lab.wavSamples(bytes),
      catch: (cause) => new DictationLabError({ message: `${file}: ${String(cause)}`, cause }),
    }),
    reference = yield* beside(".txt"),
    marks = yield* beside(".json"),
    foreign = Option.isSome(marks) ? yield* readSpans(plain(marks.value)) : undefined;
  return {
    id: yield* Effect.promise(() => Lab.audioId(samples)),
    name,
    samples,
    ...(Option.isSome(reference) && { reference: plain(reference.value).trim() }),
    ...(foreign && { foreign }),
  } satisfies Lab.Case;
});

/** The pinned files of the cards that are on this computer, by their names in the studio. */
const findModels = Effect.fn("findModels")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    there = new Set(yield* fs.readDirectory(folder)),
    models = new Map<string, string>(),
    texts = new Map<string, Uint8Array>();
  const fileOf = (name: string, url: string) => `studio-${name}-${url.split("/").at(-1)}`;
  const missing = (node: Parameters<typeof filesOf>[0]) =>
    [...filesOf(node)].flatMap(([name, { url }]) =>
      there.has(`${fileOf(name, url)}.verified`) ? [] : [name],
    );
  const need = Effect.fn("need")(function* (steps: SpeechSteps) {
    for (const node of [...steps.nodes, { id: "vad", type: "vad", params: {} }])
      for (const [name, { url }] of filesOf(node)) {
        if (models.has(name) || texts.has(name)) continue;
        const file = path.join(folder, fileOf(name, url));
        if (file.endsWith(".onnx")) models.set(name, file);
        else texts.set(name, yield* fs.readFile(file));
      }
  });
  return { models, texts, missing, need };
});

/** Changes when anything that a result depends on does, so an old one is never taken for a new one. */
const codeOf = Effect.fn("codeOf")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    src = path.join(root, "packages/sound-studio/src"),
    files = (yield* fs.readDirectory(src))
      .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
      .concat("lab/run.ts", "../../../apps/server/src/speech/steps/ort.ts")
      .toSorted(),
    texts = yield* Effect.forEach(files, (f) => fs.readFileString(path.join(src, f)));
  return Lab.hash(texts.join("\0"));
});

const command = Command.make(
  "dictation-lab",
  {
    recordings: Argument.String("recordings").pipe(
      Argument.withDescription(
        "Folder of 16 kHz WAV files. NAME.txt is what was said; NAME.json is [[from, to], …], the seconds in which somebody else talks.",
      ),
    ),
    out: Flag.String("out").pipe(
      Flag.withDescription("Folder for the results and what can be resumed. Not in the repo."),
    ),
    steps: Flag.String("steps").pipe(
      Flag.withDescription("Settings or drawn steps to compare with. Only read."),
      Flag.optional,
    ),
    models: Flag.String("models").pipe(Flag.optional),
    grid: Flag.String("grid").pipe(
      Flag.withDescription("JSON of the cards and values to try instead of the built-in ones."),
      Flag.optional,
    ),
    voice: Flag.String("voice").pipe(
      Flag.withDescription("Id of the saved voice for cards that need one."),
      Flag.optional,
    ),
    most: Flag.Int("most").pipe(Flag.withDefault(Lab.MOST_COMBOS)),
  },
  Effect.fn("dictationLab")(function* (input) {
    const fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path,
      root = path.resolve(import.meta.dirname, "../../.."),
      home = path.join(NodeOS.homedir(), ".t3/userdata"),
      out = path.resolve(input.out),
      inside = path.relative(root, out);
    if (!inside.startsWith("..") && !path.isAbsolute(inside))
      return yield* new DictationLabError({
        message: "The results hold what people said. Choose a folder outside the repo.",
      });
    const saved = yield* readSteps(
        plain(
          yield* fs.readFileString(
            Option.getOrElse(input.steps, () => path.join(home, "settings.json")),
          ),
        ),
      ),
      drawn = "speechSteps" in saved ? saved.speechSteps : saved,
      base = deviceDictationSteps(drawn);
    if (base !== drawn)
      yield* Console.log("The saved steps use the computer's recognizer; the lab uses Zipformer.");
    const { models, texts, missing, need } = yield* findModels(
        Option.getOrElse(input.models, () => path.join(home, "speech/models")),
      ),
      matrix = Lab.matrix(base, {
        most: input.most,
        who: Option.getOrElse(input.voice, () => Object.keys(base.voices ?? {})[0] ?? ""),
        lacks: (type, params) => {
          const names = missing({ id: type, type, params });
          return names.length ? `חסר במחשב הזה: ${names.join(", ")}` : undefined;
        },
        ...(Option.isSome(input.grid) && {
          grid: yield* readGrid(plain(yield* fs.readFileString(input.grid.value))),
        }),
      });
    const given = yield* Effect.forEach(
      (yield* fs.readDirectory(input.recordings)).filter((f) => /\.wav$/i.test(f)).toSorted(),
      (file) => readCase(input.recordings, file),
    );
    if (!given.length)
      return yield* new DictationLabError({ message: `No WAV files in ${input.recordings}.` });
    const cases = Lab.distinct(given);
    for (const { id, name } of cases) {
      const copies = given.filter((one) => one.id === id && one.name !== name);
      if (copies.length)
        yield* Console.log(
          `Counted once: ${[name, ...copies.map((one) => one.name)].join(", ")} are the same sound.`,
        );
    }
    yield* Effect.forEach(matrix.combos, ({ steps }) => need(steps));
    yield* fs.makeDirectory(out, { recursive: true });

    const code = yield* codeOf(root),
      store = path.join(out, "heard.jsonl"),
      heard = new Map<string, Lab.Heard>();
    // A line that was cut when the last run stopped is heard again.
    for (const line of (yield* fs.readFileString(store).pipe(Effect.orElseSucceed(() => ""))).split(
      "\n",
    )) {
      const read = readJson(line);
      if (Option.isSome(read)) {
        const { key, heard: one } = read.value as { key: string; heard: Lab.Heard };
        heard.set(key, one);
      }
    }
    const host = labHost(models, texts),
      total = (matrix.combos.length + 1) * cases.length,
      run = Effect.runPromiseWith(yield* Effect.context<never>());
    yield* Console.log(
      `${matrix.combos.length} combinations over ${cases.length} recordings, ${matrix.dropped} left out by the limit.`,
    );
    // First, because nothing can be judged without it.
    const sources = new Map(
      yield* Effect.forEach(cases, (one) =>
        Effect.tryPromise({
          try: () => Lab.sourceOf(one, host),
          catch: (cause) => new DictationLabError({ message: String(cause), cause }),
        }).pipe(Effect.map((source) => [one.id, source] as const)),
      ),
    );
    let count = 0;
    yield* Effect.tryPromise({
      try: (signal) =>
        Lab.runLab({
          cases,
          combos: matrix.combos,
          code,
          host,
          done: new Set(heard.keys()),
          signal,
          keep: (key, one) => {
            heard.set(key, one);
            count++;
            return run(
              Effect.gen(function* () {
                if (!one.failed)
                  yield* fs.writeFileString(store, `${yield* writeJson({ key, heard: one })}\n`, {
                    flag: "a",
                  });
                yield* Console.log(
                  `${count}/${total} ${one.failed ?? `${(one.computeMs / 1000 / one.seconds).toFixed(3)}x`}`,
                );
              }),
            );
          },
        }),
      catch: (cause) => new DictationLabError({ message: String(cause), cause }),
    });
    const set = Lab.setOf(cases),
      runs = yield* Effect.forEach(
        (yield* fs.readDirectory(out)).filter((f) => /^lab-\d+\.json$/.test(f)),
        (file) => fs.readFileString(path.join(out, file)).pipe(Effect.map(readJson)),
      ),
      at = yield* Clock.currentTimeMillis,
      [cpu] = NodeOS.cpus(),
      result = Lab.summarize({
        cases,
        matrix,
        sources,
        heard,
        code,
        at,
        machine: `${cpu?.model.trim()} · ${NodeOS.availableParallelism()} threads · Node ${process.versions.node} · onnxruntime-node CPU`,
        previous: runs
          .flatMap((read) => (Option.isSome(read) && isRun(read.value) ? [read.value] : []))
          .filter((one) => one.set === set)
          .toSorted((a, b) => b.at - a.at)[0],
      }),
      file = path.join(out, `lab-${at}`);
    yield* fs.writeFileString(`${file}.json`, yield* writeJson(result));
    // Excel reads Hebrew from a CSV only behind a byte order mark.
    yield* fs.writeFileString(`${file}.csv`, `\uFEFF${Lab.csv(result)}`);
    yield* fs.writeFileString(`${file}.html`, Lab.html(result));
    const sure = result.sure.find((one) => one.combo === result.baseline);
    yield* Console.log(
      [
        `${result.verdict.kind}: ${result.verdict.reasons.join(" ")}`,
        ...(sure ? [Lab.toImprove(sure)] : []),
        `${file}.html`,
      ].join("\n"),
    );
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
