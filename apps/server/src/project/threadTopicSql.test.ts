import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { cleanThreadTopic, threadTopicFromTags } from "@t3tools/contracts/threadTags";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import { BLANK_TOPIC_CHARACTERS, hasTopic, topicTagColumn } from "./threadTopicSql.ts";

it("lists exactly the characters a topic name made only of them cleans away", () => {
  const blank = new Set(BLANK_TOPIC_CHARACTERS);
  const differs: Array<string> = [];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    const character = String.fromCodePoint(codePoint);
    if (blank.has(character) !== (cleanThreadTopic(character) === "")) {
      differs.push(`U+${codePoint.toString(16).toUpperCase()}`);
    }
  }
  assert.deepStrictEqual(differs, []);
});

it.effect("SQL reads the same topic tag as threadTopicFromTags", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const cases: ReadonlyArray<ReadonlyArray<string>> = [
      ...[...BLANK_TOPIC_CHARACTERS].map((character) => [`topic:${character}${character}`]),
      ["topic:Web", "topic:..."],
      ["topic:Web", "topic: “;” ", "pinned"],
      ["topic:...", "topic:Web."],
      ["topic:מס'"],
      ["topic:A", "topic:B"],
      ["topic:", "topic:  "],
      ["pinned"],
      [],
    ];
    for (const [index, tags] of cases.entries()) {
      yield* sql`INSERT INTO orchestration_v2_projection_threads
        (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES (${`t${index}`},'p','t','codex','full-access','default','2026-12-01','2026-12-01',${JSON.stringify({ tags })})`;
    }
    const rows = yield* sql<{ id: string; tag: string | null; placed: number }>`
      SELECT t.thread_id AS id, ${topicTagColumn(sql)} AS tag, ${hasTopic(sql)} AS placed
      FROM orchestration_v2_projection_threads t ORDER BY t.rowid`;
    assert.deepStrictEqual(
      rows.map(({ tag, placed }) => ({
        topic: threadTopicFromTags(tag === null ? [] : [tag]),
        placed: placed === 1,
      })),
      cases.map((tags) => ({
        topic: threadTopicFromTags(tags),
        placed: threadTopicFromTags(tags) !== null,
      })),
    );
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);
