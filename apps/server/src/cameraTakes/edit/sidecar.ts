// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- the edit note sits beside the uploaded mp4, outside the server database.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

import {
  CameraTakeRun,
  CameraTakesSettings,
  DEFAULT_CAMERA_TAKES_SETTINGS,
  type CameraTakeStepRun,
} from "@t3tools/contracts/cameraTakes";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeSteps = Schema.decodeUnknownOption(CameraTakesSettings);
const decodeTimeline = Schema.decodeUnknownOption(CameraTakeRun.fields.timeline);

export interface EditSidecar {
  readonly version: 1;
  readonly takeId: string;
  readonly status: "queued" | "transcribing" | "transcribed" | "rendering" | "ready" | "failed";
  readonly hook: string | null;
  readonly caption: string | null;
  readonly outputPath: string | null;
  readonly error: string | null;
  readonly updatedAt: number;
  readonly attempt: number;
  /** Set on every clip of a joined group; each clip's note shows the group's one edit. */
  readonly groupId?: string;
  /** `clipIndex`es that had not arrived when the group was joined without them. */
  readonly missingClips?: ReadonlyArray<number>;
  /** A caption preset id from `textStyle.ts`; absent means classic. */
  readonly captionStyle?: string;
  /** Vertical center of the captions, 0 (top) to 1 (bottom), over the preset's own. */
  readonly captionPosY?: number;
  /** The last run of every step, in the order they began. */
  readonly timeline?: ReadonlyArray<CameraTakeStepRun>;
  /** The worker that wrote this. A note left by an earlier worker belongs to nobody anymore. */
  readonly worker?: string | undefined;
  /** How often a worker died on this take. That is not a failed attempt. */
  readonly restarts?: number;
}

export interface JournalTakeGroup {
  readonly id: string;
  readonly index: number;
  readonly count: number;
}

export interface JournalTake {
  readonly takeId: string;
  readonly path: string;
  readonly fileName: string;
  readonly capturedAt: number;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly receivedAt: number;
  readonly group: JournalTakeGroup | null;
  readonly steps: CameraTakesSettings;
}

const STATUSES = new Set<EditSidecar["status"]>([
  "queued",
  "transcribing",
  "transcribed",
  "rendering",
  "ready",
  "failed",
]);

function sidecarPath(videoPath: string): string {
  return `${videoPath}.t3edit.json`;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/** A clip without a usable place in its group is edited on its own, so its video is never lost. */
function parseGroup(row: Record<string, unknown>): JournalTakeGroup | null {
  const { groupId, clipIndex, clipCount } = row;
  if (typeof groupId !== "string" || !isCount(clipIndex) || !isCount(clipCount)) return null;
  if (clipIndex >= clipCount) return null;
  return { id: groupId, index: clipIndex, count: clipCount };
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
  // Private archives share the journal, and nothing may transcribe or edit them.
  if (row.mode === "vault") return null;
  if (!row.path.toLowerCase().endsWith(".mp4")) return null;
  const capture =
    row.capture && typeof row.capture === "object" ? (row.capture as Record<string, unknown>) : {};
  const capturedAt = typeof row.capturedAt === "number" ? row.capturedAt : Date.now();
  return {
    takeId: row.takeId,
    path: row.path,
    fileName: typeof row.fileName === "string" ? row.fileName : NodePath.basename(row.path),
    capturedAt,
    sizeBytes: typeof row.sizeBytes === "number" ? row.sizeBytes : 0,
    durationMs: typeof capture.durationMs === "number" ? capture.durationMs : 0,
    receivedAt: typeof row.receivedAt === "number" ? row.receivedAt : capturedAt,
    group: parseGroup(row),
    steps: Option.getOrElse(decodeSteps(row.steps), () => DEFAULT_CAMERA_TAKES_SETTINGS),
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
  const missingClips = Array.isArray(row.missingClips) ? row.missingClips.filter(isCount) : [];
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
    ...(typeof row.groupId === "string" ? { groupId: row.groupId } : {}),
    ...(missingClips.length > 0 ? { missingClips } : {}),
    ...(typeof row.captionStyle === "string" ? { captionStyle: row.captionStyle } : {}),
    ...(typeof row.captionPosY === "number" && Number.isFinite(row.captionPosY)
      ? { captionPosY: row.captionPosY }
      : {}),
    timeline: Option.getOrElse(decodeTimeline(row.timeline), () => []),
    ...(typeof row.worker === "string" ? { worker: row.worker } : {}),
    ...(typeof row.restarts === "number" ? { restarts: row.restarts } : {}),
  };
}

/** Windows refuses a rename while another program looks at the file, which lasts a moment. */
export async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let left = 10; ; left--) {
    try {
      return await NodeFSP.rename(from, to);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (left === 0 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
      await NodeTimersPromises.setTimeout(200);
    }
  }
}

export async function writeSidecar(
  videoPath: string,
  body: EditSidecar,
  exported = false,
): Promise<void> {
  const file = exported ? `${videoPath}.t3export.json` : sidecarPath(videoPath);
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  const tmp = `${file}.${NodeCrypto.randomBytes(16).toString("hex")}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(body)}\n`);
  await renameWhenFree(tmp, file);
}
