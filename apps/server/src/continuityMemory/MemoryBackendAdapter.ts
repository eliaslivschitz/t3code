import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ExternalMcpConnection } from "../mcp/ExternalMcpClient.ts";
import * as OnDemandMcpServers from "../mcp/OnDemandMcpServers.ts";
import type { LocalMemoryItem, MemoryBackendId, MemoryKind, RecallCandidate } from "./fusion.ts";

export class MemoryBackendError extends Schema.TaggedError<MemoryBackendError>()(
  "MemoryBackendError",
  {
    backend: Schema.Literals(["honcho", "lobu"]),
    operation: Schema.Literals(["recall", "upsert", "forget"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isMemoryBackendError = Schema.is(MemoryBackendError);

export interface MemoryBackendAdapter {
  readonly backend: MemoryBackendId;
  readonly recall: (
    query: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<RecallCandidate>, MemoryBackendError>;
  readonly upsert: (
    item: LocalMemoryItem,
    supersedesRemoteId: string | null,
  ) => Effect.Effect<{ readonly remoteId: string }, MemoryBackendError>;
  readonly forget: (
    item: LocalMemoryItem,
    remoteId: string | null,
  ) => Effect.Effect<void, MemoryBackendError>;
}

export interface MemoryBackendAdaptersShape {
  readonly all: ReadonlyArray<MemoryBackendAdapter>;
  readonly byId: (backend: MemoryBackendId) => MemoryBackendAdapter;
}

export class MemoryBackendAdapters extends Context.Service<
  MemoryBackendAdapters,
  MemoryBackendAdaptersShape
>()("t3/continuityMemory/MemoryBackendAdapter/MemoryBackendAdapters") {}

const HONCHO_CONTINUITY_SESSION_ID = "t3-continuity";
const MAX_HONCHO_QUERY_WORDS = 16;
const MAX_HONCHO_QUERY_CHARS = 180;

// Honcho falls back from indexed FTS to unindexed `content ILIKE '%query%'` when a query has
// punctuation, so strip punctuation and cap keywords to stay on the indexed FTS path.
const normalizeHonchoSearchQuery = (raw: string): string => {
  const seen = new Set<string>();
  const words: string[] = [];
  let length = 0;
  for (const token of raw
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)) {
    if (token.length === 0) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    const nextLength = length === 0 ? token.length : length + 1 + token.length;
    if (nextLength > MAX_HONCHO_QUERY_CHARS) {
      if (words.length === 0) words.push(token.slice(0, MAX_HONCHO_QUERY_CHARS));
      break;
    }
    seen.add(key);
    words.push(token);
    length = nextLength;
    if (words.length >= MAX_HONCHO_QUERY_WORDS) break;
  }
  return words.join(" ");
};

const resolveHonchoOwnerPeerId = (): string => {
  const configured =
    process.env.HONCHO_OWNER_PEER_ID?.trim() ||
    process.env.USER?.trim() ||
    process.env.USERNAME?.trim() ||
    "";
  const normalized = configured.replace(/[^a-zA-Z0-9._-]/g, "").toLowerCase();
  return normalized.length > 0 ? normalized : "owner";
};

const parseToolJson = (result: {
  readonly isError: boolean;
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
}): unknown => {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const first = result.content[0];
  if (
    typeof first === "object" &&
    first !== null &&
    "text" in first &&
    typeof (first as { readonly text?: unknown }).text === "string"
  ) {
    const raw = (first as { readonly text: string }).text.trim();
    if (raw.length === 0) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return null;
};

const parseSourceUrl = (
  sourceUrl: string | null | undefined,
): { readonly sourceRef: string | null; readonly version: number | null } => {
  if (!sourceUrl || !sourceUrl.startsWith("t3://memory/")) {
    return { sourceRef: null, version: null };
  }
  try {
    const u = new URL(sourceUrl);
    const rawId = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
    const versionParam = u.searchParams.get("v");
    const parsedVersion = versionParam !== null ? Number.parseInt(versionParam, 10) : Number.NaN;
    return {
      sourceRef: rawId.length > 0 ? rawId : null,
      version: Number.isFinite(parsedVersion) && parsedVersion >= 1 ? parsedVersion : null,
    };
  } catch {
    return { sourceRef: null, version: null };
  }
};

const toKind = (raw: unknown): MemoryKind | undefined => {
  if (raw === "preference" || raw === "decision" || raw === "note") return raw;
  return undefined;
};

const honchoMessageRows = (payload: unknown): ReadonlyArray<unknown> =>
  Array.isArray(payload)
    ? payload
    : typeof payload === "object" &&
        payload !== null &&
        "messages" in payload &&
        Array.isArray(payload.messages)
      ? payload.messages
      : [];

const makeHonchoAdapter = (
  withConnection: OnDemandMcpServers.OnDemandMcpServersShape["withMemoryConnection"],
): MemoryBackendAdapter => {
  let sessionEnsured = false;

  const call = (
    conn: ExternalMcpConnection,
    operation: "recall" | "upsert" | "forget",
    tool: string,
    args: Record<string, unknown>,
  ) =>
    conn.callTool(tool, args).pipe(
      Effect.mapError(
        (cause) =>
          new MemoryBackendError({
            backend: "honcho",
            operation,
            message: cause.message,
            cause,
          }),
      ),
      Effect.flatMap((res) => {
        if (res.isError) {
          const detail = parseToolJson(res);
          return Effect.fail(
            new MemoryBackendError({
              backend: "honcho",
              operation,
              message:
                typeof detail === "string"
                  ? detail.slice(0, 300)
                  : `Honcho tool "${tool}" returned an error.`,
            }),
          );
        }
        return Effect.succeed(parseToolJson(res));
      }),
    );

  return {
    backend: "honcho",
    recall: Effect.fn("HonchoMemoryAdapter.recall")(function* (query, limit) {
      const boundedQuery = normalizeHonchoSearchQuery(query);
      if (boundedQuery.length === 0) return [];
      const payload = yield* withConnection("honcho", (conn) =>
        call(conn, "recall", "search", {
          query: boundedQuery,
          message_limit: Math.max(1, Math.min(limit, 12)),
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMemoryBackendError(error)
            ? error
            : new MemoryBackendError({
                backend: "honcho",
                operation: "recall",
                message: error.message,
                cause: error,
              }),
        ),
      );

      const rows = honchoMessageRows(payload);

      const candidates: RecallCandidate[] = [];
      let rank = 1;
      for (const row of rows) {
        if (typeof row !== "object" || row === null) continue;
        const rec = row as Record<string, unknown>;
        const content = typeof rec.content === "string" ? rec.content.trim() : "";
        if (content.length === 0) continue;
        const meta =
          typeof rec.metadata === "object" && rec.metadata !== null
            ? (rec.metadata as Record<string, unknown>)
            : null;
        const sourceRef = typeof meta?.t3_source_ref === "string" ? meta.t3_source_ref : null;
        const rawVersion = meta?.t3_version;
        const version =
          typeof rawVersion === "number" && Number.isInteger(rawVersion) && rawVersion >= 1
            ? rawVersion
            : null;
        candidates.push({
          backend: "honcho",
          sourceRef,
          version,
          kind: toKind(meta?.t3_kind),
          text: content,
          rank,
        });
        rank += 1;
      }
      return candidates;
    }),

    upsert: Effect.fn("HonchoMemoryAdapter.upsert")(function* (item) {
      const t3Key = `${item.sourceRef}@${item.version}`;
      const ownerPeerId = resolveHonchoOwnerPeerId();
      const remoteId = yield* withConnection("honcho", (conn) =>
        Effect.gen(function* () {
          if (!sessionEnsured) {
            const ensureOutcome = yield* call(conn, "upsert", "create_session", {
              session_id: HONCHO_CONTINUITY_SESSION_ID,
              peers: [ownerPeerId],
            }).pipe(Effect.result);
            if (
              ensureOutcome._tag === "Success" ||
              /already exists|duplicate|409|conflict/i.test(ensureOutcome.failure.message)
            ) {
              sessionEnsured = true;
            } else {
              yield* Effect.logWarning("Honcho create_session failed; will retry on next sync", {
                sessionId: HONCHO_CONTINUITY_SESSION_ID,
                message: ensureOutcome.failure.message,
              });
            }
          }
          yield* call(conn, "upsert", "add_messages_to_session", {
            session_id: HONCHO_CONTINUITY_SESSION_ID,
            messages: [
              {
                peer_id: ownerPeerId,
                content: `[${item.kind}] ${item.text}`,
                metadata: {
                  t3_key: t3Key,
                  t3_source_ref: item.sourceRef,
                  t3_version: item.version,
                  t3_kind: item.kind,
                  ...(item.projectId !== null ? { t3_project_id: item.projectId } : {}),
                },
              },
            ],
          }).pipe(
            // Honcho reports a t3_key uniqueness conflict as a generic 500, so ask whether it is stored.
            Effect.catch((error) =>
              call(conn, "upsert", "get_session_messages", {
                session_id: HONCHO_CONTINUITY_SESSION_ID,
                filters: { metadata: { t3_key: t3Key } },
                size: 1,
              }).pipe(
                Effect.orElseSucceed(() => null),
                Effect.flatMap((page) =>
                  honchoMessageRows(page).length > 0 ? Effect.succeed(null) : Effect.fail(error),
                ),
              ),
            ),
          );
          return t3Key;
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMemoryBackendError(error)
            ? error
            : new MemoryBackendError({
                backend: "honcho",
                operation: "upsert",
                message: error.message,
                cause: error,
              }),
        ),
      );
      return { remoteId };
    }),

    forget: Effect.fn("HonchoMemoryAdapter.forget")(function* () {
      // Honcho messages are append-only; local tombstone filters recalled hits authoritatively.
      yield* Effect.void;
    }),
  };
};

const makeLobuAdapter = (
  withConnection: OnDemandMcpServers.OnDemandMcpServersShape["withMemoryConnection"],
): MemoryBackendAdapter => {
  const call = (
    conn: ExternalMcpConnection,
    operation: "recall" | "upsert" | "forget",
    tool: string,
    args: Record<string, unknown>,
  ) =>
    conn.callTool(tool, args).pipe(
      Effect.mapError(
        (cause) =>
          new MemoryBackendError({
            backend: "lobu",
            operation,
            message: cause.message,
            cause,
          }),
      ),
      Effect.flatMap((res) => {
        if (res.isError) {
          const detail = parseToolJson(res);
          return Effect.fail(
            new MemoryBackendError({
              backend: "lobu",
              operation,
              message:
                typeof detail === "string"
                  ? detail.slice(0, 300)
                  : `Lobu tool "${tool}" returned an error.`,
            }),
          );
        }
        return Effect.succeed(parseToolJson(res));
      }),
    );

  return {
    backend: "lobu",
    recall: Effect.fn("LobuMemoryAdapter.recall")(function* (query, limit) {
      const boundedQuery = query.trim().slice(0, 200);
      if (boundedQuery.length === 0) return [];
      const payload = yield* withConnection("lobu", (conn) =>
        call(conn, "recall", "search_memory", {
          query: boundedQuery,
          include_content: true,
          include_connections: false,
          include_public_catalogs: false,
          content_limit: Math.max(1, Math.min(limit, 12)),
          min_similarity: 0.2,
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMemoryBackendError(error)
            ? error
            : new MemoryBackendError({
                backend: "lobu",
                operation: "recall",
                message: error.message,
                cause: error,
              }),
        ),
      );

      const contentRows =
        typeof payload === "object" &&
        payload !== null &&
        "content" in payload &&
        Array.isArray((payload as { readonly content?: unknown }).content)
          ? (payload as { readonly content: ReadonlyArray<unknown> }).content
          : [];

      const candidates: RecallCandidate[] = [];
      let rank = 1;
      for (const row of contentRows) {
        if (typeof row !== "object" || row === null) continue;
        const rec = row as Record<string, unknown>;
        const text =
          typeof rec.text_content === "string"
            ? rec.text_content.trim()
            : typeof rec.snippet === "string"
              ? rec.snippet.trim()
              : typeof rec.content === "string"
                ? rec.content.trim()
                : typeof rec.body === "string"
                  ? rec.body.trim()
                  : "";
        if (text.length === 0) continue;
        const sourceUrl = typeof rec.source_url === "string" ? rec.source_url : undefined;
        const parsed = parseSourceUrl(sourceUrl);
        candidates.push({
          backend: "lobu",
          sourceRef: parsed.sourceRef,
          version: parsed.version,
          kind: toKind(rec.semantic_type),
          text,
          rank,
        });
        rank += 1;
      }
      return candidates;
    }),

    upsert: Effect.fn("LobuMemoryAdapter.upsert")(function* (item, supersedesRemoteId) {
      const idempotencyKey = `${item.sourceRef}@${item.version}`.slice(0, 300);
      const sourceUrl = `t3://memory/${encodeURIComponent(item.sourceRef)}?v=${item.version}`;
      const supersedesEventId =
        supersedesRemoteId !== null ? Number.parseInt(supersedesRemoteId, 10) : Number.NaN;
      const payload = yield* withConnection("lobu", (conn) =>
        call(conn, "upsert", "save_memory", {
          semantic_type: item.kind,
          title: `${item.kind}: ${item.text.slice(0, 60)}`,
          content: item.text,
          idempotency_key: idempotencyKey,
          source_url: sourceUrl,
          ...(Number.isFinite(supersedesEventId) && supersedesEventId > 0
            ? { supersedes_event_id: supersedesEventId }
            : {}),
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMemoryBackendError(error)
            ? error
            : new MemoryBackendError({
                backend: "lobu",
                operation: "upsert",
                message: error.message,
                cause: error,
              }),
        ),
      );

      const rec =
        typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
      const id = rec.id ?? rec.event_id;
      const remoteId =
        typeof id === "number" || typeof id === "string" ? String(id) : idempotencyKey;
      return { remoteId };
    }),

    forget: Effect.fn("LobuMemoryAdapter.forget")(function* (item, remoteId) {
      const supersedesEventId = remoteId !== null ? Number.parseInt(remoteId, 10) : Number.NaN;
      if (!Number.isFinite(supersedesEventId) || supersedesEventId <= 0) return;
      const idempotencyKey = `${item.sourceRef}@forget:${item.version}`.slice(0, 300);
      const sourceUrl = `t3://memory/${encodeURIComponent(item.sourceRef)}?v=${item.version}&forgotten=1`;
      yield* withConnection("lobu", (conn) =>
        call(conn, "forget", "save_memory", {
          semantic_type: item.kind,
          title: "forgotten",
          payload_type: "empty",
          idempotency_key: idempotencyKey,
          source_url: sourceUrl,
          supersedes_event_id: supersedesEventId,
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMemoryBackendError(error)
            ? error
            : new MemoryBackendError({
                backend: "lobu",
                operation: "forget",
                message: error.message,
                cause: error,
              }),
        ),
        Effect.asVoid,
      );
    }),
  };
};

export const makeAdaptersFromList = (
  adapters: ReadonlyArray<MemoryBackendAdapter>,
): MemoryBackendAdaptersShape => {
  const map = new Map<MemoryBackendId, MemoryBackendAdapter>(adapters.map((a) => [a.backend, a]));
  return {
    all: adapters,
    byId: (backend) => {
      const found = map.get(backend);
      if (found === undefined) {
        throw new Error(`Missing MemoryBackendAdapter for "${backend}"`);
      }
      return found;
    },
  };
};

export const layer: Layer.Layer<MemoryBackendAdapters> = Layer.effect(
  MemoryBackendAdapters,
  Effect.gen(function* () {
    const onDemand = yield* Effect.serviceOption(OnDemandMcpServers.OnDemandMcpServers);
    if (Option.isNone(onDemand)) {
      return makeAdaptersFromList([]);
    }
    const withConnection = onDemand.value.withMemoryConnection;
    return makeAdaptersFromList([
      makeHonchoAdapter(withConnection),
      makeLobuAdapter(withConnection),
    ]);
  }),
);
