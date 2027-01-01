import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DECISION_ENGINE_LIMITS,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import {
  DECISION_LOG_DEFAULT_LIMIT,
  type DecisionAsker,
  DecisionLogEntry,
  DecisionLogError,
  type DecisionLogInput,
  type DecisionLogResult,
} from "@t3tools/contracts/decisionLog";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const KEPT = 3_000;
/** So a busy chat does not push out what was decided in a quiet one. */
const KEPT_OF_THREAD = 50;
const JSON_CHARS = 20_000;
const STATE_CHARS = 6_000;
const MODEL_CHARS = DECISION_ENGINE_LIMITS.nameChars;
const OUTCOME_CHARS = 80;
const DETAIL_CHARS = 400;

interface Asked {
  readonly asker: DecisionAsker;
  readonly ruleId?: string;
  readonly trigger: string;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly input: DecisionEngineDecideInput;
  /** Null when the engine did not answer. */
  readonly result: DecisionEngineDecideResult | null;
  readonly outcome: string;
  readonly detail?: string;
}

interface DecisionLogShape {
  /** Answers the id to settle later. Never fails: a decision does not wait for its record. */
  readonly add: (asked: Asked) => Effect.Effect<number | undefined>;
  /** What came of a decision that was not known yet when it was made. */
  readonly settle: (
    id: number | undefined,
    outcome: string,
    detail?: string,
  ) => Effect.Effect<void>;
  readonly list: (input: DecisionLogInput) => Effect.Effect<DecisionLogResult, DecisionLogError>;
}

/** What the Decision Engine was asked about each thread, what it answered and what followed. */
export const DecisionLog = Context.Reference<DecisionLogShape>(
  "t3/decisionEngine/DecisionLog/DecisionLog",
  {
    defaultValue: () => ({
      add: () => Effect.undefined,
      settle: () => Effect.void,
      list: () => Effect.succeed({ entries: [] }),
    }),
  },
);

const Row = Schema.Struct({
  ...DecisionLogEntry.fields,
  id: Schema.Number,
  questions: Schema.fromJsonString(DecisionLogEntry.fields.questions),
  answers: Schema.fromJsonString(DecisionLogEntry.fields.answers),
});
const decodeRow = Schema.decodeUnknownEffect(Row);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** An agent can ask a thousand questions at once, and those are not worth keeping. */
const jsonOf = (value: Readonly<Record<string, unknown>>) => {
  const json = encodeJson(value);
  return json.length > JSON_CHARS ? "{}" : json;
};
/** The start says what it is about, and the end holds the agent's last words. */
const cut = (text: string) =>
  text.length <= STATE_CHARS
    ? text
    : `${text.slice(0, STATE_CHARS / 2)}\n…\n${text.slice(-STATE_CHARS / 2)}`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const rows = ({ threadId, id, limit }: DecisionLogInput) => sql`
    SELECT id, at, asker, rule_id AS "ruleId", trigger, thread_id AS "threadId", run_id AS "runId",
      ${id === undefined ? sql`''` : sql`state`} AS "state",
      ${id === undefined ? sql`'{}'` : sql`questions_json`} AS "questions",
      answers_json AS "answers", engine, model, outcome, detail
    FROM decision_log
    WHERE thread_id = ${threadId} ${id === undefined ? sql`` : sql`AND id = ${Number(id)}`}
    ORDER BY id DESC
    LIMIT ${limit ?? DECISION_LOG_DEFAULT_LIMIT}
  `;

  return DecisionLog.of({
    add: Effect.fn("DecisionLog.add")(
      function* ({ asker, ruleId, trigger, threadId, runId, input, result, outcome, detail }) {
        const at = DateTime.formatIso(yield* DateTime.now);
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const [row] = yield* sql<{ readonly id: number }>`
              INSERT INTO decision_log
                (at, asker, rule_id, trigger, thread_id, run_id, state, questions_json,
                 answers_json, engine, model, outcome, detail)
              VALUES (
                ${at}, ${asker}, ${ruleId ?? null}, ${trigger}, ${threadId}, ${runId},
                ${cut(input.state ?? "")}, ${jsonOf(input.questions)},
                ${jsonOf(result?.answers ?? {})}, ${result?.engine ?? null},
                ${result?.model.slice(0, MODEL_CHARS) ?? null}, ${outcome.slice(0, OUTCOME_CHARS)},
                ${(detail ?? "").slice(0, DETAIL_CHARS)}
              )
              RETURNING id
            `;
            yield* sql`
              DELETE FROM decision_log
              WHERE id <= (SELECT id FROM decision_log ORDER BY id DESC LIMIT 1 OFFSET ${KEPT})
                OR (thread_id = ${threadId} AND id <= (
                  SELECT id FROM decision_log WHERE thread_id = ${threadId}
                  ORDER BY id DESC LIMIT 1 OFFSET ${KEPT_OF_THREAD}
                ))
            `;
            return row?.id;
          }),
        );
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not record a decision", { cause }).pipe(Effect.as(undefined)),
      ),
    ),
    settle: Effect.fn("DecisionLog.settle")(
      function* (id, outcome, detail) {
        if (id === undefined) return;
        yield* sql`
          UPDATE decision_log
          SET outcome = ${outcome.slice(0, OUTCOME_CHARS)},
            detail = ${(detail ?? "").slice(0, DETAIL_CHARS)}
          WHERE id = ${id}
        `;
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not record what came of a decision", { cause }),
      ),
    ),
    list: Effect.fn("DecisionLog.list")(
      function* (input) {
        const read = yield* Effect.forEach(yield* rows(input), (row) =>
          decodeRow(row).pipe(
            Effect.map((entry) => [{ ...entry, id: String(entry.id) }]),
            // One row that a later version wrote does not hide the others.
            Effect.catch((cause) =>
              Effect.logWarning("Could not read a decision", { cause }).pipe(Effect.as([])),
            ),
          ),
        );
        return { entries: read.flat() };
      },
      (effect) =>
        effect.pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Could not read the decision log", { cause }),
          ),
          Effect.mapError(() => new DecisionLogError({ message: "Could not read the decisions" })),
        ),
    ),
  });
});

export const layer = Layer.effect(DecisionLog, make);
