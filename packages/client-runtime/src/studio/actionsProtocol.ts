import type { StudioChange, StudioValues } from "./coreProtocol.ts";

/**
 * Commands of projects. Paths of `actions`: `general` for projects without a list of their own,
 * `project.<id>.actions` a list or null, `project.<id>.title` its name or null when it is gone (read
 * only), and `shortcuts`: an action shares its shortcut with the same action in other lists.
 */
export interface StudioActionOps {
  /** Like `settings.save`. It never runs anything. A shortcut goes away with the last of its actions. */
  "actions.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
}
export interface StudioActionTopics {
  readonly actions: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  /** How many actions each project has in a list of its own. `null` follows the general one. */
  readonly "actions.projects": {
    readonly input: null;
    readonly data: readonly { readonly id: string; readonly own: number | null }[];
  };
}
