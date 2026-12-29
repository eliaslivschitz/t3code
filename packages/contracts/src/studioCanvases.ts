import * as Schema from "effect/Schema";

import { ForwardCompatibleArray, NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const STUDIO_THREAD_PREFIX = "studio:";
export const studioThreadId = (id: string) => ThreadId.make(`${STUDIO_THREAD_PREFIX}${id}`);
export const isStudioThread = (id: string) => id.startsWith(STUDIO_THREAD_PREFIX);

/** How many characters of JSON one canvas may take. A server refuses more. */
export const STUDIO_CANVAS_MAX_LENGTH = 64_000;

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300));

/**
 * One saved canvas of the studio, such as a pipeline of the phone's camera. Every server and every
 * phone keeps its own copy, and `joinCanvases` makes two copies equal.
 */
export const StudioCanvas = Schema.Struct({
  /** What it is for, such as `camera`. A newer app may save kinds that this version does not know. */
  kind: Name,
  id: Name,
  /** What is saved, with its own `id` and `name`. Null once it is deleted, which is a change too. */
  value: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
  /** The computer or phone of the last change. */
  by: Schema.String.check(Schema.isMaxLength(300)),
  /**
   * The changes that this version holds: for each run of an app that made one, the time of its last.
   * Two versions of which neither holds the other were made apart, which a time alone cannot tell.
   */
  edits: Schema.Record(Schema.String, NonNegativeInt),
});
export type StudioCanvas = typeof StudioCanvas.Type;

export const StudioCanvasesSubscribeInput = Schema.Struct({});

/** The first event holds everything, also what was deleted. Later ones hold only what changed. */
export const StudioCanvasesEvent = Schema.Struct({
  type: Schema.Literals(["snapshot", "changed"]),
  canvases: ForwardCompatibleArray(StudioCanvas),
});
export type StudioCanvasesEvent = typeof StudioCanvasesEvent.Type;

export const StudioCanvasesPutInput = Schema.Struct({
  canvases: Schema.Array(StudioCanvas).check(Schema.isMaxLength(1000)),
});
export type StudioCanvasesPutInput = typeof StudioCanvasesPutInput.Type;

/** What the server has now of everything that arrived, and of every copy that came out of it. */
export const StudioCanvasesPutResult = Schema.Struct({
  canvases: ForwardCompatibleArray(StudioCanvas),
});
export type StudioCanvasesPutResult = typeof StudioCanvasesPutResult.Type;

export class StudioCanvasesError extends Schema.TaggedError<StudioCanvasesError>()(
  "StudioCanvasesError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}
