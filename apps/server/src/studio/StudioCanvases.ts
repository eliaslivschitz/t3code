import {
  ADAPTIVE_DEVELOPMENT_PUBLICATIONS,
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentPublication,
  DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE as original,
  reviseAdaptiveDevelopmentPipeline,
} from "@t3tools/contracts/adaptiveDevelopment";
import {
  STUDIO_CANVAS_MAX_LENGTH,
  StudioCanvas,
  StudioCanvasesError,
  type StudioCanvasesEvent,
  type StudioCanvasesPutResult,
} from "@t3tools/contracts/studioCanvases";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  canvasesBeyond,
  canvasKey,
  joinCanvases,
  withoutLongDeleted,
  type Canvases,
} from "@t3tools/shared/studioCanvases";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";

/** Everything together, in characters of the file. Every client that connects reads all of it. */
const MAX_FILE_LENGTH = 2_000_000;
const MAX_CANVASES = 500;

/**
 * The studio's own canvases, such as the pipelines of the phone's camera. This server has one copy
 * of several: a phone brings what it has, and carries what it finds here to the next server.
 */
export class StudioCanvases extends Context.Service<
  StudioCanvases,
  {
    /** Takes canvases in, and answers what is saved now of each. The newer version always stays. */
    readonly put: (
      canvases: readonly StudioCanvas[],
    ) => Effect.Effect<StudioCanvasesPutResult, StudioCanvasesError>;
    /** Everything, and then every change. */
    readonly changes: Stream.Stream<StudioCanvasesEvent, StudioCanvasesError>;
  }
>()("t3/studio/StudioCanvases") {}

const File = Schema.fromJsonString(Schema.Struct({ canvases: Schema.Array(Schema.Unknown) }));
const decodeFile = Schema.decodeUnknownOption(File);
const encodeFile = Schema.encodeEffect(File);
const decodeCanvas = Schema.decodeUnknownOption(StudioCanvas);

const fail = (message: string, cause?: unknown) => new StudioCanvasesError({ message, cause });

const isPublication = Schema.is(AdaptiveDevelopmentPublication);
const sameVersion = Schema.toEquivalence(AdaptiveDevelopmentPipeline);

// An executable history cannot fork into a second, automatically named canvas on a race.
function acceptsPublication(was: StudioCanvas | undefined, next: StudioCanvas) {
  if (was && Equal.equals(was.edits, next.edits)) return Equal.equals(was.value, next.value);
  if (was && Object.entries(was.edits).some(([who, at]) => (next.edits[who] ?? -1) < at))
    return false;
  const incoming = next.value;
  if (incoming === null) return next.id !== original.id;
  if (!isPublication(incoming) || incoming.id !== next.id) return false;
  const latest = incoming.versions.at(-1)!;
  if (!was?.value && next.id !== original.id)
    return incoming.versions.length === 1 && latest.version === 1;
  const previous = was?.value ?? { id: original.id, versions: [original] };
  if (!isPublication(previous) || previous.id !== next.id) return false;
  const past = previous.versions;
  if (
    past.length > incoming.versions.length ||
    past.some((p, i) => !sameVersion(p, incoming.versions[i]!))
  )
    return false;
  if (past.length === incoming.versions.length) return true;
  const current = past.at(-1)!;
  const expected = reviseAdaptiveDevelopmentPipeline(current, {
    ...latest,
    version: current.version,
  });
  return (
    incoming.versions.length === past.length + 1 &&
    expected !== undefined &&
    sameVersion(latest, expected)
  );
}

/** How many there are. A deleted one leaves only a mark behind, for the devices that still have it. */
const countOf = (canvases: Canvases) =>
  [...canvases.values()].filter(({ value }) => value !== null).length;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const config = yield* ServerConfig.ServerConfig;
  const file = path.join(config.stateDir, "studio-canvases.json");
  /** Undefined until somebody needs it. Then this server is the only one that writes the file. */
  const saved = yield* SubscriptionRef.make<Canvases | undefined>(undefined);

  const read = Effect.fn("StudioCanvases.read")(
    function* () {
      if (!(yield* fs.exists(file))) return new Map<string, StudioCanvas>();
      const found = decodeFile(yield* fs.readFileString(file));
      const items = Option.match(found, { onNone: () => [], onSome: (all) => all.canvases });
      const canvases = items.flatMap((item) => Option.toArray(decodeCanvas(item)));
      if (Option.isNone(found) || canvases.length < items.length) {
        const { mtime } = yield* fs.stat(file);
        // Named by when it was written, so that starting again before the next save adds no copy.
        const aside = `${file}.unread-${Option.match(mtime, { onNone: () => 0, onSome: (at) => at.getTime() })}`;
        // The next save replaces the file, so what cannot be read has to be safe before that.
        yield* fs.copyFile(file, aside);
        yield* Effect.logWarning("Some studio canvases could not be read. The file was kept.", {
          aside,
          unread: items.length - canvases.length,
        });
      }
      return new Map(canvases.map((canvas) => [canvasKey(canvas), canvas]));
    },
    Effect.mapError((cause) => fail("Could not read the saved canvases.", cause)),
  );
  const ready = SubscriptionRef.updateEffect(saved, (known) =>
    known ? Effect.succeed(known) : read(),
  );

  const put: StudioCanvases["Service"]["put"] = Effect.fn("StudioCanvases.put")(
    function* (arriving) {
      const large = arriving.find(
        ({ value }) => JSON.stringify(value).length > STUDIO_CANVAS_MAX_LENGTH,
      );
      if (large) return yield* fail(`The canvas ${large.id} is too large to save.`);
      yield* ready;
      return yield* SubscriptionRef.modifyEffect(saved, (known) =>
        Effect.gen(function* () {
          const before = known ?? new Map<string, StudioCanvas>();
          const published = new Set<string>();
          for (const canvas of arriving) {
            if (canvas.kind !== `named/${ADAPTIVE_DEVELOPMENT_PUBLICATIONS}`) continue;
            if (
              published.has(canvas.id) ||
              !acceptsPublication(before.get(canvasKey(canvas)), canvas)
            )
              return yield* fail(
                "Invalid or stale development version. Reload the current pipeline before publishing.",
              );
            published.add(canvas.id);
          }
          const all = withoutLongDeleted(
            joinCanvases(before, arriving),
            yield* Clock.currentTimeMillis,
          );
          const changed = canvasesBeyond(all, before);
          const touched = new Map([...arriving, ...changed].map((item) => [canvasKey(item), item]));
          const answer = {
            canvases: [...touched.keys()].flatMap((key) => all.get(key) ?? []),
          };
          if (changed.length === 0) return [answer, known] as const;
          const contents = yield* encodeFile({ canvases: [...all.values()] }).pipe(
            Effect.mapError((cause) => fail("Could not save the canvases.", cause)),
          );
          if (
            countOf(all) > Math.max(MAX_CANVASES, countOf(before)) ||
            contents.length > MAX_FILE_LENGTH
          )
            return yield* fail("There are too many canvases on this computer. Delete some first.");
          yield* writeFileStringAtomically({ filePath: file, contents }).pipe(
            Effect.provideContext(services),
            Effect.mapError((cause) => fail("Could not save the canvases.", cause)),
          );
          return [answer, all] as const;
        }),
      ).pipe(
        // A client that leaves must not stop this between the file and what everyone is told.
        Effect.uninterruptible,
      );
    },
  );

  const changes = Stream.unwrap(Effect.as(ready, SubscriptionRef.changes(saved))).pipe(
    Stream.mapAccum(
      (): Canvases | undefined => undefined,
      (before, all): readonly [Canvases | undefined, ReadonlyArray<StudioCanvasesEvent>] => {
        const canvases = canvasesBeyond(all ?? new Map(), before ?? new Map());
        return [
          all,
          before === undefined
            ? [{ type: "snapshot", canvases }]
            : canvases.length > 0
              ? [{ type: "changed", canvases }]
              : [],
        ];
      },
    ),
  );

  return StudioCanvases.of({ put, changes });
});

export const layer = Layer.effect(StudioCanvases, make);
