import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const ContinuityMemoryKind = Schema.Literals(["preference", "decision", "note"]);
export type ContinuityMemoryKind = typeof ContinuityMemoryKind.Type;

const Seconds = Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 15 }));
const Kinds = Schema.Array(ContinuityMemoryKind);
const Never = Schema.String.check(Schema.isMaxLength(500));
const MaxItems = Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })));
/** `first` is only the message that opens a thread. */
const Recall = Schema.Literals(["every", "first", "never"]);

export const DEFAULT_CONTINUITY_MEMORY_SETTINGS = {
  fromMessages: true,
  kinds: ["preference", "decision", "note"],
  never: "",
  agentsMayWrite: true,
  recall: "every",
  waitForSavingSeconds: 2,
  waitForServicesSeconds: 4.5,
  maxItems: null,
} as const;
const usual = <Key extends keyof typeof DEFAULT_CONTINUITY_MEMORY_SETTINGS>(key: Key) =>
  Effect.succeed(DEFAULT_CONTINUITY_MEMORY_SETTINGS[key]);

export const ContinuityMemorySettings = Schema.Struct({
  /** Whether a model picks what to keep from each message of the owner. */
  fromMessages: Schema.Boolean.pipe(Schema.withDecodingDefault(usual("fromMessages"))),
  /** The kinds of new memories that messages add. A correction of a saved one always counts. */
  kinds: Kinds.pipe(Schema.withDecodingDefault(usual("kinds"))),
  /** What the owner asked the picking model to leave out, in their words. */
  never: Never.pipe(Schema.withDecodingDefault(usual("never"))),
  /** Whether agents may save and forget with their own tools. */
  agentsMayWrite: Schema.Boolean.pipe(Schema.withDecodingDefault(usual("agentsMayWrite"))),
  recall: Recall.pipe(Schema.withDecodingDefault(usual("recall"))),
  waitForSavingSeconds: Seconds.pipe(Schema.withDecodingDefault(usual("waitForSavingSeconds"))),
  waitForServicesSeconds: Seconds.pipe(Schema.withDecodingDefault(usual("waitForServicesSeconds"))),
  /** `null` is as many as fit. The size of the whole is limited either way. */
  maxItems: MaxItems.pipe(Schema.withDecodingDefault(usual("maxItems"))),
});
export type ContinuityMemorySettings = typeof ContinuityMemorySettings.Type;

export const ContinuityMemorySettingsPatch = Schema.Struct({
  fromMessages: Schema.optionalKey(Schema.Boolean),
  kinds: Schema.optionalKey(Kinds),
  never: Schema.optionalKey(Never),
  agentsMayWrite: Schema.optionalKey(Schema.Boolean),
  recall: Schema.optionalKey(Recall),
  waitForSavingSeconds: Schema.optionalKey(Seconds),
  waitForServicesSeconds: Schema.optionalKey(Seconds),
  maxItems: Schema.optionalKey(MaxItems),
});
