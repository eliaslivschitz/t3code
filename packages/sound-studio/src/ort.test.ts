import { expect, it } from "vite-plus/test";
import { runOn } from "./ort.ts";
import { f32, type Tensor } from "./types.ts";

/** A model that adds up everything it was given, the way a streaming one remembers. */
function adder(key: string) {
  let alive = 0,
    kept = 0;
  class Made {
    readonly type = "float32";
    readonly dims = [1];
    readonly data: Tensor["data"];
    readonly location: string;
    private freed = false;
    constructor(_type: string, data: Tensor["data"], _dims: readonly number[], location = "cpu") {
      this.data = data;
      this.location = location;
      if (location !== "cpu") alive++;
    }
    get value() {
      if (this.freed) throw new Error("a tensor that was freed is used");
      return (this.data as Float32Array)[0]!;
    }
    dispose() {
      if (!this.freed && this.location !== "cpu") alive--;
      this.freed = true;
    }
  }
  const session = {
    inputNames: ["x", "h"],
    inputMetadata: ["x", "h"].map((name) => ({ name, type: "float32", shape: [1] })),
    async run(feeds: Record<string, Made>) {
      const sum = Float32Array.of(feeds.x!.value + feeds.h!.value);
      // The memory stays on the graphics chip, where only the runner can free it.
      return { y: new Made("", sum, [1]), new_h: new Made("", sum, [1], "gpu-buffer") };
    },
  };
  return {
    alive: () => alive,
    async ask(x: number, look?: "on" | "afresh") {
      const out = await runOn(
        session,
        { Tensor: Made },
        key,
        { x: f32(Float32Array.of(x), [1]) },
        {
          carry: {},
          reset: look ? look === "afresh" : kept++ === 0,
          ...(look && { peek: true }),
        },
      );
      return (out.y!.data as Float32Array)[0]!;
    },
  };
}

it("answers after a look exactly as if nobody had looked, and frees what a look made", async () => {
  const straight = adder("straight"),
    looked = adder("looked"),
    heard = [1.5, 2.25, -4, 8.125];
  const plain: number[] = [],
    between: number[] = [],
    looks: number[] = [];
  for (const x of heard) plain.push(await straight.ask(x));
  // Before anything is kept, a look begins from nothing and leaves nothing.
  looks.push(await looked.ask(100, "on"));
  for (const x of heard) {
    between.push(await looked.ask(x));
    looks.push(await looked.ask(100, "on"), await looked.ask(100, "afresh"));
  }
  expect(between).toEqual(plain);
  expect(looks).toEqual([100, 101.5, 100, 103.75, 100, 99.75, 100, 107.875, 100]);
  expect([straight.alive(), looked.alive()]).toEqual([1, 1]);
});
