import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ContinuityMemoryService from "../../../continuityMemory/ContinuityMemoryService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ContinuityMemoryService.ContinuityMemoryService,
  ],
};

const MemoryKindSchema = Schema.Literals(["preference", "decision", "note"]);

const MemoryRememberTool = Tool.make("memory_remember", {
  ...shared,
  description:
    "Save or revise a durable personal preference, decision, or note in the owner's unified T3 continuity memory (syncs to Honcho and Lobu). Pass sourceRef to revise an existing memory.",
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
    kind: Schema.optionalKey(MemoryKindSchema),
    sourceRef: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    ),
  }),
  success: Schema.Struct({
    id: Schema.String,
    sourceRef: Schema.String,
    version: Schema.Number,
    kind: MemoryKindSchema,
    text: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileContinuityMemoryOff);

const MemoryForgetTool = Tool.make("memory_forget", {
  ...shared,
  description:
    "Forget a durable memory item by its id or sourceRef so it is immediately excluded from recall and retracted from backends.",
  parameters: Schema.Struct({
    idOrSourceRef: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  }),
  success: Schema.Struct({
    forgotten: Schema.Boolean,
    sourceRef: Schema.NullOr(Schema.String),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileContinuityMemoryOff);

const BackendSyncSchema = Schema.Struct({
  pending: Schema.Number,
  done: Schema.Number,
  failed: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
});

const MemoryStatusTool = Tool.make("memory_status", {
  ...shared,
  description:
    "Inspect continuity memory status for this thread: whether enabled, active item count, last turn recall outcome, and Honcho/Lobu sync queue health.",
  success: Schema.Struct({
    enabled: Schema.Boolean,
    activeCount: Schema.Number,
    lastTurn: Schema.NullOr(
      Schema.Struct({
        status: Schema.Literals(["injected", "no_match", "partial_failure", "disabled"]),
        failedBackends: Schema.Array(Schema.Literals(["honcho", "lobu"])),
        injectedIds: Schema.Array(Schema.String),
        bytes: Schema.Number,
      }),
    ),
    backends: Schema.Struct({
      honcho: BackendSyncSchema,
      lobu: BackendSyncSchema,
    }),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileContinuityMemoryOff);

export const ContinuityMemoryToolkit = Toolkit.make(
  MemoryRememberTool,
  MemoryForgetTool,
  MemoryStatusTool,
);
