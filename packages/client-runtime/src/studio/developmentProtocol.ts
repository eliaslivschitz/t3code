import type {
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentStep,
} from "@t3tools/contracts/adaptiveDevelopment";

export interface StudioDevelopmentOps {
  /** Walk a draft locally. This never starts a workflow or invokes a step's tools. */
  "development.try": {
    readonly input: {
      readonly pipeline: AdaptiveDevelopmentPipeline;
      readonly outcomes: readonly ("next" | "revise")[];
    };
    readonly output: AdaptiveDevelopmentStep | null;
  };
}
