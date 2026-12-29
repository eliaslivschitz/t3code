import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ADAPTIVE_DEVELOPMENT_PUBLICATIONS,
  DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE as original,
} from "@t3tools/contracts/adaptiveDevelopment";
import { STUDIO_CANVAS_MAX_LENGTH, type StudioCanvas } from "@t3tools/contracts/studioCanvases";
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
  it.effect(
    "serializes concurrent publications, rejects rewritten history and preserves a restore after restart",
    () =>
      Effect.gen(function* () {
        const publish = (
          versions: readonly (typeof original)[],
          edits: StudioCanvas["edits"],
        ): StudioCanvas => ({
          kind: `named/${ADAPTIVE_DEVELOPMENT_PUBLICATIONS}`,
          id: original.id,
          value: { id: original.id, versions },
          edits,
          by: "Studio",
        });
        const second = { ...original, description: "Changed", version: 2 };
        const third = { ...original, version: 3 };
        yield* start(
          Effect.gen(function* () {
            const service = yield* StudioCanvases.StudioCanvases;
            yield* service.put([publish([original], { a: 1 })]);
            const results = yield* Effect.forEach(
              ["b", "c"],
              (who) =>
                Effect.result(service.put([publish([original, second], { a: 1, [who]: 2 })])),
              { concurrency: "unbounded" },
            );
            assert.strictEqual(results.filter((result) => result._tag === "Success").length, 1);
            const edits = { a: 3, b: 2, c: 2 };
            yield* Effect.flip(
              service.put([publish([original, { ...second, description: "Rewrite" }], edits)]),
            );
            yield* Effect.flip(
              service.put([publish([original, second, { ...third, entry: "missing" }], edits)]),
            );
            yield* service.put([publish([original, second, third], edits)]);
          }),
        );
        yield* start(
          Effect.gen(function* () {
            const service = yield* StudioCanvases.StudioCanvases;
            const [first] = yield* service.changes.pipe(Stream.take(1), Stream.runCollect);
            const stored = first!.canvases.filter(
              (c) => c.kind === `named/${ADAPTIVE_DEVELOPMENT_PUBLICATIONS}`,
            );
            assert.deepStrictEqual(
              stored.map((c) => c.value),
              [{ id: original.id, versions: [original, second, third] }],
            );
          }),
        );
      }).pipe(Effect.provide(Layer.fresh(layerTest))),
  );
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
