import type { StudioChange, StudioValues } from "./coreProtocol.ts";

export interface StudioCanvasOps {
  /** Like `settings.save`, for the canvases that a computer keeps for all devices of their owner. */
  "canvases.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
}
/**
 * `camera.pipelines` is a list in the shape that `phone` has. `named.` and a feature is a list of what
 * was saved there under a name, and `gone.` the ids of what is deleted, which nobody can save.
 * `extras.` and the id of a canvas is a list of its cards that no setting stands for.
 */
export interface StudioCanvasTopics {
  /** Without values when that computer runs an older T3 Code, which keeps none. */
  readonly canvases: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
}
