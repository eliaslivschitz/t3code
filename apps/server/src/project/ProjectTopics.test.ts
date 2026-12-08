import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, TextGenerationError, ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProjectTopics from "./ProjectTopics.ts";

type Generate = TextGeneration.TextGeneration["Service"]["generateTranscriptionPostProcessing"];
type TagCommand = { readonly threadId: string; readonly tag: string; readonly tagged: boolean };

const projectId = ProjectId.make("project:topics");
const at = "2026-12-01T00:00:00.000Z";

const readTags = (sql: SqlClient.SqlClient, threadId: string) =>
  sql<{ payload: string }>`
    SELECT payload_json AS payload FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`.pipe(
    Effect.map(([row]): Array<string> => JSON.parse(row?.payload ?? "{}").tags ?? []),
  );

/**
 * Threads apply `thread.tag.set` to the projection the way the orchestrator's reducer does.
 * The model, when there is one, sees the same database.
 */
const layerTopics = (
  commands: Array<TagCommand>,
  model: ((sql: SqlClient.SqlClient) => Generate) | null,
) => {
  const layerFakes = Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
        dispatch: (command) =>
          Effect.gen(function* () {
            if (command.type !== "thread.tag.set") return yield* Effect.die(command.type);
            const { threadId, tag, tagged } = command;
            commands.push({ threadId, tag, tagged });
            const tags = yield* readTags(sql, threadId);
            const next = tagged
              ? tags.includes(tag)
                ? tags
                : [...tags, tag]
              : tags.filter((existing) => existing !== tag);
            yield* sql`UPDATE orchestration_v2_projection_threads
              SET payload_json = json_set(payload_json, '$.tags', json(${JSON.stringify(next)}))
              WHERE thread_id = ${threadId}`;
            return { sequence: commands.length, storedEvents: [] };
          }).pipe(Effect.orDie),
      });
      return model === null
        ? threads
        : Layer.merge(
            threads,
            Layer.mock(TextGeneration.TextGeneration)({
              generateTranscriptionPostProcessing: model(sql),
            }),
          );
    }),
  );
  return ProjectTopics.layer.pipe(
    Layer.provide(
      Layer.mergeAll(layerFakes, ServerSettings.layerTest(), SecureRandom.layerWebCrypto),
    ),
    Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeServices.layer)),
  );
};

const seed = (
  threads: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly tags: ReadonlyArray<string>;
    readonly project?: string;
  }>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projection_projects
      (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${projectId},'Topics','/topics','[]',${at},${at})`;
    for (const thread of threads) {
      yield* sql`INSERT INTO orchestration_v2_projection_threads
        (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,archived_at,payload_json)
        VALUES (${thread.id},${thread.project ?? projectId},${thread.title},'codex','default','default',${at},${at},NULL,${JSON.stringify({ tags: thread.tags })})`;
    }
    const tagsOf = (...ids: ReadonlyArray<string>) =>
      Effect.forEach(ids, (id) => readTags(sql, id));
    return { tagsOf };
  });

it.effect(
  "organize asks the model once, reuses stored spelling, and never moves a placed thread",
  () => {
    const commands: Array<TagCommand> = [];
    const prompts: Array<string> = [];
    const model =
      (sql: SqlClient.SqlClient): Generate =>
      (input) =>
        Effect.gen(function* () {
          prompts.push(input.prompt);
          // Someone files "d" by hand while the model is thinking.
          yield* sql`UPDATE orchestration_v2_projection_threads
          SET payload_json = '{"tags":["topic:Invoices"]}' WHERE thread_id = 'd'`;
          return {
            transcription: JSON.stringify({
              topics: [
                { name: "android", threads: [1] },
                { name: '"Billing."', threads: [2, 3] },
              ],
            }),
          };
        }).pipe(Effect.orDie);
    return Effect.gen(function* () {
      const { tagsOf } = yield* seed([
        { id: "a", title: "Fix Android build", tags: ["topic:Android"] },
        { id: "b", title: "Android notifications crash", tags: [] },
        { id: "c", title: "Billing page totals", tags: ["pinned"] },
        { id: "d", title: "Billing invoice email", tags: [] },
      ]);
      const topics = yield* ProjectTopics.ProjectTopics;

      const result = yield* topics.organize({ projectId });

      assert.deepStrictEqual(result, {
        assigned: [
          { threadId: ThreadId.make("b"), topic: "Android" },
          { threadId: ThreadId.make("c"), topic: "Billing" },
        ],
        by: "model",
      });
      assert.strictEqual(prompts.length, 1);
      assert.include(prompts[0], "- Android");
      assert.include(prompts[0], "1: Android notifications crash");
      assert.notInclude(prompts[0], "Fix Android build");
      assert.deepStrictEqual(yield* tagsOf("a", "b", "c", "d"), [
        ["topic:Android"],
        ["topic:Android"],
        ["pinned", "topic:Billing"],
        ["topic:Invoices"],
      ]);
      assert.isTrue(commands.every((command) => command.tagged));
    }).pipe(Effect.provide(layerTopics(commands, model)));
  },
);

const failingModel = (): Generate => () =>
  Effect.fail(
    new TextGenerationError({
      operation: "generateTranscriptionPostProcessing",
      detail: "No provider is signed in.",
    }),
  );

it.effect.each([
  { name: "no text generation", model: null },
  { name: "a failing model", model: failingModel },
])("organize falls back to title keywords with $name", ({ model }) =>
  Effect.gen(function* () {
    const { tagsOf } = yield* seed([
      { id: "layout", title: "Search page layout", tags: ["topic:Layout"] },
      { id: "x1", title: "Search results ranking", tags: [] },
      { id: "x2", title: "Search filter chips", tags: [] },
      { id: "x3", title: "Release notes", tags: [] },
    ]);
    const topics = yield* ProjectTopics.ProjectTopics;

    const result = yield* topics.organize({ projectId });

    assert.strictEqual(result.by, "keywords");
    assert.deepStrictEqual(
      result.assigned.toSorted((a, b) => a.threadId.localeCompare(b.threadId)),
      [
        { threadId: ThreadId.make("x1"), topic: "Search" },
        { threadId: ThreadId.make("x2"), topic: "Search" },
      ],
    );
    assert.deepStrictEqual(yield* tagsOf("layout", "x1", "x2", "x3"), [
      ["topic:Layout"],
      ["topic:Search"],
      ["topic:Search"],
      [],
    ]);
  }).pipe(Effect.provide(layerTopics([], model))),
);

it.effect("rename moves every thread of the topic in the project and keeps other tags", () => {
  const commands: Array<TagCommand> = [];
  return Effect.gen(function* () {
    const { tagsOf } = yield* seed([
      { id: "r1", title: "One", tags: ["pinned", "topic:Web"] },
      { id: "r2", title: "Two", tags: ["topic:Old", "topic:Web"] },
      { id: "r3", title: "Three", tags: ["topic:Mobile"] },
      { id: "r4", title: "Elsewhere", tags: ["topic:Web"], project: "project:other" },
    ]);
    const topics = yield* ProjectTopics.ProjectTopics;

    const result = yield* topics.renameTopic({ projectId, from: "Web", to: " Frontend " });

    assert.deepStrictEqual(result, { moved: 2 });
    assert.deepStrictEqual(yield* tagsOf("r1", "r2", "r3", "r4"), [
      ["pinned", "topic:Frontend"],
      ["topic:Frontend"],
      ["topic:Mobile"],
      ["topic:Web"],
    ]);
    // The new topic lands before the old ones go, so the thread is never shown without one.
    assert.deepStrictEqual(
      commands.filter((command) => command.threadId === "r2"),
      [
        { threadId: "r2", tag: "topic:Frontend", tagged: true },
        { threadId: "r2", tag: "topic:Old", tagged: false },
        { threadId: "r2", tag: "topic:Web", tagged: false },
      ],
    );
  }).pipe(Effect.provide(layerTopics(commands, null)));
});

it.effect("set moves a thread, clears it, and rejects an empty name or a missing thread", () => {
  const commands: Array<TagCommand> = [];
  return Effect.gen(function* () {
    const { tagsOf } = yield* seed([{ id: "s1", title: "One", tags: ["topic:A", "pinned"] }]);
    const topics = yield* ProjectTopics.ProjectTopics;
    const threadId = ThreadId.make("s1");

    assert.deepStrictEqual(yield* topics.setThreadTopic({ threadId, topic: "B" }), { topic: "B" });
    assert.deepStrictEqual(commands, [
      { threadId: "s1", tag: "topic:B", tagged: true },
      { threadId: "s1", tag: "topic:A", tagged: false },
    ]);
    assert.deepStrictEqual(yield* tagsOf("s1"), [["pinned", "topic:B"]]);

    assert.deepStrictEqual(yield* topics.setThreadTopic({ threadId, topic: null }), {
      topic: null,
    });
    assert.deepStrictEqual(yield* tagsOf("s1"), [["pinned"]]);

    const empty = yield* Effect.flip(topics.setThreadTopic({ threadId, topic: '""' }));
    assert.strictEqual(empty.message, "A topic name must be one short line of text.");
    const missing = yield* Effect.flip(
      topics.setThreadTopic({ threadId: ThreadId.make("gone"), topic: "B" }),
    );
    assert.strictEqual(missing.message, "The thread was not found.");
  }).pipe(Effect.provide(layerTopics(commands, null)));
});
