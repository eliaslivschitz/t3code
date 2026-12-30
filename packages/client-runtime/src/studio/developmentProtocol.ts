import type {
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentStep,
} from "@t3tools/contracts/adaptiveDevelopment";

export type DevelopmentChoice = "next" | "revise" | "clarify" | "permission" | "evidence";
export interface StudioDevelopmentOps {
  /** A tool-free decision about one visit. Only the configured Decision Engine sees the prompt. */
  "development.decide": {
    readonly input: StudioDevelopmentOps["development.try"]["input"] & { readonly prompt: string };
    readonly output: {
      readonly choice: DevelopmentChoice;
      readonly model: string;
      readonly engine: string;
      readonly ms: number;
      readonly confidence: number;
      readonly next: AdaptiveDevelopmentStep | null;
    };
  };
  /** Walk a draft locally. This never starts a workflow or invokes a step's tools. */
  "development.try": {
    readonly input: {
      readonly pipeline: AdaptiveDevelopmentPipeline;
      readonly outcomes: readonly ("next" | "revise")[];
    };
    readonly output: AdaptiveDevelopmentStep | null;
  };
}
