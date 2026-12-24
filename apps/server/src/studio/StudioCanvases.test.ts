import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { STUDIO_CANVAS_MAX_LENGTH, type StudioCanvas } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as StudioCanvases from "./StudioCanvases.ts";

const canvas = (id: string, name: string, edits: StudioCanvas["edits"]): StudioCanvas => ({
  kind: "camera",
  id,
  value: { id, name },
  by: "Phone",
  edits,
});

const layerTest = ServerConfig.layerTest(process.cwd(), { prefix: "t3-studio-canvases-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
/** A new start of the server over the same folder. */
const start = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  use.pipe(Effect.provide(Layer.fresh(StudioCanvases.layer)));

const snapshot = Effect.gen(function* () {
  const service = yield* StudioCanvases.StudioCanvases;
  const [first] = yield* service.changes.pipe(Stream.take(1), Stream.runCollect);
  return first!.canvases.map(({ id }) => id).sort();
});

it.layer(layerTest)("StudioCanvases", (it) => {
  it.effect("keeps canvases through a restart, and a broken file beside the new one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const file = path.join(stateDir, "studio-canvases.json");

      yield* start(
        Effect.gen(function* () {
          const service = yield* StudioCanvases.StudioCanvases;
          yield* Effect.forEach(
            ["a", "b", "c", "d"],
            (id) => service.put([canvas(id, id, { [id]: 1 })]),
            { concurrency: "unbounded" },
          );
          const large = canvas("e", "x".repeat(STUDIO_CANVAS_MAX_LENGTH), { e: 1 });
          yield* Effect.flip(service.put([large]));
        }),
      );
      assert.deepStrictEqual(yield* start(snapshot), ["a", "b", "c", "d"]);

      const { canvases } = JSON.parse(yield* fs.readFileString(file));
      yield* fs.writeFileString(
        file,
        JSON.stringify({ canvases: [...canvases.slice(1), { newer: "shape" }] }),
      );
      yield* start(
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* snapshot, ["b", "c", "d"]);
          const service = yield* StudioCanvases.StudioCanvases;
          yield* service.put([canvas("f", "f", { f: 1 })]);
        }),
      );
      assert.deepStrictEqual(yield* start(snapshot), ["b", "c", "d", "f"]);
      const aside = (yield* fs.readDirectory(stateDir)).filter((name) => name.includes(".unread-"));
      assert.strictEqual(aside.length, 1);
      assert.include(yield* fs.readFileString(path.join(stateDir, aside[0]!)), "newer");
    }),
  );
});
