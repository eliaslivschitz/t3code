import type { ContinuityMemoryDiagnosticEvent } from "@t3tools/contracts/rpc";

import type { StudioChange, StudioValues } from "./coreProtocol.ts";

/** What was sent to one service: new facts, corrections and requests to forget. */
export interface StudioMemoryCopies {
  readonly waiting: number;
  readonly arrived: number;
  /** Tried many times. The server does not try these again. */
  readonly failed: number;
}
/** One time that facts were picked out or searched for. What they say stays on that computer. */
export type StudioMemoryEvent = Pick<
  ContinuityMemoryDiagnosticEvent,
  "id" | "at" | "kind" | "status" | "durationMs" | "itemCount" | "failedBackends" | "model"
>;

/**
 * Where a service runs, going by how it is set up: at an address inside that computer, at another
 * address, or as a program there, which may send on what it gets.
 */
export type StudioMemoryPlace = "inside" | "outside" | "program";

export interface StudioMemoryOps {
  /**
   * Follows the rules of `settings.save`, for `memory.honcho` and `memory.lobu`. A service that is
   * not set up there cannot be switched, and clearing one is refused: that would delete it.
   */
  "memory.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
  /** Reads `memory.state` again, because the server does not tell when it changes. */
  "memory.refresh": { readonly input: null; readonly output: null };
}
export interface StudioMemoryTopics {
  /** How each service is used: `always`, `on-demand` or `off`, and `null` when it is not set up. */
  readonly memory: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  /** Says where the words go that a service gets. `null` for one that is not set up. */
  readonly "memory.places": {
    readonly input: null;
    readonly data: Readonly<Record<"honcho" | "lobu", StudioMemoryPlace | null>>;
  };
  /** Never arrives where this device may not manage the providers of that computer. */
  readonly "memory.state": {
    readonly input: null;
    readonly data: {
      readonly facts: number;
      readonly copies: Readonly<Record<"honcho" | "lobu", StudioMemoryCopies>>;
      /** Newest first, since that computer started. */
      readonly events: readonly StudioMemoryEvent[];
    };
  };
}
