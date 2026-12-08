import { THREAD_TOPIC_TAG_PREFIX } from "@t3tools/contracts";
import type * as SqlClient from "effect/sql/SqlClient";

/** The raw last topic tag of the thread aliased `t`; read it with `threadTopicFromTags`. */
export const topicTagColumn = (sql: SqlClient.SqlClient) =>
  sql`(SELECT j.value FROM json_each(t.payload_json, '$.tags') j
    WHERE substr(j.value, 1, ${THREAD_TOPIC_TAG_PREFIX.length}) = ${THREAD_TOPIC_TAG_PREFIX}
    ORDER BY j.key DESC LIMIT 1)`;
