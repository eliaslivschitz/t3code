import { THREAD_TOPIC_TAG_PREFIX } from "@t3tools/contracts";
import type * as SqlClient from "effect/sql/SqlClient";

const isTopicTag = (sql: SqlClient.SqlClient) =>
  sql`substr(j.value, 1, ${THREAD_TOPIC_TAG_PREFIX.length}) = ${THREAD_TOPIC_TAG_PREFIX}
    AND trim(substr(j.value, ${THREAD_TOPIC_TAG_PREFIX.length + 1})) <> ''`;

/** The raw last topic tag of the thread aliased `t`; read it with `threadTopicFromTags`. */
export const topicTagColumn = (sql: SqlClient.SqlClient) =>
  sql`(SELECT j.value FROM json_each(t.payload_json, '$.tags') j
    WHERE ${isTopicTag(sql)} ORDER BY j.key DESC LIMIT 1)`;

/** Whether the thread aliased `t` has a topic. */
export const hasTopic = (sql: SqlClient.SqlClient) =>
  sql`EXISTS (SELECT 1 FROM json_each(t.payload_json, '$.tags') j WHERE ${isTopicTag(sql)})`;
