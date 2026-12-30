import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import {
  CommandId,
  EnvironmentId,
  ForwardCompatibleArray,
  IsoDateTime,
  MessageId,
  NonBlankString,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { DECISION_ENGINE_LIMITS } from "./decisionEngine.ts";
import {
  AnsweredDecisionQuestion,
  DECISION_QUESTION_MAX_CHARS,
  DecisionQuestionFields,
} from "./decisionQuestion.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "./orchestrationV2WorkspaceStrategy.ts";

export const MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS = 4_000;
export const MAGIC_COMPOSER_NOTE_MAX_CHARS = 600;
export const MAGIC_COMPOSER_MAX_ROTATION_ENTRIES = 64;
export const MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS = 8;
const MAGIC_COMPOSER_MAX_QUESTIONS = 12;
/** The studio shows an answer in a place of its own, so more than this could not be edited there. */
const MAGIC_COMPOSER_MAX_ANSWERS = 6;
const MAGIC_COMPOSER_MAX_STEPS = 60;
const MAGIC_COMPOSER_MAX_WIRES = 200;
/** How many open threads of each project a step can be offered, unless its owner wants fewer. */
const MAGIC_COMPOSER_MAX_THREADS = 40;
/** Maximum `setTimeout` delay. `0` shows no timer. */
const MAGIC_COMPOSER_MAX_UNDO_MS = 2_147_483_647;
export const MAGIC_COMPOSER_RULES_REVISION_MAX_CHARS = 128;
const MAGIC_COMPOSER_STAGE_MAX_CHARS = 64;

/** High-cost autonomous run modes are opt-in and start off in `DEFAULT_MAGIC_COMPOSER_EFFORTS`. */
export const MAGIC_COMPOSER_EFFORT_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "ultracode",
  "ultrathink",
  "persistent",
] as const;
const DEFAULT_MAGIC_COMPOSER_EFFORTS: ReadonlyArray<string> = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const Instructions = Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS));
const ActionId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const PreparedId = Schema.String.check(Schema.isMinLength(32), Schema.isMaxLength(128));
const RouteTaskId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const uniqueStrings = Schema.makeFilter((values: ReadonlyArray<string>) =>
  new Set(values).size === values.length ? true : "entries must be unique",
);
const Confidence = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1),
);
const MagicComposerParticipant = Schema.Literals(["agent", "engine"]);
const MagicComposerPipeline = Schema.Array(MagicComposerParticipant).check(Schema.isMinLength(1));
const MagicComposerDestinationKind = Schema.Literals(["here", "thread", "new", "fork", "sideChat"]);
const AllowedDestinations = Schema.Array(MagicComposerDestinationKind).check(Schema.isMaxLength(5));
/** Clients decode saved settings to connect, so a newer server's destination must not reject them. */
const SavedDestinations = ForwardCompatibleArray(MagicComposerDestinationKind);
const UndoMs = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: MAGIC_COMPOSER_MAX_UNDO_MS }),
);
const SkipShortFollowUpWords = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }));
const RulesRevision = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MAGIC_COMPOSER_RULES_REVISION_MAX_CHARS),
);
const DecisionStage = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MAGIC_COMPOSER_STAGE_MAX_CHARS),
);
const DecisionModelId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DECISION_ENGINE_LIMITS.nameChars),
);
const MagicComposerTextRange = Schema.Struct({
  start: NonNegativeInt,
  end: NonNegativeInt,
});
const MagicComposerTextRanges = Schema.Array(MagicComposerTextRange);
const DetailLevel = Schema.Literals(["compact", "expanded"]);
const MagicComposerUndoAction = Schema.Literals(["keepDraft", "sendHere"]);
const MagicComposerOnNoDecision = Schema.Literals(["hold", "continue"]);
const MagicComposerOnDependency = Schema.Literals(["hold", "together", "review"]);
/** Optional rules from the UI or an authorized caller. Absence means unset. */
const MagicComposerPolicyKeys = {
  undoAction: Schema.optionalKey(MagicComposerUndoAction),
  onNoDecision: Schema.optionalKey(MagicComposerOnNoDecision),
  onDependency: Schema.optionalKey(MagicComposerOnDependency),
};

export const MagicComposerModelTier = Schema.Literals(["light", "standard", "strong"]);
export type MagicComposerModelTier = typeof MagicComposerModelTier.Type;

export const MagicComposerRotationEntry = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  /** The user's "when to use this model" note, sent to the Decision Engine. */
  note: Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_NOTE_MAX_CHARS)),
  /** Retained for older settings; current routing uses allowedEfforts and the model's options. */
  effort: Schema.NullOr(TrimmedNonEmptyString),
  /** Model strength tier used by Magic Composer routing and the pre-main verification gate. */
  tier: Schema.optionalKey(MagicComposerModelTier),
});
export type MagicComposerRotationEntry = typeof MagicComposerRotationEntry.Type;

const ModelRotation = Schema.Array(MagicComposerRotationEntry).check(
  Schema.isMaxLength(MAGIC_COMPOSER_MAX_ROTATION_ENTRIES),
);
const SystemProjectIds = Schema.Array(TrimmedNonEmptyString).check(
  Schema.isMaxLength(MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS),
);
const AllowedEfforts = Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(16));

const QuestionPlace = {
  ...DecisionQuestionFields,
  /**
   * The place in `pipeline` of the stage it stands before, or `null` after all of them. A place
   * past the end counts as `null`, so an app that only knows the pipeline cannot break the order.
   */
  before: Schema.NullOr(NonNegativeInt),
};
/** What an answer does to the stages after the question, for the whole message. */
export const MagicComposerAnswerEffect = Schema.Union([
  Schema.TaggedStruct("nothing", {}),
  /** Only these kinds of destination are left. */
  Schema.TaggedStruct("destinations", {
    kinds: Schema.Array(MagicComposerDestinationKind).check(Schema.isMinLength(1), uniqueStrings),
  }),
  /** Its `magicComposerProjectKey`, or its id, which belongs to one of the user's machines. */
  Schema.TaggedStruct("project", { project: TrimmedNonEmptyString }),
  Schema.TaggedStruct("model", { modelSelection: ModelSelection }),
  /** A line that the stages read like one of the owner's own instructions. */
  Schema.TaggedStruct("tell", {
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(DECISION_QUESTION_MAX_CHARS)),
  }),
  Schema.TaggedStruct("confirm", {}),
]);
export type MagicComposerAnswerEffect = typeof MagicComposerAnswerEffect.Type;

export const MagicComposerAnswer = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  effect: MagicComposerAnswerEffect,
});
export type MagicComposerAnswer = typeof MagicComposerAnswer.Type;

/** A question to the Decision Engine about the message, on its way through the pipeline. */
export const MagicComposerQuestion = Schema.Union([
  /** Where does each task start? Splits the message there, unless something split it before. */
  Schema.TaggedStruct("split", {
    ...QuestionPlace,
    /** What counts as a task, in the owner's words. Empty for the usual meaning. */
    rule: Schema.String.check(Schema.isMaxLength(DECISION_QUESTION_MAX_CHARS)),
  }),
  Schema.TaggedStruct("choice", {
    ...QuestionPlace,
    ask: TrimmedNonEmptyString.check(Schema.isMaxLength(DECISION_QUESTION_MAX_CHARS)),
    answers: Schema.Array(MagicComposerAnswer).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(MAGIC_COMPOSER_MAX_ANSWERS),
    ),
  }),
]);
export type MagicComposerQuestion = typeof MagicComposerQuestion.Type;
const Questions = Schema.Array(MagicComposerQuestion).check(
  Schema.isMaxLength(MAGIC_COMPOSER_MAX_QUESTIONS),
  Schema.makeFilter((questions: ReadonlyArray<{ readonly id: string }>) =>
    new Set(questions.map(({ id }) => id)).size === questions.length
      ? true
      : "questions must have ids of their own",
  ),
);
/** A question that this version cannot read is left out, and neither blocks a message nor a client. */
const SavedQuestions = ForwardCompatibleArray(MagicComposerQuestion);

const StepName = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const StepText = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS)),
);
const StepModel = Schema.optionalKey(Schema.NullOr(ModelSelection));
const QuestionRules = {
  sure: Schema.optionalKey(Confidence),
  unsure: Schema.optionalKey(DecisionQuestionFields.unsure),
};
/**
 * What each type of step remembers; `MAGIC_COMPOSER_STEPS` fills in what is absent. A step goes on
 * through `out`, unless it says otherwise here. What gives information does so through `know`.
 */
export const MagicComposerStepParams = {
  /** From here on, the steps know what is wired into it, and nothing from an earlier one. */
  context: Schema.Struct({
    threads: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAGIC_COMPOSER_MAX_THREADS })),
    ),
    /** Whether the latest message of each thread is told too. */
    previews: Schema.optionalKey(Schema.Boolean),
  }),
  /** The message waits this many seconds for it, and goes on without it after that. */
  memory: Schema.Struct({
    wait: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 10 }))),
  }),
  guide: Schema.Struct({ all: StepText, projects: StepText, models: StepText }),
  projects: Schema.Struct({ list: Schema.optionalKey(SystemProjectIds) }),
  models: Schema.Struct({
    list: Schema.optionalKey(ModelRotation),
    /** `null` for the usual ones. */
    efforts: Schema.optionalKey(Schema.NullOr(AllowedEfforts)),
  }),
  /** Both deciding steps go on through `failed` when they gave no decision. */
  engine: Schema.Struct({
    /** What it leaves alone stays as decided before it, or else here and the first of the models. */
    picks: Schema.optionalKey(Schema.Literals(["both", "where", "model"])),
    /** Read by this step alone. */
    tell: StepText,
  }),
  agent: Schema.Struct({
    model: StepModel,
    tell: StepText,
    splits: Schema.optionalKey(Schema.Boolean),
  }),
  split: Schema.Struct({ rule: StepText, ...QuestionRules }),
  /** Goes on through `a1` to `a6` after that answer, when something is wired there. */
  question: Schema.Struct({
    ask: StepText,
    answers: Schema.optionalKey(
      Schema.Array(MagicComposerAnswer).check(Schema.isMaxLength(MAGIC_COMPOSER_MAX_ANSWERS)),
    ),
    ...QuestionRules,
  }),
  /** Goes on through `yes` or `no`. Asks nobody. */
  check: Schema.Struct({
    what: Schema.optionalKey(Schema.Literals(["short", "has", "tasks", "to", "project", "agent"])),
    /** `short`: at most this many words. */
    words: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))),
    /** `has`: any of these, each on a line of its own. */
    text: StepText,
    /** `to`: every task goes to one of these by now. */
    kinds: Schema.optionalKey(AllowedDestinations),
    /** `project`: written in this one, by its name in the rules. */
    project: Schema.optionalKey(Schema.String),
  }),
  /** Does what an answer would do, without asking. */
  set: Schema.Struct({ effect: Schema.optionalKey(MagicComposerAnswerEffect) }),
  /** A model writes the message anew by these words. */
  rewrite: Schema.Struct({ ask: StepText, model: StepModel }),
  linked: Schema.Struct({
    onDependency: Schema.optionalKey(Schema.NullOr(MagicComposerOnDependency)),
  }),
  /** Pass-through marker: records question-like messages for the unified Questions view. */
  trackQuestion: Schema.Struct({
    rule: StepText,
    minWords: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  /**
   * Not sure enough: goes on through `unsure` when something is wired there, and what comes next
   * decides anew. Else it goes on through `out`, and the owner is asked before anything is sent.
   */
  gate: Schema.Struct({
    always: Schema.optionalKey(Schema.Boolean),
    sure: Schema.optionalKey(Confidence),
  }),
};
export type MagicComposerStepType = keyof typeof MagicComposerStepParams;
export type MagicComposerStepRules = {
  readonly [Type in MagicComposerStepType]: Required<
    (typeof MagicComposerStepParams)[Type]["Type"]
  >;
};

/**
 * The way of a message as its owner drew it. It begins at `from-thread` or `from-draft`, and ends
 * at `send`, at `straight` (where it was written, unchecked) or at `stay` (in the composer), each a
 * step of that id and type. A server passes over a type it does not know.
 */
export const MagicComposerFlow = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      id: StepName,
      type: StepName,
      x: Schema.optionalKey(Schema.Finite),
      y: Schema.optionalKey(Schema.Finite),
      params: Schema.Record(Schema.String, Schema.Json),
    }),
  ).check(
    Schema.isMaxLength(MAGIC_COMPOSER_MAX_STEPS),
    Schema.makeFilter((nodes: ReadonlyArray<{ readonly id: string }>) =>
      new Set(nodes.map(({ id }) => id)).size === nodes.length
        ? true
        : "steps must have ids of their own",
    ),
  ),
  wires: Schema.Array(
    Schema.Struct({ from: StepName, out: StepName, to: StepName, in: StepName }),
  ).check(Schema.isMaxLength(MAGIC_COMPOSER_MAX_WIRES)),
});
export type MagicComposerFlow = typeof MagicComposerFlow.Type;
/** The steps that a message went through, in order, by their ids. */
const TakenPath = Schema.Array(StepName);

/** What a question of the owner did to one message. */
export const MagicComposerAnsweredQuestion = Schema.Struct({
  ...AnsweredDecisionQuestion.fields,
  /** What the answer was meant to do, also when it did not count. */
  effect: Schema.optionalKey(
    Schema.Literals(["split", "nothing", "destinations", "project", "model", "tell", "confirm"]),
  ),
});
export type MagicComposerAnsweredQuestion = typeof MagicComposerAnsweredQuestion.Type;
const AnsweredQuestions = ForwardCompatibleArray(MagicComposerAnsweredQuestion);

export const DEFAULT_MAGIC_COMPOSER_SETTINGS = {
  enabled: false,
  newThreadEnabled: false,
  detailLevel: "compact" as const,
  autoConfidence: 0.85,
  instructions: "",
  projectInstructions: "",
  modelInstructions: "",
  systemProjectIds: [] as ReadonlyArray<string>,
  modelRotation: [] as ReadonlyArray<MagicComposerRotationEntry>,
  allowedEfforts: DEFAULT_MAGIC_COMPOSER_EFFORTS,
};

const MagicComposerSettingsFields = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  newThreadEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Run dry-run routing in the background on real user sends without blocking or rerouting them. */
  shadowMode: Schema.optionalKey(Schema.Boolean),
  /** Skip Magic Composer on existing-thread replies with at most this many words. */
  skipShortFollowUpWords: Schema.optionalKey(SkipShortFollowUpWords),
  detailLevel: DetailLevel.pipe(Schema.withDecodingDefault(Effect.succeed("compact"))),
  /** At or above this, a routing plan runs on its own behind an undo chip; below it, you confirm. */
  autoConfidence: Confidence.pipe(Schema.withDecodingDefault(Effect.succeed(0.85))),
  instructions: Instructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  projectInstructions: Instructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  modelInstructions: Instructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /**
   * Projects any thread may hand work to, such as T3 Code itself for bugs found while working
   * elsewhere. Each by its `magicComposerProjectKey`, or by its id on one machine.
   */
  systemProjectIds: SystemProjectIds.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  modelRotation: ModelRotation.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  allowedEfforts: AllowedEfforts.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_MAGIC_COMPOSER_EFFORTS)),
  ),
  /** Ordered stages. Repeats are allowed. Absence means no saved pipeline. */
  pipeline: Schema.optionalKey(MagicComposerPipeline),
  /** Says more than the rules around it can, and then stands in place of them. */
  flow: Schema.optionalKey(MagicComposerFlow),
  /** In the order they are asked. Absence means the built-in split, and empty means no questions. */
  questions: Schema.optionalKey(SavedQuestions),
  /** `null` clears a saved agent model. Absence means unset. */
  agentModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  requireConfirmation: Schema.optionalKey(Schema.Boolean),
  undoMs: Schema.optionalKey(UndoMs),
  useMemory: Schema.optionalKey(Schema.Boolean),
  recordTasks: Schema.optionalKey(Schema.Boolean),
  openDestination: Schema.optionalKey(Schema.Boolean),
  /** Empty allows no destinations. Absence means unset, not every destination. */
  allowedDestinations: Schema.optionalKey(SavedDestinations),
  ...MagicComposerPolicyKeys,
});

const MagicComposerSettingsInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  newThreadEnabled: Schema.optional(Schema.Boolean),
  shadowMode: Schema.optionalKey(Schema.Boolean),
  skipShortFollowUpWords: Schema.optionalKey(SkipShortFollowUpWords),
  detailLevel: Schema.optional(DetailLevel),
  splitMode: Schema.optional(Schema.String),
  /** Retired: one threshold now decides between confirming and routing on its own. */
  minConfidence: Schema.optional(Schema.Finite),
  autoConfidence: Schema.optional(Schema.Finite),
  instructions: Schema.optional(Schema.String),
  projectInstructions: Schema.optional(Schema.String),
  modelInstructions: Schema.optional(Schema.String),
  systemProjectIds: Schema.optional(Schema.Array(Schema.String)),
  modelRotation: Schema.optional(Schema.toEncoded(ModelRotation)),
  allowedEfforts: Schema.optional(Schema.Array(Schema.String)),
  pipeline: Schema.optionalKey(MagicComposerPipeline),
  flow: Schema.optionalKey(MagicComposerFlow),
  questions: Schema.optionalKey(Schema.toEncoded(SavedQuestions)),
  agentModelSelection: Schema.optionalKey(Schema.NullOr(Schema.toEncoded(ModelSelection))),
  requireConfirmation: Schema.optionalKey(Schema.Boolean),
  undoMs: Schema.optionalKey(UndoMs),
  useMemory: Schema.optionalKey(Schema.Boolean),
  recordTasks: Schema.optionalKey(Schema.Boolean),
  openDestination: Schema.optionalKey(Schema.Boolean),
  allowedDestinations: Schema.optionalKey(Schema.toEncoded(SavedDestinations)),
  ...MagicComposerPolicyKeys,
});

// Decode into the defaulted struct (not `Schema.toType(...)`) so sparse writes
// after `stripDefaultServerSettings` still encode cleanly to settings.json.
export const MagicComposerSettings = MagicComposerSettingsInput.pipe(
  Schema.decodeTo(
    MagicComposerSettingsFields,
    SchemaTransformation.transform({
      decode: ({ splitMode, minConfidence: _retired, ...rest }) => ({
        ...rest,
        ...(splitMode === "off" ? { enabled: false } : {}),
      }),
      encode: (value) => value,
    }),
  ),
);
export type MagicComposerSettings = typeof MagicComposerSettings.Type;

export const MagicComposerSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  newThreadEnabled: Schema.optionalKey(Schema.Boolean),
  shadowMode: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  skipShortFollowUpWords: Schema.optionalKey(Schema.NullOr(SkipShortFollowUpWords)),
  detailLevel: Schema.optionalKey(DetailLevel),
  autoConfidence: Schema.optionalKey(Confidence),
  instructions: Schema.optionalKey(Instructions),
  projectInstructions: Schema.optionalKey(Instructions),
  modelInstructions: Schema.optionalKey(Instructions),
  systemProjectIds: Schema.optionalKey(SystemProjectIds),
  modelRotation: Schema.optionalKey(ModelRotation),
  allowedEfforts: Schema.optionalKey(AllowedEfforts),
  pipeline: Schema.optionalKey(Schema.NullOr(MagicComposerPipeline)),
  flow: Schema.optionalKey(Schema.NullOr(MagicComposerFlow)),
  questions: Schema.optionalKey(Schema.NullOr(Questions)),
  agentModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  requireConfirmation: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  undoMs: Schema.optionalKey(Schema.NullOr(UndoMs)),
  useMemory: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  recordTasks: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  openDestination: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  allowedDestinations: Schema.optionalKey(Schema.NullOr(AllowedDestinations)),
  undoAction: Schema.optionalKey(Schema.NullOr(MagicComposerUndoAction)),
  onNoDecision: Schema.optionalKey(Schema.NullOr(MagicComposerOnNoDecision)),
  onDependency: Schema.optionalKey(Schema.NullOr(MagicComposerOnDependency)),
});
export type MagicComposerSettingsPatch = typeof MagicComposerSettingsPatch.Type;

export const MagicComposerOverride = MagicComposerSettingsPatch;
export type MagicComposerOverride = MagicComposerSettingsPatch;

export const MagicComposerSettingSource = Schema.Literals([
  "global",
  "project",
  "thread",
  "policy",
]);
export type MagicComposerSettingSource = typeof MagicComposerSettingSource.Type;

/** When the user last changed each rule. */
export const MagicComposerChangedAt = Schema.Struct(
  Record.map(MagicComposerSettingsFields.fields, () => Schema.optionalKey(IsoDateTime)),
);
export type MagicComposerChangedAt = typeof MagicComposerChangedAt.Type;

/**
 * One machine's copy of the user's rules. The rules belong to the user, so the newest change of
 * each rule wins on every machine. A rule this version does not know is dropped with its time.
 */
export const MagicComposerCopy = Schema.Struct({
  magicComposer: MagicComposerSettings,
  magicComposerChangedAt: Schema.optionalKey(MagicComposerChangedAt),
});
export type MagicComposerCopy = typeof MagicComposerCopy.Type;

export const MagicComposerEnvMode = Schema.Literals(["local", "worktree"]);
export type MagicComposerEnvMode = typeof MagicComposerEnvMode.Type;

/** Creation sources that identify supported user-facing clients. */
export const MagicComposerCreationSource = Schema.Literals(["web", "mobile"]);
export type MagicComposerCreationSource = typeof MagicComposerCreationSource.Type;

/** Entry point when a message started from a quick-dictation button instead of a composer. */
export const MagicComposerEntryPoint = Schema.Literals(["quick-new-thread", "quick-assistant"]);
export type MagicComposerEntryPoint = typeof MagicComposerEntryPoint.Type;

/** Server-issued reference; prepared IDs are random and scoped to this environment/action version. */
export const MagicComposerPreparedActionRef = Schema.Struct({
  actionId: ActionId,
  revision: NonNegativeInt,
  environmentId: EnvironmentId,
  preparedId: PreparedId,
  expiresAt: Schema.optionalKey(NonNegativeInt),
});
export type MagicComposerPreparedActionRef = typeof MagicComposerPreparedActionRef.Type;

/** Offered IDs and selections only; intentionally excludes destination labels and user text. */
export const MagicComposerRouteSummary = Schema.Struct({
  taskId: RouteTaskId,
  destinationIds: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
    Schema.isMaxLength(100),
  ),
  modelOptions: Schema.Array(ModelSelection).check(Schema.isMaxLength(3)),
  confidence: Schema.optionalKey(Schema.Number),
});
export type MagicComposerRouteSummary = typeof MagicComposerRouteSummary.Type;

/** Wire decode accepts legacy `"typed"` / `"voice"` and maps them to `"user"`. */
export const MagicComposerSubmitSource = Schema.Literals(["user", "agent", "typed", "voice"]).pipe(
  Schema.decodeTo(
    Schema.Literals(["user", "agent"]),
    SchemaTransformation.transform({
      decode: (s) => (s === "agent" ? "agent" : "user"),
      encode: (s) => s,
    }),
  ),
);
export type MagicComposerSubmitSource = typeof MagicComposerSubmitSource.Type;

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
  /** Unsaved changes to try on top of the saved settings. Refused without `dryRun`. */
  settings: Schema.optionalKey(MagicComposerSettingsPatch),
  /** This client follows `text` of the result. For any other one no step writes a message anew. */
  rewrites: Schema.optionalKey(Schema.Boolean),
  /** Present only for versioned final routing; never treat its source as authority. */
  intent: Schema.optionalKey(
    Schema.Struct({
      actionId: ActionId,
      revision: NonNegativeInt,
      environmentId: EnvironmentId,
      source: MagicComposerSubmitSource,
      wandOverride: Schema.optionalKey(Schema.Boolean),
      runtimeMode: Schema.optionalKey(RuntimeMode),
      interactionMode: Schema.optionalKey(ProviderInteractionMode),
      workspaceStrategy: Schema.optionalKey(OrchestrationV2ThreadLaunchWorkspaceStrategy),
      creationSource: Schema.optionalKey(MagicComposerCreationSource),
      projectId: Schema.optionalKey(ProjectId),
      envMode: Schema.optionalKey(MagicComposerEnvMode),
      modelSelection: Schema.optionalKey(ModelSelection),
      /** What the composer shows when nobody picked a model by hand. */
      composerModel: Schema.optionalKey(ModelSelection),
      effort: Schema.optionalKey(TrimmedNonEmptyString),
      explicitEnvironment: Schema.optionalKey(Schema.Boolean),
      hasAttachments: Schema.optionalKey(Schema.Boolean),
      requestKind: Schema.optionalKey(
        Schema.Literals(["new", "continuation", "known-target", "parent-report"]),
      ),
      entryPoint: Schema.optionalKey(MagicComposerEntryPoint),
    }),
  ),
});
export type MagicComposerAssessInput = typeof MagicComposerAssessInput.Type;

export const MagicComposerSegment = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
  start: Schema.optionalKey(NonNegativeInt),
  end: Schema.optionalKey(NonNegativeInt),
  relation: Schema.optionalKey(
    Schema.Literals(["independent", "sequence", "result", "condition", "uncertain"]),
  ),
  dependsOn: Schema.optionalKey(Schema.Array(RouteTaskId).check(uniqueStrings)),
  /** Exact prompt slices. When set, `text` is their concatenation in this order. */
  sourceRanges: Schema.optionalKey(MagicComposerTextRanges.check(Schema.isMinLength(1))),
  sharedRanges: Schema.optionalKey(MagicComposerTextRanges),
});
export type MagicComposerSegment = typeof MagicComposerSegment.Type;

/** Where one task of a prompt goes. `fork` and `sideChat` branch from the current thread. */
export const MagicComposerDestination = Schema.Union([
  Schema.TaggedStruct("here", {}),
  Schema.TaggedStruct("thread", { threadId: ThreadId, projectId: ProjectId, title: Schema.String }),
  Schema.TaggedStruct("fork", { projectId: ProjectId }),
  Schema.TaggedStruct("sideChat", { projectId: ProjectId }),
  Schema.TaggedStruct("new", { projectId: ProjectId }),
]);
export type MagicComposerDestination = typeof MagicComposerDestination.Type;

export const MagicComposerRouteTask = Schema.Struct({
  ...MagicComposerSegment.fields,
  destination: MagicComposerDestination,
  environmentId: Schema.optionalKey(EnvironmentId),
  /** For `new`, `fork`, and `sideChat`: the model and effort picked from the rotation. */
  modelSelection: Schema.optionalKey(ModelSelection),
  workspaceStrategy: Schema.optionalKey(OrchestrationV2ThreadLaunchWorkspaceStrategy),
  confidence: Schema.Number,
});
export type MagicComposerRouteTask = typeof MagicComposerRouteTask.Type;

export const MagicComposerDraftFill = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  envMode: Schema.optionalKey(MagicComposerEnvMode),
  modelSelection: Schema.optionalKey(ModelSelection),
  effort: Schema.optionalKey(Schema.String),
});
export type MagicComposerDraftFill = typeof MagicComposerDraftFill.Type;

export const MAGIC_COMPOSER_MODEL_RANKING_LIMIT = 3;

export const MagicComposerModelRecommendation = Schema.Struct({
  /** Model plus the effort that scored best for it. */
  modelSelection: ModelSelection,
  /** Share of the Decision Engine's probability mass on this model, 0..1. */
  probability: Schema.Number,
});
export type MagicComposerModelRecommendation = typeof MagicComposerModelRecommendation.Type;

const PublicChoiceFields = {
  question: TrimmedNonEmptyString,
  options: Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), uniqueStrings),
  selected: TrimmedNonEmptyString,
};
const selectedIsOffered = Schema.makeFilter(
  (choice: { readonly options: ReadonlyArray<string>; readonly selected: string }) =>
    choice.options.includes(choice.selected) ? true : "selected must be one of options",
);
const MagicComposerPublicChoice = Schema.Struct(PublicChoiceFields).check(selectedIsOffered);

/** A choice with the names its owner knows. Only for the owner's own screens. */
export const MagicComposerNamedChoice = Schema.Struct({
  ...PublicChoiceFields,
  /** The thread title, project title or model behind each of `options`, in the same order. */
  optionNames: Schema.optionalKey(Schema.Array(Schema.String)),
  /** An agent is sure of a whole task, so every choice about that task carries the same number. */
  confidence: Schema.optionalKey(Schema.Number),
}).check(selectedIsOffered);
export type MagicComposerNamedChoice = typeof MagicComposerNamedChoice.Type;

export const MagicComposerDisposition = Schema.Literals(["send", "review", "hold"]);
export type MagicComposerDisposition = typeof MagicComposerDisposition.Type;

/** Agents read this shape in the `t3_magic_compose` result, so new fields go on the ones below. */
export const MagicComposerDecisionTrace = Schema.Struct({
  stage: DecisionStage,
  participant: Schema.optionalKey(MagicComposerParticipant),
  engine: Schema.optionalKey(Schema.Literals(["jev", "gemini"])),
  model: Schema.optionalKey(DecisionModelId),
  latencyMs: NonNegativeInt,
  // Totals for any participant, not an engine request limit.
  questionCount: NonNegativeInt,
  optionCount: NonNegativeInt,
  /** Public choice explanation only. Not memory, instructions, or private data. */
  choices: Schema.optionalKey(Schema.Array(MagicComposerPublicChoice)),
});
export type MagicComposerDecisionTrace = typeof MagicComposerDecisionTrace.Type;

export const MagicComposerStageTrace = Schema.Struct({
  ...MagicComposerDecisionTrace.fields,
  /** Position in the pipeline that ran. One engine stage can leave two traces. */
  stageIndex: Schema.optionalKey(NonNegativeInt),
  /** The step that made it. */
  step: Schema.optionalKey(StepName),
});
export type MagicComposerStageTrace = typeof MagicComposerStageTrace.Type;

export const MagicComposerNamedTrace = Schema.Struct({
  ...MagicComposerStageTrace.fields,
  choices: Schema.optionalKey(Schema.Array(MagicComposerNamedChoice)),
});
export type MagicComposerNamedTrace = typeof MagicComposerNamedTrace.Type;

export const MagicComposerAssessResult = Schema.Struct({
  outcome: Schema.Literals(["send", "propose"]),
  /** Explicit non-action alongside `outcome`. `hold` and `review` do not send. */
  disposition: Schema.optionalKey(MagicComposerDisposition),
  /** The message as a step wrote it anew. Then the tasks are parts of this text. */
  text: Schema.optionalKey(Schema.String),
  segments: Schema.Array(MagicComposerSegment),
  fill: Schema.optionalKey(MagicComposerDraftFill),
  /** The routing plan, one entry per task. Absent from servers before routing. */
  tasks: Schema.optionalKey(Schema.Array(MagicComposerRouteTask)),
  /** Rotation models for this prompt, best first, at most `MAGIC_COMPOSER_MODEL_RANKING_LIMIT`. */
  modelRanking: Schema.optionalKey(Schema.Array(MagicComposerModelRecommendation)),
  /** At or above `autoConfidence`: run behind an undo chip instead of asking first. */
  autoApply: Schema.optionalKey(Schema.Boolean),
  confidence: Schema.optionalKey(Schema.Number),
  engine: Schema.optionalKey(Schema.Literals(["jev", "gemini"])),
  latencyMs: Schema.Number,
  reason: Schema.optionalKey(Schema.String),
  rulesRevision: Schema.optionalKey(RulesRevision),
  undoMs: Schema.optionalKey(UndoMs),
  undoAction: Schema.optionalKey(MagicComposerUndoAction),
  allowSendHere: Schema.optionalKey(Schema.Boolean),
  openDestination: Schema.optionalKey(Schema.Boolean),
  revision: Schema.optionalKey(NonNegativeInt),
  actionId: Schema.optionalKey(ActionId),
  needsConfirmation: Schema.optionalKey(Schema.Boolean),
  /** Present only after final, non-dry-run preparation; legacy and pause results omit it. */
  prepared: Schema.optionalKey(MagicComposerPreparedActionRef),
  routeSummary: Schema.optionalKey(Schema.Array(MagicComposerRouteSummary)),
  /** Redacted stage metadata; never prompt text or secrets. */
  decisions: Schema.optionalKey(Schema.Array(MagicComposerNamedTrace)),
  /** The questions that were asked, in order. For the owner's own screens only. */
  questions: Schema.optionalKey(AnsweredQuestions),
  path: Schema.optionalKey(TakenPath),
  environmentId: Schema.optionalKey(EnvironmentId),
});
export type MagicComposerAssessResult = typeof MagicComposerAssessResult.Type;

export const MagicComposerRunStage = Schema.Struct({
  kind: MagicComposerParticipant,
  step: Schema.optionalKey(StepName),
  /** `failed` gave no decision; the stages after it are `notReached`. */
  state: Schema.Literals(["waiting", "running", "done", "failed", "notReached"]),
  /** Spent in this stage's own model calls. Absent until the stage ends. */
  latencyMs: Schema.optionalKey(NonNegativeInt),
  /**
   * Shortened to stay small on the wire: a long option list keeps the first options and the
   * selected one. The counts stay complete.
   */
  decisions: Schema.Array(MagicComposerNamedTrace),
});
export type MagicComposerRunStage = typeof MagicComposerRunStage.Type;

/** One assessment as it happens, whole each time. Never carries the message text. */
export const MagicComposerRun = Schema.Struct({
  runId: TrimmedNonEmptyString,
  startedAt: IsoDateTime,
  /** `preview` is a dry run, or a draft being filled in while typing. */
  requestedBy: Schema.Literals(["send", "preview", "agent"]),
  targetKind: Schema.Literals(["existing", "new"]),
  pipeline: MagicComposerPipeline,
  /** Absent until the context is gathered. */
  gathered: Schema.optionalKey(
    Schema.Struct({
      threadCount: NonNegativeInt,
      modelCount: NonNegativeInt,
      /** `empty` answered in time with nothing that fits the message. */
      memory: Schema.Literals(["used", "empty", "late", "off"]),
    }),
  ),
  /** In pipeline order. */
  stages: Schema.Array(MagicComposerRunStage),
  /** The questions answered so far, in order. */
  questions: Schema.optionalKey(AnsweredQuestions),
  /** Up to the step it is in now. */
  path: Schema.optionalKey(TakenPath),
  /** Present once the run is over. Without an `outcome` it was cut off before it had an answer. */
  result: Schema.optionalKey(
    Schema.Struct({
      outcome: Schema.optionalKey(MagicComposerAssessResult.fields.outcome),
      disposition: Schema.optionalKey(MagicComposerDisposition),
      reason: Schema.optionalKey(Schema.String),
      confidence: Schema.optionalKey(Schema.Number),
      latencyMs: NonNegativeInt,
    }),
  ),
});
export type MagicComposerRun = typeof MagicComposerRun.Type;

const MagicComposerTaskIds = Schema.Array(RouteTaskId).check(Schema.isMinLength(1), uniqueStrings);
const MagicComposerDeliverTasks = {
  reference: MagicComposerPreparedActionRef,
  taskIds: MagicComposerTaskIds,
  confirmed: Schema.optionalKey(Schema.Boolean),
};

export const MagicComposerDeliverInput = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("validate"),
    ...MagicComposerDeliverTasks,
  }),
  Schema.Struct({
    operation: Schema.Literal("commit"),
    ...MagicComposerDeliverTasks,
  }),
  Schema.Struct({
    operation: Schema.Literal("status"),
    reference: MagicComposerPreparedActionRef,
    taskIds: Schema.optionalKey(MagicComposerTaskIds),
  }),
]);
export type MagicComposerDeliverInput = typeof MagicComposerDeliverInput.Type;

export const MagicComposerDeliveryReason = Schema.Literals([
  "invalid_reference",
  "expired",
  "stale_action",
  "not_prepared",
  "environment_changed",
  "permission_denied",
  "target_unavailable",
  "model_unavailable",
  "workspace_failed",
  "launch_failed",
  "delivery_uncertain",
  "already_committed",
]);
export type MagicComposerDeliveryReason = typeof MagicComposerDeliveryReason.Type;

export const MagicComposerDeliveryTaskResult = Schema.Struct({
  taskId: RouteTaskId,
  status: Schema.Literals(["accepted", "not-sent", "uncertain", "refused"]),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  commandId: Schema.optionalKey(CommandId),
  messageId: Schema.optionalKey(MessageId),
  replayed: Schema.Boolean,
  beadsOutcome: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["created", "not-created", "uncertain"]),
      issueId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    }),
  ),
  reason: Schema.optionalKey(MagicComposerDeliveryReason),
});
export type MagicComposerDeliveryTaskResult = typeof MagicComposerDeliveryTaskResult.Type;

export const MagicComposerDeliverResult = Schema.Struct({
  reference: MagicComposerPreparedActionRef,
  operation: Schema.Literals(["validate", "status", "commit"]),
  status: Schema.Literals(["valid", "committed", "partial", "invalid", "expired", "unavailable"]),
  replayed: Schema.Boolean,
  tasks: Schema.Array(MagicComposerDeliveryTaskResult),
  reason: Schema.optionalKey(MagicComposerDeliveryReason),
});
export type MagicComposerDeliverResult = typeof MagicComposerDeliverResult.Type;

export const MagicComposerCandidateInput = Schema.Struct({
  projectId: ProjectId,
  modelSelection: ModelSelection,
  explicitEffort: Schema.optionalKey(Schema.Boolean),
});
export type MagicComposerCandidateInput = typeof MagicComposerCandidateInput.Type;

export const MagicComposerCandidateResult = Schema.Struct({
  candidateId: PreparedId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  modelSelection: ModelSelection,
  repositoryKeyHash: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(32), Schema.isMaxLength(128)),
  ),
  branch: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  head: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  checkedAt: NonNegativeInt,
  expiresAt: Schema.optionalKey(NonNegativeInt),
  quotaState: Schema.Literals(["available", "exhausted", "unknown"]),
  available: Schema.Boolean,
  reason: Schema.optionalKey(
    Schema.Literals([
      "project_missing",
      "repository_unavailable",
      "branch_unavailable",
      "model_unavailable",
      "quota_exhausted",
      "quota_unknown",
      "unsupported",
    ]),
  ),
});
export type MagicComposerCandidateResult = typeof MagicComposerCandidateResult.Type;

const MagicComposerPreparedLaunchInput = Schema.Struct({
  projectId: ProjectId,
  modelSelection: ModelSelection,
  explicitEffort: Schema.optionalKey(Schema.Boolean),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  creationSource: MagicComposerCreationSource,
  entryPoint: Schema.optionalKey(MagicComposerEntryPoint),
});

export const MagicComposerPrepareNewInput = Schema.Struct({
  candidateId: PreparedId,
  sourceActionId: ActionId,
  sourceRevision: NonNegativeInt,
  sourceEnvironmentId: EnvironmentId,
  taskId: RouteTaskId,
  /** Approved task text is sent to this destination session and never returned. */
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
  ...MagicComposerPreparedLaunchInput.fields,
});
export type MagicComposerPrepareNewInput = typeof MagicComposerPrepareNewInput.Type;

export const MagicComposerPrepareNewResult = Schema.Struct({
  sourceActionId: ActionId,
  sourceRevision: NonNegativeInt,
  sourceEnvironmentId: EnvironmentId,
  taskId: RouteTaskId,
  projectId: ProjectId,
  prepared: MagicComposerPreparedActionRef,
  repositoryKeyHash: Schema.String.check(Schema.isMinLength(32), Schema.isMaxLength(128)),
  branch: Schema.String.check(Schema.isMaxLength(128)),
  head: Schema.String.check(Schema.isMaxLength(128)),
});
export type MagicComposerPrepareNewResult = typeof MagicComposerPrepareNewResult.Type;

export class MagicComposerOperationError extends Schema.TaggedError<MagicComposerOperationError>()(
  "MagicComposerOperationError",
  {
    message: Schema.String,
  },
) {}

const MAGIC_COMPOSER_BACKTEST_MAX_SAMPLES = 25;

export const MagicComposerComposeInput = Schema.Struct({
  text: NonBlankString,
  clientRequestId: Schema.optionalKey(ActionId),
  consultOnly: Schema.optionalKey(Schema.Boolean),
  entryPoint: Schema.optionalKey(MagicComposerEntryPoint),
});
export type MagicComposerComposeInput = typeof MagicComposerComposeInput.Type;

export const MagicComposerComposeResult = Schema.Struct({
  status: Schema.Literals([
    "approval_required",
    "sent",
    "partial",
    "uncertain",
    "continue_here",
    "not_sent",
    "consulted",
  ]),
  rulesRevision: Schema.optionalKey(RulesRevision),
  disposition: Schema.optionalKey(MagicComposerDisposition),
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  confidence: Schema.optionalKey(Schema.Number),
  decisions: Schema.optionalKey(Schema.Array(MagicComposerDecisionTrace)),
  tasks: Schema.Array(
    Schema.Struct({
      id: RouteTaskId,
      targetKind: Schema.Literals(["current", "thread", "project"]),
      targetId: Schema.String.check(Schema.isMaxLength(128)),
      status: Schema.Literals(["sent", "uncertain", "continue_here", "not_sent", "proposed"]),
      confidence: Schema.optionalKey(Schema.Number),
      relation: Schema.optionalKey(MagicComposerSegment.fields.relation),
      modelSelection: Schema.optionalKey(ModelSelection),
    }),
  ),
});
export type MagicComposerComposeResult = typeof MagicComposerComposeResult.Type;

export const MagicComposerBacktestInput = Schema.Struct({
  /** Recent user-started threads to replay, newest first. */
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: MAGIC_COMPOSER_BACKTEST_MAX_SAMPLES }),
    ),
  ),
});
export type MagicComposerBacktestInput = typeof MagicComposerBacktestInput.Type;

/** Client backtest is scoped to one explicit project and never inherits a server default. */
export const MagicComposerBacktestWsInput = Schema.Struct({
  projectId: ProjectId,
  limit: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: MAGIC_COMPOSER_BACKTEST_MAX_SAMPLES }),
  ),
});
export type MagicComposerBacktestWsInput = typeof MagicComposerBacktestWsInput.Type;

export const MagicComposerBacktestSample = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  expectedProjectId: ProjectId,
  /** Projects the plan sent the opening message to; empty when it fell back to a plain send. */
  routedProjectIds: Schema.Array(ProjectId),
  match: Schema.Boolean,
  reason: Schema.String,
  confidence: Schema.optionalKey(Schema.Number),
});
export type MagicComposerBacktestSample = typeof MagicComposerBacktestSample.Type;

export const MagicComposerBacktestResult = Schema.Struct({
  replayed: Schema.Number,
  matched: Schema.Number,
  /** Replays the engine answered; timeouts and errors count as replayed but not answered. */
  answered: Schema.Number,
  samples: Schema.Array(MagicComposerBacktestSample),
});
export type MagicComposerBacktestResult = typeof MagicComposerBacktestResult.Type;

export const MAGIC_COMPOSER_HISTORY_MAX_ENTRIES = 50;

export const MagicComposerHistoryInput = Schema.Struct({
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAGIC_COMPOSER_HISTORY_MAX_ENTRIES })),
  ),
});
export type MagicComposerHistoryInput = typeof MagicComposerHistoryInput.Type;

export const MagicComposerHistoryTask = Schema.Struct({
  id: RouteTaskId,
  destination: MagicComposerDestination,
  relation: Schema.optionalKey(
    Schema.Literals(["independent", "sequence", "result", "condition", "uncertain"]),
  ),
  dependsOn: Schema.optionalKey(Schema.Array(RouteTaskId).check(uniqueStrings)),
  modelSelection: Schema.optionalKey(ModelSelection),
  workspaceStrategy: Schema.optionalKey(OrchestrationV2ThreadLaunchWorkspaceStrategy),
  confidence: Schema.Number,
});
export type MagicComposerHistoryTask = typeof MagicComposerHistoryTask.Type;

/** Comparison between where the user actually sent a message and what Shadow Mode chose. */
export const MagicComposerShadowComparison = Schema.Struct({
  actualProjectId: ProjectId,
  actualThreadId: Schema.optionalKey(ThreadId),
  agreement: Schema.Literals(["agree", "diverge", "error"]),
});
export type MagicComposerShadowComparison = typeof MagicComposerShadowComparison.Type;

/** Redacted assessment trace for settings inspection; never carries prompt text or secrets. */
export const MagicComposerHistoryEntry = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  recordedAt: IsoDateTime,
  targetKind: Schema.Literals(["existing", "new"]),
  source: Schema.optionalKey(MagicComposerSubmitSource),
  outcome: Schema.Literals(["send", "propose"]),
  disposition: Schema.optionalKey(MagicComposerDisposition),
  reason: Schema.optionalKey(Schema.String),
  confidence: Schema.optionalKey(Schema.Number),
  latencyMs: NonNegativeInt,
  rulesRevision: Schema.optionalKey(RulesRevision),
  /** The stages that ran. Settings may have changed since. */
  pipeline: Schema.optionalKey(MagicComposerPipeline),
  taskCount: NonNegativeInt,
  tasks: Schema.Array(MagicComposerHistoryTask),
  decisions: Schema.optionalKey(Schema.Array(MagicComposerStageTrace)),
  questions: Schema.optionalKey(AnsweredQuestions),
  path: Schema.optionalKey(TakenPath),
  shadow: Schema.optionalKey(MagicComposerShadowComparison),
});
export type MagicComposerHistoryEntry = typeof MagicComposerHistoryEntry.Type;

export const MagicComposerHistoryResult = Schema.Struct({
  entries: Schema.Array(MagicComposerHistoryEntry),
});
export type MagicComposerHistoryResult = typeof MagicComposerHistoryResult.Type;
