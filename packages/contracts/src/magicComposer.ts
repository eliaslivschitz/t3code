import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { ProjectId, ThreadId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS = 4_000;

export const DEFAULT_MAGIC_COMPOSER_SETTINGS = {
  enabled: false,
  newThreadEnabled: false,
  minConfidence: 0.7,
  instructions: "",
} as const;

const MagicComposerSettingsFields = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  newThreadEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  minConfidence: Schema.Finite.check(
    Schema.isGreaterThanOrEqualTo(0.5),
    Schema.isLessThanOrEqualTo(0.95),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(0.7))),
  instructions: Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
});

const MagicComposerSettingsWithLegacySplitMode = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  newThreadEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  splitMode: Schema.optionalKey(Schema.String),
  minConfidence: Schema.Finite.check(
    Schema.isGreaterThanOrEqualTo(0.5),
    Schema.isLessThanOrEqualTo(0.95),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(0.7))),
  instructions: Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
});

export const MagicComposerSettings = MagicComposerSettingsWithLegacySplitMode.pipe(
  Schema.decodeTo(
    Schema.toType(MagicComposerSettingsFields),
    SchemaTransformation.transform({
      decode: ({ splitMode, ...rest }) => ({
        ...rest,
        enabled: splitMode === "off" ? false : rest.enabled,
      }),
      encode: (value) => value,
    }),
  ),
);
export type MagicComposerSettings = typeof MagicComposerSettings.Type;

export const MagicComposerSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  newThreadEnabled: Schema.optionalKey(Schema.Boolean),
  minConfidence: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0.5), Schema.isLessThanOrEqualTo(0.95)),
  ),
  instructions: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS)),
  ),
});
export type MagicComposerSettingsPatch = typeof MagicComposerSettingsPatch.Type;

export const MagicComposerEnvMode = Schema.Literals(["local", "worktree"]);
export type MagicComposerEnvMode = typeof MagicComposerEnvMode.Type;

export const MagicComposerAssessTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("existing"),
    threadId: ThreadId,
  }),
  Schema.Struct({
    kind: Schema.Literal("new"),
    projectId: Schema.optionalKey(ProjectId),
    envMode: Schema.optionalKey(MagicComposerEnvMode),
    explicitProject: Schema.optionalKey(Schema.Boolean),
    explicitModel: Schema.optionalKey(Schema.Boolean),
    explicitEffort: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type MagicComposerAssessTarget = typeof MagicComposerAssessTarget.Type;

export const MagicComposerAssessInput = Schema.Struct({
  text: Schema.String,
  target: MagicComposerAssessTarget,
  /** Optional dry-run override used by Settings "Try it". */
  dryRun: Schema.optionalKey(Schema.Boolean),
});
export type MagicComposerAssessInput = typeof MagicComposerAssessInput.Type;

export const MagicComposerSegment = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
});
export type MagicComposerSegment = typeof MagicComposerSegment.Type;

export const MagicComposerDraftFill = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  envMode: Schema.optionalKey(MagicComposerEnvMode),
  modelSelection: Schema.optionalKey(ModelSelection),
  effort: Schema.optionalKey(Schema.String),
});
export type MagicComposerDraftFill = typeof MagicComposerDraftFill.Type;

export const MagicComposerAssessResult = Schema.Struct({
  outcome: Schema.Literals(["send", "propose"]),
  segments: Schema.Array(MagicComposerSegment),
  fill: Schema.optionalKey(MagicComposerDraftFill),
  confidence: Schema.optionalKey(Schema.Number),
  engine: Schema.optionalKey(Schema.Literals(["jev", "gemini"])),
  latencyMs: Schema.Number,
  reason: Schema.optionalKey(Schema.String),
});
export type MagicComposerAssessResult = typeof MagicComposerAssessResult.Type;

export class MagicComposerOperationError extends Schema.TaggedError<MagicComposerOperationError>()(
  "MagicComposerOperationError",
  {
    message: Schema.String,
  },
) {}
