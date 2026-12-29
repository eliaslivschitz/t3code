import { CAMERA_THREAD_PREFIX } from "@t3tools/contracts/cameraTakes";
import { STUDIO_THREAD_PREFIX } from "@t3tools/contracts/studioCanvases";
import { THREAD_TOPIC_TAG_PREFIX } from "@t3tools/contracts/threadTags";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * The characters `cleanThreadTopic` erases from a name made only of them, so a tag such as
 * `topic:...` names no topic in SQL either. `threadTopicSql.test.ts` checks every code point.
 */
export const BLANK_TOPIC_CHARACTERS = "\t\n\v\f\r                  　﻿!\"',.:;?«»;‘’“”…";

const isTopicTag = (sql: SqlClient.SqlClient) =>
  sql`substr(j.value, 1, ${THREAD_TOPIC_TAG_PREFIX.length}) = ${THREAD_TOPIC_TAG_PREFIX}
    AND trim(substr(j.value, ${THREAD_TOPIC_TAG_PREFIX.length + 1}), ${BLANK_TOPIC_CHARACTERS}) <> ''`;

/** The raw last topic tag of the thread aliased `t`; read it with `threadTopicFromTags`. */
export const topicTagColumn = (sql: SqlClient.SqlClient) =>
  sql`(SELECT j.value FROM json_each(t.payload_json, '$.tags') j
    WHERE ${isTopicTag(sql)} ORDER BY j.key DESC LIMIT 1)`;

/** Whether the thread aliased `t` has a topic. */
export const hasTopic = (sql: SqlClient.SqlClient) =>
  sql`EXISTS (SELECT 1 FROM json_each(t.payload_json, '$.tags') j WHERE ${isTopicTag(sql)})`;

/** Whether thread lists show the thread aliased `t`, as `isListedThreadLineage` and `isMainThread` decide. */
export const listedThread = (sql: SqlClient.SqlClient) =>
  sql`json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
    AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
    AND json_extract(t.payload_json, '$.lineage.workflowStep') IS NOT 1
    AND (CASE WHEN json_valid(t.payload_json) THEN json_type(t.payload_json, '$.settingsThread') END) IS NOT 'object'
    AND t.thread_id NOT GLOB ${`${CAMERA_THREAD_PREFIX}*`}
    AND t.thread_id NOT GLOB ${`${STUDIO_THREAD_PREFIX}*`}`;
