// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- the edit note sits beside the uploaded mp4, outside the server database.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export interface EditSidecar {
  readonly version: 1;
  readonly takeId: string;
  readonly status: "queued" | "transcribing" | "rendering" | "ready" | "failed";
  readonly hook: string | null;
  readonly caption: string | null;
  readonly outputPath: string | null;
  readonly error: string | null;
  readonly updatedAt: number;
  readonly attempt: number;
}

export interface JournalTake {
  readonly takeId: string;
  readonly path: string;
  readonly fileName: string;
  readonly capturedAt: number;
  readonly sizeBytes: number;
  readonly durationMs: number;
}

const STATUSES = new Set<EditSidecar["status"]>([
  "queued",
  "transcribing",
  "rendering",
  "ready",
  "failed",
]);

function sidecarPath(videoPath: string): string {
  return `${videoPath}.t3edit.json`;
}

export function captionedPath(videoPath: string): string {
  const directory = NodePath.dirname(videoPath);
  const stem = NodePath.basename(videoPath, NodePath.extname(videoPath)) || "take";
  return NodePath.join(directory, `${stem}.captioned.mp4`);
}

export function parseJournalTake(line: string): JournalTake | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.takeId !== "string" || typeof row.path !== "string") return null;
  if (!row.path.toLowerCase().endsWith(".mp4")) return null;
  const capture =
    row.capture && typeof row.capture === "object" ? (row.capture as Record<string, unknown>) : {};
  return {
    takeId: row.takeId,
    path: row.path,
    fileName: typeof row.fileName === "string" ? row.fileName : NodePath.basename(row.path),
    capturedAt: typeof row.capturedAt === "number" ? row.capturedAt : Date.now(),
    sizeBytes: typeof row.sizeBytes === "number" ? row.sizeBytes : 0,
    durationMs: typeof capture.durationMs === "number" ? capture.durationMs : 0,
  };
}

export async function readSidecar(videoPath: string): Promise<EditSidecar | null> {
  try {
    return parseSidecar(await NodeFSP.readFile(sidecarPath(videoPath), "utf8"));
  } catch {
    return null;
  }
}

function parseSidecar(text: string): EditSidecar | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1 || typeof row.takeId !== "string") return null;
  if (typeof row.status !== "string" || !STATUSES.has(row.status as EditSidecar["status"])) {
    return null;
  }
  return {
    version: 1,
    takeId: row.takeId,
    status: row.status as EditSidecar["status"],
    hook: typeof row.hook === "string" ? row.hook : null,
    caption: typeof row.caption === "string" ? row.caption : null,
    outputPath: typeof row.outputPath === "string" ? row.outputPath : null,
    error: typeof row.error === "string" ? row.error : null,
    updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
    attempt: typeof row.attempt === "number" ? row.attempt : 0,
  };
}

export async function writeSidecar(videoPath: string, body: EditSidecar): Promise<void> {
  const file = sidecarPath(videoPath);
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(body)}\n`);
  await NodeFSP.rename(tmp, file);
}
