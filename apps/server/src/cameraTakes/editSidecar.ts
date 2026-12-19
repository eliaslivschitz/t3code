const EDIT_STATUSES = [
  "queued",
  "transcribing",
  "transcribed",
  "rendering",
  "ready",
  "failed",
] as const;

type EditSidecarStatus = (typeof EDIT_STATUSES)[number];

export interface EditSidecar {
  readonly version: 1;
  readonly takeId: string;
  readonly status: EditSidecarStatus;
  readonly hook: string | null;
  readonly caption: string | null;
  readonly outputPath: string | null;
  readonly error: string | null;
}

const STATUSES = new Set<string>(EDIT_STATUSES);

/** The watcher writes this beside the uploaded mp4. Unknown fields are ignored. */
export function parseEditSidecar(text: string): EditSidecar | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1 || typeof row.takeId !== "string") return null;
  if (typeof row.status !== "string" || !STATUSES.has(row.status)) return null;
  return {
    version: 1,
    takeId: row.takeId,
    status: row.status as EditSidecarStatus,
    hook: typeof row.hook === "string" ? row.hook : null,
    caption: typeof row.caption === "string" ? row.caption : null,
    outputPath: typeof row.outputPath === "string" ? row.outputPath : null,
    error: typeof row.error === "string" ? row.error : null,
  };
}

function portablePath(value: string): string {
  const parts: Array<string> = [];
  for (const part of value.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/").toLowerCase();
}

/** True when candidate is a file under root, including across Windows slash styles. */
export function isInsideDirectory(root: string, candidate: string): boolean {
  const base = portablePath(root);
  const file = portablePath(candidate);
  return file.startsWith(`${base}/`);
}

/** A download name with no folders, always an mp4. */
export function editedDownloadName(fileName: string): string {
  const base = fileName.split(/[\\/]/u).at(-1) ?? "take.mp4";
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/gu, "_").replace(/^\.+/u, "");
  if (!cleaned) return "take.mp4";
  return cleaned.toLowerCase().endsWith(".mp4") ? cleaned : `${cleaned}.mp4`;
}
