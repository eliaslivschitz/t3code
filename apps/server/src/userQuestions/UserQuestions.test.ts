import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { readMagicComposerWay } from "../magicComposer/way.ts";
import UserQuestionsMigration from "../persistence/Migrations/139_UserQuestions.ts";
import {
  answerStatusFromReply,
  classifyTopic,
  looksLikeUserQuestion,
  shortenAnswer,
  shortenQuestion,
} from "./heuristics.ts";
import * as UserQuestionsService from "./UserQuestionsService.ts";

const makeTestLayer = () => {
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const schema = Layer.effectDiscard(UserQuestionsMigration).pipe(Layer.provide(sqlite));
  const service = UserQuestionsService.layer.pipe(Layer.provide(sqlite), Layer.provide(schema));
  return Layer.mergeAll(sqlite, schema, service, NodeServices.layer);
};

describe("userQuestions heuristics", () => {
  it("detects Hebrew and English questions while skipping noise", () => {
    expect(looksLikeUserQuestion("איך אנחנו מנהלים את השרת?")).toBe(true);
    expect(looksLikeUserQuestion("What is the difference between Caddy and Traefik")).toBe(true);
    expect(looksLikeUserQuestion("יש דרך לחבר גם את הטלוויזיה")).toBe(true);
    expect(looksLikeUserQuestion("למה זה נתקע")).toBe(true);
    expect(looksLikeUserQuestion("/compact")).toBe(false);
    expect(looksLikeUserQuestion("כן")).toBe(false);
    expect(looksLikeUserQuestion("תמזג")).toBe(false);
    expect(looksLikeUserQuestion("ok")).toBe(false);
    expect(looksLikeUserQuestion("בדיקה", { rule: "בדיקה" })).toBe(true);
  });

  it("extracts the interrogative sentence and cleans markdown from answers", () => {
    const q = shortenQuestion(
      "דיברנו על הרבה דברים בבוקר. איך Magic Composer עובד עם ההגדרות? תודה מראש.",
    );
    expect(q).toBe("איך Magic Composer עובד עם ההגדרות?");
    expect(shortenAnswer("### כותרת\n**כן** — עובד ```ts\nconst x = 1\n``` מעולה")).toBe(
      "כותרת כן — עובד מעולה",
    );
  });

  it("classifies topics and maps terminal run outcomes to statuses", () => {
    expect(classifyTopic("איך מעדכנים את Magic Composer?", "עדכונים")).toBe("Magic Composer / T3");
    expect(classifyTopic("למה הדיקטציה ב-Hex לא עבדה?", "קול")).toBe("קול והכתבה");
    expect(answerStatusFromReply("", "failed")).toBe("open");
    expect(answerStatusFromReply("You've hit your weekly limit · resets Dec 30", "completed")).toBe(
      "open",
    );
    expect(answerStatusFromReply("כן.", "completed")).toBe("partial");
    expect(
      answerStatusFromReply(
        "כן — ההגדרות עברו לרמת המשתמש ומסתנכרנות בין כל המכונות המחוברות.",
        "completed",
      ),
    ).toBe("answered");
  });
});

describe("UserQuestionsService", () => {
  it.effect("tracks, settles, filters, updates reverse states, and backfills idempotently", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* UserQuestionsService.UserQuestionsService;

      const threadId = ThreadId.make("thread-1");
      const projectId = ProjectId.make("proj-1");
      const msgId = MessageId.make("msg-1");
      const runId = RunId.make("run-1");

      const firstRecord = yield* service.recordPending({
        threadId,
        projectId,
        threadTitle: "Magic Composer updates",
        messageId: msgId,
        runId: null,
        text: "איך מוסיפים Node חדש לפייפליין של Magic Composer?",
        source: "magicComposer",
        createdAt: "2026-12-27T10:00:00.000Z",
      });
      expect(firstRecord).toBe(true);

      const settled = yield* service.settleRun({
        threadId,
        runId,
        projectId,
        threadTitle: "Magic Composer updates",
        messageId: msgId,
        userText: "איך מוסיפים Node חדש לפייפליין של Magic Composer?",
        assistantText:
          "מוסיפים את הסכמה ב-MagicComposerStepParams, את ברירת המחדל ב-MAGIC_COMPOSER_STEPS ואת השלב ב-way.ts.",
        runStatus: "completed",
        createdAt: "2026-12-27T10:00:00.000Z",
      });
      expect(settled).toBe(true);

      const listed = yield* service.list({});
      expect(listed.counts.answered).toBe(1);
      expect(listed.items[0]?.status).toBe("answered");
      expect(listed.items[0]?.topic).toBe("Magic Composer / T3");
      expect(listed.items[0]?.source).toBe("magicComposer");

      const reopened = yield* service.update({
        id: listed.items[0]!.id,
        status: "open",
        shortQuestion: "איך מוסיפים Node ל-Magic Composer?",
      });
      expect(reopened.status).toBe("open");
      expect(reopened.answeredAt).toBeNull();
      expect(reopened.shortQuestion).toBe("איך מוסיפים Node ל-Magic Composer?");

      const dismissed = yield* service.update({
        id: listed.items[0]!.id,
        status: "dismissed",
      });
      expect(dismissed.status).toBe("dismissed");

      const settleAfterDismiss = yield* service.settleRun({
        threadId,
        runId,
        projectId,
        threadTitle: "Magic Composer updates",
        messageId: msgId,
        userText: "איך מוסיפים Node חדש לפייפליין של Magic Composer?",
        assistantText: "תשובה חדשה שלא אמורה לדרוס דחייה ידנית.",
        runStatus: "completed",
        createdAt: "2026-12-27T10:00:00.000Z",
      });
      expect(settleAfterDismiss).toBe(false);

      yield* sql`
        CREATE TABLE orchestration_v2_projection_threads (
          thread_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT,
          payload_json TEXT NOT NULL
        )
      `;
      yield* sql`
        CREATE TABLE orchestration_v2_projection_messages (
          message_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          run_id TEXT,
          role TEXT NOT NULL,
          created_at TEXT NOT NULL,
          payload_json TEXT NOT NULL
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, updated_at, deleted_at, payload_json)
        VALUES ('thread-backfill', 'proj-1', 'Coolify VPS', '2026-12-27T12:00:00.000Z', NULL, '{}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, created_at, payload_json)
        VALUES
          ('m-q', 'thread-backfill', 'r-1', 'user', '2026-12-27T11:00:00.000Z', '{"createdBy":"user","text":"למה צריך גם Caddy וגם Nginx ב-VPS?"}'),
          ('m-a', 'thread-backfill', 'r-1', 'assistant', '2026-12-27T11:00:10.000Z', '{"createdBy":"agent","text":"Nginx מובנה בתוך Coolify ללוח הניהול, ואפשר לעבור ל-Traefik במקום Caddy."}'),
          ('m-ok', 'thread-backfill', 'r-2', 'user', '2026-12-27T11:01:00.000Z', '{"createdBy":"user","text":"כן"}')
      `;

      const bf1 = yield* service.backfill({});
      expect(bf1.scannedThreads).toBe(1);
      expect(bf1.inserted).toBe(1);

      const bf2 = yield* service.backfill({});
      expect(bf2.inserted).toBe(0);
      expect(bf2.skippedExisting).toBe(1);

      const filtered = yield* service.list({ query: "nginx" });
      expect(filtered.total).toBe(1);
      expect(filtered.items[0]?.topic).toBe("VPS · Docker · Coolify");

      const hugeText = `איך פותרים את הבעיה הזאת? ${"א".repeat(20_000)}`;
      yield* service.recordPending({
        threadId,
        projectId,
        threadTitle: "Huge prompt",
        messageId: MessageId.make("msg-huge"),
        runId: null,
        text: hugeText,
        source: "turnEnd",
      });
      const hugeList = yield* service.list({ query: "פותרים" });
      expect(hugeList.items[0]?.originalText.length).toBe(16_000);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "replaces failure placeholder on retry with the same runId while preserving manual edits",
    () =>
      Effect.gen(function* () {
        const service = yield* UserQuestionsService.UserQuestionsService;
        const threadId = ThreadId.make("thread-retry");
        const projectId = ProjectId.make("proj-1");
        const msgId = MessageId.make("msg-retry");
        const runId = RunId.make("run-retry");
        const createdAt = "2026-12-28T00:00:00.000Z";

        yield* service.settleRun({
          threadId,
          runId,
          projectId,
          threadTitle: "Retry check",
          messageId: msgId,
          userText: "למה הבנייה נכשלה אתמול?",
          assistantText: "",
          runStatus: "failed",
          createdAt,
        });
        const failed = yield* service.list({ threadId });
        expect(failed.items[0]?.status).toBe("open");
        expect(failed.items[0]?.shortAnswer).toBe("הריצה נכשלה לפני שניתנה תשובה.");

        // Another empty terminal retry keeps the original failure note.
        yield* service.settleRun({
          threadId,
          runId,
          projectId,
          threadTitle: "Retry check",
          messageId: msgId,
          userText: "למה הבנייה נכשלה אתמול?",
          assistantText: "",
          runStatus: "interrupted",
          createdAt,
        });
        const stillFailed = yield* service.list({ threadId });
        expect(stillFailed.items[0]?.status).toBe("open");
        expect(stillFailed.items[0]?.shortAnswer).toBe("הריצה נכשלה לפני שניתנה תשובה.");

        // A successful retry replaces the placeholder and marks the question answered.
        yield* service.settleRun({
          threadId,
          runId,
          projectId,
          threadTitle: "Retry check",
          messageId: msgId,
          userText: "למה הבנייה נכשלה אתמול?",
          assistantText: "הבנייה נכשלה בגלל ייבוא חסר ותוקנה בקומיט האחרון ב-main.",
          runStatus: "completed",
          createdAt,
        });
        const answered = yield* service.list({ threadId });
        expect(answered.items[0]?.status).toBe("answered");
        expect(answered.items[0]?.shortAnswer).toBe(
          "הבנייה נכשלה בגלל ייבוא חסר ותוקנה בקומיט האחרון ב-main.",
        );
        expect(answered.items[0]?.answeredAt).not.toBeNull();

        // Reopening with a manual note preserves the user's text on subsequent settle calls.
        yield* service.update({
          id: answered.items[0]!.id,
          status: "open",
          shortAnswer: "הערה ידנית שלי",
        });
        yield* service.settleRun({
          threadId,
          runId,
          projectId,
          threadTitle: "Retry check",
          messageId: msgId,
          userText: "למה הבנייה נכשלה אתמול?",
          assistantText: "תשובה אוטומטית נוספת שלא אמורה לדרוס הערה ידנית.",
          runStatus: "completed",
          createdAt,
        });
        const preserved = yield* service.list({ threadId });
        expect(preserved.items[0]?.shortAnswer).toBe("הערה ידנית שלי");
      }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("readMagicComposerWay trackQuestion pass-through", () => {
  it("keeps trackQuestion as a known walked step without dropping wires", () => {
    const way = readMagicComposerWay({
      nodes: [
        { id: "from-thread", type: "from-thread", params: {} },
        { id: "track-1", type: "trackQuestion", params: { rule: "האם", minWords: 5 } },
        { id: "send", type: "send", params: {} },
      ],
      wires: [
        { from: "from-thread", out: "out", to: "track-1", in: "in" },
        { from: "track-1", out: "out", to: "send", in: "in" },
      ],
    });
    expect(way.passedOver).toEqual([]);
    const start = way.start("existing");
    expect(start?.first?.type).toBe("trackQuestion");
    if (start?.first?.type === "trackQuestion") {
      expect(start.first.params).toEqual({ rule: "האם", minWords: 5 });
    }
    expect(way.after("track-1")?.type).toBe("send");
  });
});
