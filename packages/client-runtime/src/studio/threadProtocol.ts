import type { StudioChange, StudioValues } from "./coreProtocol.ts";

export interface StudioThreadOps {
  /** Like `settings.save`, for what one chat has for itself. */
  "thread.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
}
/**
 * What one chat has for itself. A path is a key, a colon and the id of the chat, such as
 * `model:<id>`. The keys are `model`, `rights`, `page`, `map` and `settles`, and `null` is one that
 * this computer does not have.
 */
export interface StudioThreadTopics {
  readonly thread: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
}
