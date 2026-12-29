import type {
  MagicComposerAssessResult,
  MagicComposerBacktestResult,
  MagicComposerHistoryEntry,
  MagicComposerRun,
  MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";

import type { StudioChange, StudioValues } from "./coreProtocol.ts";

export interface StudioMagicOps {
  /** Asks where a message would go, without sending it. Real models answer. */
  "magic.try": {
    readonly input: {
      readonly text: string;
      /** The conversation it is written in, or none for the draft of a new one. */
      readonly threadId?: string;
      readonly projectId?: string;
      /** Changes that nobody saved yet, to see what they would do. */
      readonly settings?: MagicComposerSettingsPatch;
    };
    readonly output: MagicComposerAssessResult;
  };
  /** Newest first. */
  "magic.history": {
    readonly input: { readonly limit?: number };
    readonly output: readonly MagicComposerHistoryEntry[];
  };
  /** Compares its choices with what really happened to the last messages of a project. */
  "magic.backtest": {
    readonly input: { readonly projectId: string; readonly limit: number };
    readonly output: MagicComposerBacktestResult;
  };
  /**
   * Like `settings.save`, for the rules of one project or one chat. A rule that is saved as what it
   * follows anyway stops being its own, and an empty list at `own` clears all of them.
   */
  "magic.save": {
    readonly input: { readonly about: string; readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
}
export interface StudioMagicTopics {
  /** Which decision engine is chosen, and whether it has what it needs to answer. */
  readonly "magic.engine": {
    readonly input: null;
    readonly data: {
      readonly engine: "gemini" | "jev";
      readonly ready: boolean;
      /** The types of step that run on a drawn way there. Absent where none can be drawn. */
      readonly steps?: readonly string[];
    };
  };
  /**
   * The rules that hold in one place, by the paths of the settings: `project:<id>` or
   * `thread:<id>`. `own` lists the rules chosen there, or is `null` when the place is gone, and
   * `name` is what the place is called.
   */
  readonly "magic.rules": {
    readonly input: { readonly about: string; readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  /** The places that can have rules of their own, and how many each has. */
  readonly "magic.scopes": {
    readonly input: null;
    readonly data: {
      readonly projects: readonly {
        readonly id: string;
        readonly own: number;
        readonly key?: string;
        readonly title?: string;
      }[];
      /** The chats with rules of their own, and then the newest ones. */
      readonly threads: readonly {
        readonly id: string;
        readonly title: string;
        readonly projectId: string;
        readonly own: number;
      }[];
    };
  };
  /** The message that is being decided right now, whole after every step, or else the last one. */
  readonly "magic.runs": { readonly input: null; readonly data: MagicComposerRun };
}
