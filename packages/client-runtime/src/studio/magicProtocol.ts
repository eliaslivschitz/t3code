import type {
  MagicComposerAssessResult,
  MagicComposerBacktestResult,
  MagicComposerHistoryEntry,
  MagicComposerRun,
  MagicComposerSettingsPatch,
} from "@t3tools/contracts";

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
  /** The message that is being decided right now, whole after every step, or else the last one. */
  readonly "magic.runs": { readonly input: null; readonly data: MagicComposerRun };
}
