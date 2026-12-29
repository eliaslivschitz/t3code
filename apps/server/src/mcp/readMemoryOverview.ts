import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ExternalMcpConnection } from "./ExternalMcpClient.ts";

const workspace = Schema.Struct({ peer_count: Schema.Number, session_count: Schema.Number });
const sessions = Schema.Struct({ sessions: Schema.Array(Schema.Struct({ id: Schema.String })) });
const messages = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      content: Schema.String,
      peer_id: Schema.String,
      created_at: Schema.String,
    }),
  ),
});
const memories = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      title: Schema.NullOr(Schema.String),
      body: Schema.NullOr(Schema.String),
      kind: Schema.String,
      occurred_at: Schema.NullOr(Schema.String),
      total: Schema.Number,
    }),
  ),
});

const decodeJsonUnknown = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export const readMemoryOverview = Effect.fn("MemorySettings.readOverview")(function* (
  service: "honcho" | "lobu",
  connection: ExternalMcpConnection,
) {
  const invalid = () =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "The memory service could not provide its overview.",
    });
  const read = Effect.fn("MemorySettings.read")(function* (
    name: string,
    args: Record<string, unknown>,
  ) {
    const result = yield* connection.callTool(name, args);
    if (result.isError) return yield* invalid();
    if (result.structuredContent !== undefined) return result.structuredContent;
    const block = result.content[0];
    if (!block || typeof block !== "object" || !("text" in block) || typeof block.text !== "string")
      return yield* invalid();
    const raw = block.text;
    return yield* decodeJsonUnknown(raw).pipe(Effect.mapError(invalid));
  });
  const result = yield* Effect.gen(function* () {
    if (service === "lobu") {
      const response = yield* read("query_sql", {
        title: "Recent workspace memories",
        sql: `SELECT left(title, 160) AS title, left(payload_text, 220) AS body, semantic_type AS kind,
          occurred_at, count(*) over () AS total FROM events
          WHERE semantic_type IN ('note','decision','observation','fact','preference')
          ORDER BY occurred_at DESC NULLS LAST, id DESC LIMIT 5`,
      });
      const { rows } = yield* Schema.decodeUnknownEffect(memories)(response);
      return {
        total: rows[0]?.total ?? 0,
        peers: null,
        recent: rows.map((row) => ({
          title: row.title || row.body || row.kind,
          detail: row.kind,
          date: row.occurred_at,
        })),
      };
    }
    const summary = yield* Schema.decodeUnknownEffect(workspace)(
      yield* read("inspect_workspace", {}),
    );
    const list = yield* Schema.decodeUnknownEffect(sessions)(
      yield* read("list_sessions", { size: 1, reverse: true }),
    );
    const latest = list.sessions[0];
    const recent = latest
      ? (yield* Schema.decodeUnknownEffect(messages)(
          yield* read("get_session_messages", {
            session_id: latest.id,
            size: 5,
            reverse: true,
          }),
        )).messages.map((message) => ({
          title: message.content.slice(0, 220),
          detail: message.peer_id.slice(0, 100),
          date: message.created_at,
        }))
      : [];
    return { total: summary.session_count, peers: summary.peer_count, recent };
  }).pipe(Effect.mapError((error) => (error._tag === "SchemaError" ? invalid() : error)));
  return result;
});
