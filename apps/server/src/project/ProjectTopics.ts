import {
  CommandId,
  type ProjectId,
  type ProjectTopicRenameInput,
  type ProjectTopicRenameResult,
  type ProjectTopicsOrganizeInput,
  type ProjectTopicsOrganizeResult,
  THREAD_TOPIC_TAG_PREFIX,
  ThreadId,
  ThreadTopic,
  type ThreadTopicSetInput,
  type ThreadTopicSetResult,
  threadTopicFromTags,
  threadTopicTag,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { indexThreadTopics, MAX_PROJECT_TOPICS } from "@t3tools/shared/projectThreadTopics";
import { extractJsonObject } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { topicTagColumn } from "./threadTopicSql.ts";

export class ProjectTopicsError extends Schema.TaggedError<ProjectTopicsError>()(
  "ProjectTopicsError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * A thread's topic is its `topic:<name>` tag. Organizing only fills threads that have none,
 * so a topic someone chose, by hand or by an earlier organize, is never replaced.
 */
export class ProjectTopics extends Context.Service<
  ProjectTopics,
  {
    /** Sorts up to the newest {@link MAX_ORGANIZED_THREADS} threads without a topic into topics. */
    readonly organize: (
      input: ProjectTopicsOrganizeInput,
    ) => Effect.Effect<ProjectTopicsOrganizeResult, ProjectTopicsError>;
    readonly setThreadTopic: (
      input: ThreadTopicSetInput,
    ) => Effect.Effect<ThreadTopicSetResult, ProjectTopicsError>;
    /** Renames a topic on every thread of the project; an existing name merges the two. */
    readonly renameTopic: (
      input: ProjectTopicRenameInput,
    ) => Effect.Effect<ProjectTopicRenameResult, ProjectTopicsError>;
  }
>()("t3/project/ProjectTopics") {}

const MAX_ORGANIZED_THREADS = 150;

const ModelTopics = Schema.Struct({
  topics: Schema.Array(
    Schema.Struct({ name: Schema.String, threads: Schema.Array(Schema.Number) }),
  ),
});
const decodeModelTopics = Schema.decodeEffect(Schema.fromJsonString(ModelTopics));
const decodeTopic = Schema.decodeUnknownOption(ThreadTopic);

const keyOf = (topic: string) => topic.normalize("NFC").toLocaleLowerCase();
const normalizeTopic = (name: string) =>
  decodeTopic(name.replace(/^["'“”«»]+|["'“”«».]+$/gu, "").replace(/\s+/gu, " "));

function organizePrompt(titles: ReadonlyArray<string>, existing: ReadonlyArray<string>): string {
  return [
    "Sort a software project's chat threads into topics: the named sections its dashboard groups threads under.",
    "",
    "Rules:",
    `1. Use between 3 and ${MAX_PROJECT_TOPICS} topics in total, fewer when there are few threads. Prefer broad topics that each hold several threads over many small ones.`,
    "2. Reuse an existing topic, spelled exactly as listed, whenever a thread fits it.",
    '3. A new topic name is 1 to 3 words naming an area of the product or of the work, such as "Android release", "Billing", or "חיפוש". Never a verb, a status, or a catch-all such as "Fixes", "Misc", or "Other".',
    "4. Write new topic names in the language most thread titles are written in.",
    "5. Put every thread in exactly one topic. Leave a thread out only when no topic fits it at all.",
    "",
    "Existing topics:",
    existing.length > 0 ? existing.map((topic) => `- ${topic}`).join("\n") : "(none)",
    "",
    "Threads, one per line as <number>: <title>",
    titles
      .map((title, index) => `${index + 1}: ${title.replace(/\s+/gu, " ").slice(0, 120)}`)
      .join("\n"),
    "",
    'Return only JSON matching {"topics": [{"name": "...", "threads": [1, 2]}]}.',
    'Wrap your JSON string as the value of the "transcription" field.',
  ].join("\n");
}

/** Keeps valid names, spells reused topics as stored, and caps new topics to the project's budget. */
function modelAssignments(
  output: typeof ModelTopics.Type,
  threadIds: ReadonlyArray<ThreadId>,
  existing: ReadonlyArray<string>,
): ReadonlyArray<{ readonly threadId: ThreadId; readonly topic: string }> {
  const stored = new Map(existing.map((topic) => [keyOf(topic), topic]));
  const groups = new Map<string, { topic: string; threads: ThreadId[] }>();
  const placed = new Set<number>();
  for (const entry of output.topics) {
    const name = Option.getOrUndefined(normalizeTopic(entry.name));
    if (name === undefined) continue;
    const topic = stored.get(keyOf(name)) ?? name;
    const group = groups.get(keyOf(topic)) ?? { topic, threads: [] };
    groups.set(keyOf(topic), group);
    for (const number of entry.threads) {
      const threadId = threadIds[number - 1];
      if (!Number.isInteger(number) || threadId === undefined || placed.has(number)) continue;
      placed.add(number);
      group.threads.push(threadId);
    }
  }
  const overBudget = [...groups.values()]
    .filter((group) => !stored.has(keyOf(group.topic)))
    .toSorted((a, b) => b.threads.length - a.threads.length)
    .slice(Math.max(0, MAX_PROJECT_TOPICS - existing.length));
  return [...groups.values()]
    .filter((group) => !overBudget.includes(group))
    .flatMap((group) => group.threads.map((threadId) => ({ threadId, topic: group.topic })));
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const locks = yield* KeyedLock.make<ThreadId>();

  const failWith = (message: string) => (cause: unknown) =>
    new ProjectTopicsError({ message, cause });

  const readProject = Effect.fn("ProjectTopics.readProject")(function* (projectId: ProjectId) {
    const unreadable = failWith("Could not read the project's threads.");
    const project =
      yield* sql`SELECT 1 FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL`.pipe(
        Effect.mapError(unreadable),
      );
    if (project.length === 0)
      return yield* new ProjectTopicsError({ message: "The project was not found." });
    const rows = yield* sql<{ threadId: string; title: string; tag: string | null }>`
      SELECT t.thread_id AS threadId, t.title, ${topicTagColumn(sql)} AS tag
      FROM orchestration_v2_projection_threads t
      WHERE t.project_id = ${projectId} AND t.deleted_at IS NULL
      ORDER BY t.updated_at DESC, t.thread_id`.pipe(Effect.mapError(unreadable));
    return rows.map((row) => ({
      threadId: ThreadId.make(row.threadId),
      title: row.title,
      topic: threadTopicFromTags(row.tag === null ? [] : [row.tag]),
    }));
  });

  const invalidTopic = () =>
    new ProjectTopicsError({ message: "A topic name must be one short line of text." });

  const setTag = Effect.fn("ProjectTopics.setTag")(function* (
    threadId: ThreadId,
    tag: string,
    tagged: boolean,
  ) {
    yield* threads
      .dispatch({
        type: "thread.tag.set",
        commandId: CommandId.make(`project-topics:${yield* random.uuidV4()}`),
        threadId,
        tag,
        tagged,
      })
      .pipe(Effect.mapError(failWith("Could not change the thread's topic.")));
  });

  /** Moves a thread to `topic` when `when` accepts its current topic. Adds before it removes, so the thread is never seen without one. */
  const retag = (
    threadId: ThreadId,
    topic: string | null,
    when: (current: string | null) => boolean,
  ) =>
    locks.withLock(
      threadId,
      Effect.gen(function* () {
        const rows = yield* sql<{ deletedAt: string | null; tag: string | null }>`
          SELECT t.deleted_at AS deletedAt, j.value AS tag
          FROM orchestration_v2_projection_threads t
          LEFT JOIN json_each(t.payload_json, '$.tags') j
            ON substr(j.value, 1, ${THREAD_TOPIC_TAG_PREFIX.length}) = ${THREAD_TOPIC_TAG_PREFIX}
          WHERE t.thread_id = ${threadId}
          ORDER BY j.key`.pipe(Effect.mapError(failWith("Could not read the thread.")));
        if (rows.length === 0 || rows[0]!.deletedAt !== null)
          return yield* new ProjectTopicsError({ message: "The thread was not found." });
        const tags = rows.flatMap((row) => (row.tag === null ? [] : [row.tag]));
        if (!when(threadTopicFromTags(tags))) return false;
        const wanted = topic === null ? null : threadTopicTag(topic);
        if (wanted !== null && !tags.includes(wanted)) yield* setTag(threadId, wanted, true);
        for (const tag of new Set(tags)) if (tag !== wanted) yield* setTag(threadId, tag, false);
        return true;
      }),
    );

  const askModel = Effect.fn("ProjectTopics.askModel")(function* (
    generator: TextGeneration.TextGeneration["Service"],
    open: ReadonlyArray<{ readonly threadId: ThreadId; readonly title: string }>,
    existing: ReadonlyArray<string>,
  ) {
    const modelSelection = (yield* settings.getSettings).textGenerationModelSelection;
    // Providers run in a working directory; sorting titles must not read a checkout.
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-topics-" });
    const reply = yield* generator.generateTranscriptionPostProcessing({
      cwd,
      modelSelection,
      prompt: organizePrompt(
        open.map((thread) => thread.title),
        existing,
      ),
    });
    const output = yield* decodeModelTopics(extractJsonObject(reply.transcription));
    return modelAssignments(
      output,
      open.map((thread) => thread.threadId),
      existing,
    );
  }, Effect.scoped);

  const organize: ProjectTopics["Service"]["organize"] = Effect.fn("ProjectTopics.organize")(
    function* ({ projectId }) {
      const rows = yield* readProject(projectId);
      const counts = new Map<string, number>();
      for (const row of rows)
        if (row.topic) counts.set(row.topic, (counts.get(row.topic) ?? 0) + 1);
      const existing = [...counts.keys()].toSorted((a, b) => counts.get(b)! - counts.get(a)!);
      const open = rows.filter((row) => row.topic === null).slice(0, MAX_ORGANIZED_THREADS);
      if (open.length === 0) return { assigned: [], by: "keywords" as const };

      const fromModel = Option.isNone(textGeneration)
        ? []
        : yield* askModel(textGeneration.value, open, existing.slice(0, 40)).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Organizing topics fell back to title keywords.", { cause }).pipe(
                Effect.as([]),
              ),
            ),
          );
      const by = fromModel.length > 0 ? ("model" as const) : ("keywords" as const);
      const openIds = new Set(open.map((row) => row.threadId));
      const guesses =
        by === "model"
          ? fromModel
          : [...indexThreadTopics(rows)].flatMap(([threadId, topic]) =>
              openIds.has(ThreadId.make(threadId))
                ? [{ threadId: ThreadId.make(threadId), topic }]
                : [],
            );
      const assigned: Array<{ threadId: ThreadId; topic: string }> = [];
      for (const guess of guesses) {
        const topic = Option.getOrUndefined(normalizeTopic(guess.topic));
        if (topic === undefined) continue;
        // Someone may have placed the thread while the model was thinking.
        if (yield* retag(guess.threadId, topic, (current) => current === null))
          assigned.push({ threadId: guess.threadId, topic });
      }
      return { assigned, by };
    },
  );

  const setThreadTopic: ProjectTopics["Service"]["setThreadTopic"] = Effect.fn(
    "ProjectTopics.setThreadTopic",
  )(function* ({ threadId, topic }) {
    const next = topic === null ? null : Option.getOrUndefined(normalizeTopic(topic));
    if (next === undefined) return yield* invalidTopic();
    yield* retag(threadId, next, () => true);
    return { topic: next };
  });

  const renameTopic: ProjectTopics["Service"]["renameTopic"] = Effect.fn(
    "ProjectTopics.renameTopic",
  )(function* ({ projectId, from, to }) {
    const target = Option.getOrUndefined(normalizeTopic(to));
    if (target === undefined) return yield* invalidTopic();
    if (target === from) return { moved: 0 };
    let moved = 0;
    for (const row of yield* readProject(projectId)) {
      if (row.topic !== from) continue;
      if (yield* retag(row.threadId, target, (current) => current === from)) moved++;
    }
    return { moved };
  });

  return ProjectTopics.of({ organize, setThreadTopic, renameTopic });
});

export const layer = Layer.effect(ProjectTopics, make);
