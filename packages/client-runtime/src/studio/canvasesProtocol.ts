import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import type { Json } from "./protocol.ts";

export interface StudioLocalShelf {
  readonly canvases: readonly Json[];
  readonly dropped: readonly string[];
}

export interface StudioLocalShelfUpdate {
  readonly feature: string;
  readonly put?: readonly Json[];
  readonly remove?: readonly string[];
  readonly drop?: readonly string[];
  readonly undrop?: readonly string[];
}

export interface StudioCanvasOps {
  /** Reads the device's own copy of a feature's named canvases. */
  "canvases.local.read": {
    readonly input: { readonly feature: string };
    readonly output: StudioLocalShelf | null;
  };
  /** Atomically updates the device's own copy of a feature's named canvases. */
  "canvases.local.update": {
    readonly input: StudioLocalShelfUpdate;
    readonly output: StudioLocalShelf;
  };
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
