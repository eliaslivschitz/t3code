import { IsoDateTime, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type UserQuestion,
  type UserQuestionSource,
  type UserQuestionStatus,
  type UserQuestionUpdateInput,
  type UserQuestionsBackfillInput,
  type UserQuestionsBackfillResult,
  type UserQuestionsCounts,
  UserQuestionsError,
  type UserQuestionsListInput,
  type UserQuestionsListResult,
} from "@t3tools/contracts/userQuestions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  answerStatusFromReply,
  classifyTopic,
  isSubagentThreadPayload,
  looksLikeUserQuestion,
  parseMessagePayload,
  shortenAnswer,
  shortenQuestion,
} from "./heuristics.ts";

interface QuestionRow {
  readonly id: string;
  readonly thread_id: string;
  readonly project_id: string | null;
  readonly thread_title: string;
  readonly message_id: string;
  readonly run_id: string | null;
  readonly short_question: string;
  readonly original_text: string;
  readonly short_answer: string;
  readonly topic: string;
  readonly status: string;
  readonly source: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly answered_at: string | null;
}

const VALID_STATUSES = new Set<UserQuestionStatus>(["open", "partial", "answered", "dismissed"]);
const VALID_SOURCES = new Set<UserQuestionSource>(["magicComposer", "turnEnd", "backfill"]);
const decodeIso = Schema.decodeSync(IsoDateTime);
const isUserQuestionsError = Schema.is(UserQuestionsError);

const rowToQuestion = (row: QuestionRow): UserQuestion => ({
  id: row.id,
  threadId: ThreadId.make(row.thread_id),
  projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
  threadTitle: row.thread_title,
  messageId: MessageId.make(row.message_id),
  runId: row.run_id === null ? null : RunId.make(row.run_id),
  shortQuestion: row.short_question,
  originalText: row.original_text,
  shortAnswer: row.short_answer,
  topic: row.topic,
  status: VALID_STATUSES.has(row.status as UserQuestionStatus)
    ? (row.status as UserQuestionStatus)
    : "open",
  source: VALID_SOURCES.has(row.source as UserQuestionSource)
    ? (row.source as UserQuestionSource)
    : "turnEnd",
  createdAt: decodeIso(row.created_at),
  updatedAt: decodeIso(row.updated_at),
  answeredAt: row.answered_at === null ? null : decodeIso(row.answered_at),
});

const MAX_ORIGINAL_TEXT_CHARS = 16_000;
const MAX_BACKFILL_THREADS = 500;
const FAILED_ANSWER_PLACEHOLDER = "הריצה נכשלה לפני שניתנה תשובה.";
const INTERRUPTED_ANSWER_PLACEHOLDER = "הריצה נקטעה לפני שניתנה תשובה.";
const clipOriginal = (text: string) =>
  text.length <= MAX_ORIGINAL_TEXT_CHARS ? text : text.slice(0, MAX_ORIGINAL_TEXT_CHARS);

const questionIdFor = (threadId: string, messageId: string) => `uq:${threadId}:${messageId}`;

const toUserQuestionsError = (operation: string) => (cause: unknown) =>
  new UserQuestionsError({
    message: `User questions ${operation} failed.`,
    cause,
  });

export interface RecordPendingQuestionInput {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly threadTitle: string;
  readonly messageId: MessageId;
  readonly runId: RunId | null;
  readonly text: string;
  readonly source: UserQuestionSource;
  readonly createdAt?: string;
}

export interface SettleQuestionRunInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly projectId: ProjectId | null;
  readonly threadTitle: string;
  readonly messageId: MessageId;
  readonly userText: string;
  readonly assistantText: string;
  readonly runStatus: string;
  readonly createdAt: string;
  readonly source?: UserQuestionSource;
  readonly rule?: string;
  readonly minWords?: number;
}

export class UserQuestionsService extends Context.Service<
  UserQuestionsService,
  {
    readonly recordPending: (
      input: RecordPendingQuestionInput,
    ) => Effect.Effect<boolean, UserQuestionsError>;
    readonly settleRun: (
      input: SettleQuestionRunInput,
    ) => Effect.Effect<boolean, UserQuestionsError>;
    readonly hasTrackedMessage: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<boolean, UserQuestionsError>;
    readonly list: (
      input: UserQuestionsListInput,
    ) => Effect.Effect<UserQuestionsListResult, UserQuestionsError>;
    readonly update: (
      input: UserQuestionUpdateInput,
    ) => Effect.Effect<UserQuestion, UserQuestionsError>;
    readonly backfill: (
      input: UserQuestionsBackfillInput,
    ) => Effect.Effect<UserQuestionsBackfillResult, UserQuestionsError>;
  }
>()("t3/userQuestions/UserQuestionsService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const backfillRunning = yield* Ref.make(false);

  const recordPending: UserQuestionsService["Service"]["recordPending"] = Effect.fn(
    "UserQuestions.recordPending",
  )(
    function* (input) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const createdAt = input.createdAt ?? now;
      const id = questionIdFor(input.threadId, input.messageId);
      const shortQ = shortenQuestion(input.text);
      const topic = classifyTopic(input.text, input.threadTitle);
      const existing = yield* sql<{ readonly id: string; readonly run_id: string | null }>`
      SELECT id, run_id FROM user_questions
      WHERE thread_id = ${input.threadId} AND message_id = ${input.messageId}
      LIMIT 1
    `;
      if (existing.length > 0) {
        if (input.runId !== null && existing[0]!.run_id === null) {
          yield* sql`
          UPDATE user_questions
          SET run_id = ${input.runId}, updated_at = ${now}
          WHERE id = ${existing[0]!.id}
        `;
        }
        return false;
      }
      yield* sql`
      INSERT OR IGNORE INTO user_questions (
        id, thread_id, project_id, thread_title, message_id, run_id,
        short_question, original_text, short_answer, topic, status, source,
        created_at, updated_at, answered_at
      ) VALUES (
        ${id}, ${input.threadId}, ${input.projectId}, ${input.threadTitle}, ${input.messageId}, ${input.runId},
        ${shortQ}, ${clipOriginal(input.text)}, '', ${topic}, 'open', ${input.source},
        ${createdAt}, ${now}, NULL
      )
    `;
      return true;
    },
    Effect.mapError(toUserQuestionsError("recordPending")),
  );

  const hasTrackedMessage: UserQuestionsService["Service"]["hasTrackedMessage"] = Effect.fn(
    "UserQuestions.hasTrackedMessage",
  )(
    function* (threadId, runId) {
      const rows = yield* sql<{ readonly id: string }>`
      SELECT id FROM user_questions
      WHERE thread_id = ${threadId} AND run_id = ${runId}
      LIMIT 1
    `;
      return rows.length > 0;
    },
    Effect.mapError(toUserQuestionsError("hasTrackedMessage")),
  );

  const settleRun: UserQuestionsService["Service"]["settleRun"] = Effect.fn(
    "UserQuestions.settleRun",
  )(
    function* (input) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const status = answerStatusFromReply(input.assistantText, input.runStatus);
      const hasReply = input.assistantText.trim() !== "";
      const shortA = hasReply
        ? shortenAnswer(input.assistantText)
        : input.runStatus === "failed"
          ? FAILED_ANSWER_PLACEHOLDER
          : input.runStatus === "interrupted" || input.runStatus === "cancelled"
            ? INTERRUPTED_ANSWER_PLACEHOLDER
            : "";
      const answeredAt = status === "answered" || status === "partial" ? now : null;
      const id = questionIdFor(input.threadId, input.messageId);
      const existing = yield* sql<{ readonly id: string; readonly status: string }>`
      SELECT id, status FROM user_questions
      WHERE (thread_id = ${input.threadId} AND message_id = ${input.messageId})
         OR (thread_id = ${input.threadId} AND run_id = ${input.runId})
      LIMIT 1
    `;
      if (existing.length > 0) {
        const row = existing[0]!;
        // Preserve explicit user dismissal or manual completion edits.
        if (row.status === "dismissed") return false;
        yield* sql`
        UPDATE user_questions
        SET run_id = COALESCE(run_id, ${input.runId}),
            short_answer = CASE
              WHEN status = 'open' AND (
                short_answer = ''
                OR (${hasReply ? 1 : 0} = 1 AND short_answer IN (${FAILED_ANSWER_PLACEHOLDER}, ${INTERRUPTED_ANSWER_PLACEHOLDER}))
              )
              THEN ${shortA}
              ELSE short_answer
            END,
            status = CASE WHEN status = 'open' THEN ${status} ELSE status END,
            answered_at = COALESCE(answered_at, ${answeredAt}),
            updated_at = ${now}
        WHERE id = ${row.id}
      `;
        return true;
      }
      if (
        !looksLikeUserQuestion(input.userText, {
          ...(input.minWords === undefined ? {} : { minWords: input.minWords }),
          ...(input.rule === undefined ? {} : { rule: input.rule }),
        })
      ) {
        return false;
      }
      const shortQ = shortenQuestion(input.userText);
      const topic = classifyTopic(input.userText, input.threadTitle);
      const source = input.source ?? "turnEnd";
      yield* sql`
      INSERT OR IGNORE INTO user_questions (
        id, thread_id, project_id, thread_title, message_id, run_id,
        short_question, original_text, short_answer, topic, status, source,
        created_at, updated_at, answered_at
      ) VALUES (
        ${id}, ${input.threadId}, ${input.projectId}, ${input.threadTitle}, ${input.messageId}, ${input.runId},
        ${shortQ}, ${clipOriginal(input.userText)}, ${shortA}, ${topic}, ${status}, ${source},
        ${input.createdAt}, ${now}, ${answeredAt}
      )
    `;
      return true;
    },
    Effect.mapError(toUserQuestionsError("settleRun")),
  );

  const list: UserQuestionsService["Service"]["list"] = Effect.fn("UserQuestions.list")(
    function* (input) {
      const countRows = yield* sql<{ readonly status: string; readonly count: number }>`
        SELECT status, COUNT(*) AS count FROM user_questions GROUP BY status
      `;
      let open = 0;
      let partial = 0;
      let answered = 0;
      let dismissed = 0;
      for (const row of countRows) {
        if (row.status === "open") open = Number(row.count);
        else if (row.status === "partial") partial = Number(row.count);
        else if (row.status === "answered") answered = Number(row.count);
        else if (row.status === "dismissed") dismissed = Number(row.count);
      }
      const counts: UserQuestionsCounts = {
        total: open + partial + answered + dismissed,
        open,
        partial,
        answered,
        dismissed,
      };
      const limit = input.limit ?? 100;
      const offset = input.offset ?? 0;
      const statusFilter = input.status ?? null;
      const topicFilter = input.topic?.trim() ? input.topic.trim() : null;
      const threadFilter = input.threadId ?? null;
      const queryText = input.query?.trim() ? `%${input.query.trim().toLowerCase()}%` : null;

      const totalRows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM user_questions
        WHERE (${statusFilter} IS NULL OR status = ${statusFilter})
          AND (${topicFilter} IS NULL OR topic = ${topicFilter})
          AND (${threadFilter} IS NULL OR thread_id = ${threadFilter})
          AND (${queryText} IS NULL
               OR LOWER(short_question) LIKE ${queryText}
               OR LOWER(short_answer) LIKE ${queryText}
               OR LOWER(thread_title) LIKE ${queryText}
               OR LOWER(topic) LIKE ${queryText})
      `;
      const rows = yield* sql<QuestionRow>`
        SELECT id, thread_id, project_id, thread_title, message_id, run_id,
               short_question, original_text, short_answer, topic, status, source,
               created_at, updated_at, answered_at
        FROM user_questions
        WHERE (${statusFilter} IS NULL OR status = ${statusFilter})
          AND (${topicFilter} IS NULL OR topic = ${topicFilter})
          AND (${threadFilter} IS NULL OR thread_id = ${threadFilter})
          AND (${queryText} IS NULL
               OR LOWER(short_question) LIKE ${queryText}
               OR LOWER(short_answer) LIKE ${queryText}
               OR LOWER(thread_title) LIKE ${queryText}
               OR LOWER(topic) LIKE ${queryText})
        ORDER BY
          CASE status
            WHEN 'open' THEN 0
            WHEN 'partial' THEN 1
            WHEN 'answered' THEN 2
            ELSE 3
          END,
          created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
      return {
        items: rows.map(rowToQuestion),
        total: Number(totalRows[0]?.count ?? 0),
        counts,
      };
    },
    Effect.mapError(toUserQuestionsError("list")),
  );

  const update: UserQuestionsService["Service"]["update"] = Effect.fn("UserQuestions.update")(
    function* (input) {
      const existingRows = yield* sql<QuestionRow>`
        SELECT id, thread_id, project_id, thread_title, message_id, run_id,
               short_question, original_text, short_answer, topic, status, source,
               created_at, updated_at, answered_at
        FROM user_questions
        WHERE id = ${input.id}
        LIMIT 1
      `;
      const current = existingRows[0];
      if (!current) {
        return yield* new UserQuestionsError({ message: `Question ${input.id} was not found.` });
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const nextStatus = input.status ?? current.status;
      const nextShortQ = input.shortQuestion ?? current.short_question;
      const nextShortA = input.shortAnswer ?? current.short_answer;
      const nextTopic = input.topic ?? current.topic;
      const nextAnsweredAt =
        input.status === "open"
          ? null
          : input.status === "answered" || input.status === "partial"
            ? (current.answered_at ?? now)
            : current.answered_at;
      yield* sql`
        UPDATE user_questions
        SET status = ${nextStatus},
            short_question = ${nextShortQ},
            short_answer = ${nextShortA},
            topic = ${nextTopic},
            answered_at = ${nextAnsweredAt},
            updated_at = ${now}
        WHERE id = ${input.id}
      `;
      const updatedRows = yield* sql<QuestionRow>`
        SELECT id, thread_id, project_id, thread_title, message_id, run_id,
               short_question, original_text, short_answer, topic, status, source,
               created_at, updated_at, answered_at
        FROM user_questions
        WHERE id = ${input.id}
        LIMIT 1
      `;
      return rowToQuestion(updatedRows[0]!);
    },
    Effect.mapError((cause) =>
      isUserQuestionsError(cause) ? cause : toUserQuestionsError("update")(cause),
    ),
  );

  const backfill: UserQuestionsService["Service"]["backfill"] = Effect.fn("UserQuestions.backfill")(
    function* (input) {
      const acquired = yield* Ref.modify(backfillRunning, (running) =>
        running ? [false, true] : [true, true],
      );
      if (!acquired) {
        return yield* new UserQuestionsError({
          message: "A question backfill is already running.",
        });
      }
      return yield* Effect.gen(function* () {
        const limitThreads = Math.min(input.limitThreads ?? 250, MAX_BACKFILL_THREADS);
        const threadRows = yield* sql<{
          readonly thread_id: string;
          readonly project_id: string;
          readonly title: string;
          readonly payload_json: string;
        }>`
      SELECT thread_id, project_id, title, payload_json
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
      ORDER BY updated_at DESC
      LIMIT ${limitThreads}
    `;
        const now = DateTime.formatIso(yield* DateTime.now);
        let scannedThreads = 0;
        let scannedMessages = 0;
        let inserted = 0;
        let skippedExisting = 0;

        for (const thread of threadRows) {
          if (isSubagentThreadPayload(thread.payload_json)) {
            continue;
          }
          scannedThreads += 1;
          const msgRows = yield* sql<{
            readonly message_id: string;
            readonly run_id: string | null;
            readonly role: string;
            readonly created_at: string;
            readonly payload_json: string;
          }>`
        SELECT message_id, run_id, role, created_at, payload_json
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${thread.thread_id}
        ORDER BY created_at ASC
      `;
          const messages = msgRows.flatMap((row) => {
            const parsed = parseMessagePayload(row.payload_json);
            if (parsed === undefined) return [];
            return [
              {
                messageId: row.message_id,
                runId: row.run_id,
                role: row.role,
                createdAt: row.created_at,
                ...parsed,
              },
            ];
          });

          for (let idx = 0; idx < messages.length; idx += 1) {
            const msg = messages[idx]!;
            if (
              msg.role !== "user" ||
              msg.createdBy !== "user" ||
              msg.hasNotification ||
              msg.text === ""
            ) {
              continue;
            }
            scannedMessages += 1;
            if (!looksLikeUserQuestion(msg.text)) continue;

            let assistantText = "";
            for (let next = idx + 1; next < messages.length; next += 1) {
              const candidate = messages[next]!;
              if (
                candidate.role === "user" &&
                candidate.createdBy === "user" &&
                !candidate.hasNotification
              ) {
                break;
              }
              if (candidate.role === "assistant" && candidate.text !== "") {
                assistantText = candidate.text;
              }
            }
            const id = questionIdFor(thread.thread_id, msg.messageId);
            const existing = yield* sql<{ readonly id: string }>`
          SELECT id FROM user_questions
          WHERE thread_id = ${thread.thread_id} AND message_id = ${msg.messageId}
          LIMIT 1
        `;
            if (existing.length > 0) {
              skippedExisting += 1;
              continue;
            }
            const status = answerStatusFromReply(
              assistantText,
              assistantText === "" ? "interrupted" : "completed",
            );
            const shortQ = shortenQuestion(msg.text);
            const shortA = assistantText === "" ? "" : shortenAnswer(assistantText);
            const topic = classifyTopic(msg.text, thread.title);
            const answeredAt = status === "answered" || status === "partial" ? msg.createdAt : null;
            yield* sql`
          INSERT OR IGNORE INTO user_questions (
            id, thread_id, project_id, thread_title, message_id, run_id,
            short_question, original_text, short_answer, topic, status, source,
            created_at, updated_at, answered_at
          ) VALUES (
            ${id}, ${thread.thread_id}, ${thread.project_id}, ${thread.title}, ${msg.messageId}, ${msg.runId},
            ${shortQ}, ${clipOriginal(msg.text)}, ${shortA}, ${topic}, ${status}, 'backfill',
            ${msg.createdAt}, ${now}, ${answeredAt}
          )
        `;
            inserted += 1;
          }
        }
        return { scannedThreads, scannedMessages, inserted, skippedExisting };
      }).pipe(Effect.ensuring(Ref.set(backfillRunning, false)));
    },
    Effect.mapError((cause) =>
      isUserQuestionsError(cause) ? cause : toUserQuestionsError("backfill")(cause),
    ),
  );

  return UserQuestionsService.of({
    recordPending,
    settleRun,
    hasTrackedMessage,
    list,
    update,
    backfill,
  });
});

export const layer = Layer.effect(UserQuestionsService, make);
