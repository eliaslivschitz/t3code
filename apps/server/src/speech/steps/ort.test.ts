import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeOrt } from "./ort.ts";

const varint = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...varint(n >>> 7)]);
/** One field of a protobuf message: a number, a string or a message inside it. */
const field = (id: number, value: number | string | readonly number[]): number[] => {
  if (typeof value === "number") return [id << 3, ...varint(value)];
  const bytes = typeof value === "string" ? [...new TextEncoder().encode(value)] : value;
  return [(id << 3) | 2, ...varint(bytes.length), ...bytes];
};
const oneFloat = (name: string) => [
  ...field(1, name),
  ...field(2, field(1, [...field(1, 1), ...field(2, field(1, field(1, 1)))])),
];
const op = (type: string, inputs: readonly string[], output: string) => [
  ...inputs.flatMap((name) => field(1, name)),
  ...field(2, output),
  ...field(4, type),
];
/** An ONNX model that adds up everything it was given, the way a streaming one remembers. */
const ADDER = Uint8Array.from([
  ...field(1, 8),
  ...field(8, field(2, 13)),
  ...field(7, [
    ...field(1, op("Add", ["x", "h"], "new_h")),
    ...field(1, op("Identity", ["new_h"], "y")),
    ...field(2, "adder"),
    ...["x", "h"].flatMap((name) => field(11, oneFloat(name))),
    ...["y", "new_h"].flatMap((name) => field(12, oneFloat(name))),
  ]),
]);

it.layer(NodeServices.layer)("the onnxruntime of the dictation thread", (it) => {
  it.effect("answers after a look exactly as if nobody had looked", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path,
        file = path.join(yield* fs.makeTempDirectoryScoped({ prefix: "steps-ort-" }), "adder.onnx");
      yield* fs.writeFile(file, ADDER);
      const { run } = makeOrt(import.meta.url, () => file);
      const ask = (node: string, x: number, look?: "on" | "afresh", first = false) =>
        Effect.promise(async () => {
          const out = await run(
            node,
            "adder",
            { x: { type: "float32", data: Float32Array.of(x), dims: [1] } },
            { carry: {}, reset: look ? look === "afresh" : first, ...(look && { peek: true }) },
          );
          return (out.y!.data as Float32Array)[0]!;
        });
      const heard = [1.5, 2.25, -4, 8.125],
        plain: number[] = [],
        between: number[] = [],
        // Before anything is kept, a look begins from nothing and leaves nothing.
        looks = [yield* ask("looked", 100, "on")];
      for (const [i, x] of heard.entries()) {
        plain.push(yield* ask("straight", x, undefined, i === 0));
        between.push(yield* ask("looked", x, undefined, i === 0));
        looks.push(yield* ask("looked", 100, "on"), yield* ask("looked", 100, "afresh"));
      }
      expect(between).toEqual(plain);
      expect(looks).toEqual([100, 101.5, 100, 103.75, 100, 99.75, 100, 107.875, 100]);
    }),
  );
});
