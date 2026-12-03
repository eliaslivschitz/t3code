// @effect-diagnostics nodeBuiltinImport:off -- Archive snapshots require nanosecond WAL stat times and cross-platform path canonicalization.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import type { BbHistoryStatus } from "@t3tools/contracts";
import { readBbUsageTurns } from "./bbHistoryUsage.ts";

interface BbThread {
  id: string;
  title: string;
  provider: string;
  updated: number;
  archived: number | null;
}
interface BbMessage {
  role: "user" | "assistant";
  timestampMs: number;
  threadId: string;
  nativeSessionId: string | null;
  nativeTurnId: string | null;
}
interface Archive {
  status: BbHistoryStatus;
  threads: BbThread[];
  messages: BbMessage[];
  turns: Awaited<ReturnType<typeof readBbUsageTurns>>;
}

export const emptyBbHistory = (status: BbHistoryStatus): Archive => ({
  status,
  threads: [],
  messages: [],
  turns: [],
});

function workspaceKey(directory: string) {
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(directory))
    return NodePath.win32
      .normalize(directory)
      .replace(/[\\/]$/, "")
      .toLowerCase();
  return NodePath.posix.isAbsolute(directory)
    ? NodePath.posix.normalize(directory).replace(/\/$/, "")
    : null;
}

const snapshots = new Map<
  string,
  { revision: string; expires: number; result: Promise<Archive> }
>();

async function revision(file: string) {
  try {
    const info = await NodeFSP.stat(file, { bigint: true });
    return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export async function readBbHistory(databasePath: string, workspace: string): Promise<Archive> {
  try {
    const [dbRevision, walRevision] = await Promise.all([
      revision(databasePath),
      revision(databasePath + "-wal"),
    ]);
    if (!dbRevision) return emptyBbHistory("notFound");
    const key = JSON.stringify([databasePath, workspaceKey(workspace)]);
    const snapshotRevision = dbRevision + ":" + (walRevision ?? "");
    const cached = snapshots.get(key);
    if (cached?.revision === snapshotRevision && cached.expires > performance.now())
      return cached.result;
    const result = readSnapshot(databasePath, workspace);
    snapshots.delete(key);
    if (snapshots.size >= 6) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(key, { revision: snapshotRevision, expires: performance.now() + 30_000, result });
    return result;
  } catch {
    return emptyBbHistory("unavailable");
  }
}

async function readSnapshot(databasePath: string, workspace: string): Promise<Archive> {
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
    const sources = db
      .prepare(`
      SELECT s.project_id AS id, s.path, 1 AS primarySource, 0 AS personalWorkspace FROM project_sources s JOIN projects p ON p.id=s.project_id
      WHERE s.type='local_path' AND s.path IS NOT NULL AND p.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM host_daemon_sessions h WHERE h.host_id=s.host_id AND h.host_name=? COLLATE NOCASE)
      UNION
      SELECT e.project_id, e.path, 0,
        p.kind='personal' AND e.environment_provider_plugin_id='environment-personal-workspace'
          AND e.provider_owns_path=1 FROM environments e JOIN projects p ON p.id=e.project_id
      WHERE e.path IS NOT NULL AND p.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM host_daemon_sessions h WHERE h.host_id=e.host_id AND h.host_name=? COLLATE NOCASE)
    `)
      .all(NodeOS.hostname(), NodeOS.hostname()) as {
      id: string;
      path: string;
      primarySource: number;
      personalWorkspace: number;
    }[];
    const key = workspaceKey(workspace);
    const matches = sources.filter((s) => {
      const source = workspaceKey(s.path);
      if (!key || !source) return false;
      if (source === key) return true;
      if (!s.personalWorkspace) return false;
      const parent = /^[a-z]:|^\\/i.test(source)
        ? NodePath.win32.dirname(source)
        : NodePath.posix.dirname(source);
      return parent === key;
    });
    // A personal BB thread can run inside another project's checkout. An explicit
    // project source identifies the owner before any incidental checkout match.
    const owners = matches.filter((s) => s.primarySource);
    const ids = new Set((owners.length ? owners : matches).map((s) => s.id));
    if (ids.size !== 1) return emptyBbHistory(ids.size ? "ambiguous" : "unmatched");
    const archive = emptyBbHistory("included");
    archive.threads = db
      .prepare(`
      SELECT id, coalesce(nullif(title,''),nullif(title_fallback,''),id) AS title,
        provider_id AS provider, updated_at AS updated, archived_at AS archived
      FROM threads WHERE project_id=? AND deleted_at IS NULL
    `)
      .all([...ids][0]!) as unknown as BbThread[];
    // Unary + keeps SQLite on the selective thread/type index before sorting the window.
    const messages = db.prepare(`
      SELECT threadId, 'user' AS role, timestampMs, nativeSessionId, nativeTurnId FROM (
        SELECT thread_id AS threadId, created_at AS timestampMs, type,
          CASE WHEN type='client/turn/requested' THEN json_extract(data,'$.initiator') END AS initiator,
          lead(provider_thread_id) OVER (ORDER BY +sequence) AS nativeSessionId,
          lead(turn_id) OVER (ORDER BY +sequence) AS nativeTurnId
        FROM events WHERE thread_id=? AND type IN ('client/turn/requested','turn/started')
      ) WHERE type='client/turn/requested' AND initiator='user'
      UNION ALL
      SELECT e.thread_id, 'assistant', e.created_at, e.provider_thread_id, e.turn_id
      FROM events e WHERE e.thread_id=? AND e.type='item/completed' AND e.item_kind='agentMessage'
        AND EXISTS (SELECT 1 FROM thread_search_segments s WHERE s.thread_id=e.thread_id
          AND s.source_seq=e.sequence AND s.source_kind='assistant_message')
    `);
    // Keep one read snapshot while yielding between batches to service live connections.
    for (let start = 0; start < archive.threads.length; start += 8) {
      const batch = archive.threads.slice(start, start + 8);
      for (const { id } of batch) {
        const records = messages.all(id, id) as unknown as BbMessage[];
        for (const record of records) archive.messages.push(record);
      }
      await NodeTimersPromises.setImmediate();
    }
    archive.turns = await readBbUsageTurns(
      db,
      archive.threads.map((t) => t.id),
    );
    return archive;
  } catch (error) {
    return emptyBbHistory(
      error instanceof Error && "code" in error && error.code === "ENOENT"
        ? "notFound"
        : "unavailable",
    );
  } finally {
    db?.close();
  }
}
