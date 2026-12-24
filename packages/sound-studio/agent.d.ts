/**
 * What `@t3tools/sound-studio/agent` offers a server, written by hand because the page's own files
 * need the types of a browser. `src/agent.ts` takes its types from here, so they cannot part.
 */
import type { FromStudio, StudioChange, ToStudio } from "@t3tools/client-runtime/studio/protocol";

/** The way to `openStudioSession` and back. */
export interface StudioLine {
  send(message: FromStudio): void;
  /** Tells every message of the session from now on. */
  hear(on: (message: ToStudio) => void): void;
}
/** One edit of a canvas. Which fields it needs follows from `do`. */
export interface StudioStep {
  readonly do:
    | "set"
    | "add"
    | "remove"
    | "connect"
    | "disconnect"
    | "move"
    | "preset"
    | "create"
    | "delete";
  /** An id, a name from an earlier `add`, or a type or a title that only one card has. */
  readonly card?: string | undefined;
  readonly values?: Readonly<Record<string, unknown>> | undefined;
  readonly type?: string | undefined;
  /** What later steps call the new card. */
  readonly as?: string | undefined;
  /** A card, or one port of it as `card.port`. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly after?: string | undefined;
  readonly before?: string | undefined;
  /** Which ready-made canvas or change. */
  readonly title?: string | undefined;
}
export type StudioAnswer = Readonly<Record<string, unknown>>;
export interface StudioEdit {
  readonly feature: string;
  /** Empty in a feature with one canvas. */
  readonly canvas: string;
  /** The feature, and the canvas in it where it has many. */
  readonly title: string;
  /** What saving changes, in the words of the cards. */
  readonly changed: readonly string[];
  /** These have to be fixed before saving. */
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
  readonly notes: readonly string[];
  /** Whether this connection may save it. */
  readonly allowed: boolean;
  /** The saved values behind it, and where each of them is kept. */
  readonly changes: readonly (StudioChange & { readonly place: string })[];
  /** Saves it on top of what is saved by then. Answers why it did not, if it did not. */
  save(): Promise<{ readonly saved: boolean; readonly notes: readonly string[] }>;
}
/**
 * The canvases of the studio for someone without a screen. Everything starts from what is saved
 * when it is called. A rejection is an `Error` whose message says what is possible instead.
 */
export interface StudioAgent {
  list(feature?: string): Promise<StudioAnswer>;
  read(
    feature: string,
    canvas: string | undefined,
    cards: readonly string[] | undefined,
  ): Promise<StudioAnswer>;
  edit(
    feature: string,
    canvas: string | undefined,
    steps: readonly StudioStep[],
  ): Promise<StudioEdit>;
}
export declare function openStudioAgent(line: StudioLine): Promise<StudioAgent>;
