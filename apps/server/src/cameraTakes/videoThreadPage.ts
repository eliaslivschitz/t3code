// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg extracts compact poster frames for the video thread page.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CameraTakeEdit, CameraTakeRecord } from "@t3tools/contracts/cameraTakes";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { threadPageAttachmentId } from "@t3tools/shared/threadPage";

import { styleThreadPage, threadPageV2Marker } from "../htmlRender/threadPageAuthoring.ts";
import { parseSrt, srtTimeToSeconds } from "./edit/srt.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

const VIDEO_THREAD_PAGE_MARKER = "<!--t3-video-page:v1-->";
const SIG_PREFIX = "<!--t3-video-sig:";
const FRAME_COUNT = 4;
const FRAME_WIDTH = 320;
const MAX_OUTPUTS = 24;

export interface VideoPageOutput {
  readonly fileName: string;
  readonly path: string;
  readonly sizeBytes: number;
}

export interface VideoThreadPageInput {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly take: CameraTakeRecord;
  readonly edit: CameraTakeEdit;
  readonly srtText?: string | undefined;
  readonly outputs?: readonly VideoPageOutput[] | undefined;
  readonly frameDataUris?: readonly string[] | undefined;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDuration(msOrSec: number, isMs: boolean): string {
  const totalSec = Math.max(0, Math.round(isMs ? msOrSec / 1000 : msOrSec));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusMeta({ status, transcript }: CameraTakeEdit): { label: string; tone: string } {
  switch (status) {
    case "ready":
      return { label: "מוכן / Ready", tone: "success" };
    case "transcribed":
      return {
        label: transcript ? "מתומלל, מוכן לעריכה" : "מוכן לעריכה, בלי תמלול",
        tone: "success",
      };
    case "transcribing":
      return { label: "בתמלול...", tone: "warning" };
    case "rendering":
      return { label: "ברינדור...", tone: "warning" };
    case "queued":
      return { label: "בתור", tone: "warning" };
    case "failed":
      return { label: "נכשל", tone: "destructive" };
    default:
      return { label: "ממתין", tone: "neutral" };
  }
}

export function videoPageSignature(input: {
  readonly title: string;
  readonly edit: CameraTakeEdit;
  readonly srtText?: string | undefined;
  readonly outputs?: readonly VideoPageOutput[] | undefined;
}): string {
  const hash = NodeCrypto.createHash("sha256");
  hash.update(input.title);
  hash.update("\0");
  hash.update(JSON.stringify(input.edit));
  hash.update("\0");
  hash.update(input.srtText ?? "");
  hash.update("\0");
  hash.update(JSON.stringify((input.outputs ?? []).map((o) => [o.fileName, o.sizeBytes])));
  return hash.digest("hex").slice(0, 16);
}

export function shouldRefreshVideoPage(
  existingSource: string | undefined,
  nextSignature: string,
): boolean {
  if (existingSource === undefined) return true;
  if (!existingSource.includes(VIDEO_THREAD_PAGE_MARKER)) return false;
  return !existingSource.includes(`${SIG_PREFIX}${nextSignature}-->`);
}

export function renderVideoThreadPageSource(input: VideoThreadPageInput): string {
  const { take, edit } = input;
  const sig = videoPageSignature(input);
  const badge = statusMeta(edit);
  const duration = formatDuration(take.capture.durationMs, true);
  const cues = input.srtText ? parseSrt(input.srtText) : [];
  const outputs = (input.outputs ?? []).slice(0, MAX_OUTPUTS);
  const frames = input.frameDataUris ?? [];

  const frameMarkup =
    frames.length > 0
      ? `<div class="t3-filmstrip">${frames
          .map((uri, index) => {
            const at =
              take.capture.durationMs > 0
                ? formatDuration(((index + 0.5) / frames.length) * take.capture.durationMs, true)
                : "";
            return `<figure><img src="${uri}" alt="פריים ${index + 1} מהסרטון${at ? ` (${at})` : ""}" loading="lazy">${at ? `<figcaption dir="ltr">${at}</figcaption>` : ""}</figure>`;
          })
          .join("")}</div>`
      : `<p class="t3-muted">תצוגת פריימים תיווצר אוטומטית כשהווידאו זמין עם ffmpeg.</p>`;

  const outputsMarkup =
    outputs.length > 0
      ? `<ul class="t3-output-list">${outputs
          .map(
            (out) =>
              `<li data-t3-item="output:${escapeHtml(out.fileName.replace(/[^A-Za-z0-9._:-]+/g, "_"))}" data-t3-label="${escapeHtml(out.fileName)}"><div><strong>${escapeHtml(out.fileName)}</strong> <small dir="ltr">${formatBytes(out.sizeBytes)}</small></div><code dir="ltr">${escapeHtml(out.path)}</code></li>`,
          )
          .join("")}</ul>`
      : `<p class="t3-muted">עדיין לא הופקו קובצי עריכה או פיצולים.</p>`;

  const cuesMarkup =
    cues.length > 0
      ? `<ol class="t3-cues">${cues
          .map((cue) => {
            const ts = formatDuration(srtTimeToSeconds(cue.startTime), false);
            return `<li data-t3-item="cue:${escapeHtml(cue.id || ts)}" data-t3-label="שורה ${ts}"><time dir="ltr">${ts}</time><span>${escapeHtml(cue.text)}</span></li>`;
          })
          .join("")}</ol>`
      : `<p class="t3-muted">אין תמליל זמין עדיין.</p>`;

  const hookBlock = edit.hook
    ? `<article data-t3-item="hook" data-t3-label="הוק"><h3>הוק</h3><p>${escapeHtml(edit.hook)}</p></article>`
    : "";
  const captionBlock = edit.caption
    ? `<article data-t3-item="caption" data-t3-label="כיתוב"><h3>כיתוב לפוסט</h3><p>${escapeHtml(edit.caption)}</p></article>`
    : "";
  const errorBlock = edit.error
    ? `<aside class="t3-error" data-t3-item="error" data-t3-label="שגיאה"><strong>שגיאת עיבוד</strong><p dir="auto">${escapeHtml(edit.error)}</p></aside>`
    : "";

  const extraStyles = `<style>
.t3-meta{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
.t3-filmstrip{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,8rem),1fr));gap:.5rem}
.t3-filmstrip figure{margin:0;border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;background:var(--muted)}
.t3-filmstrip img{display:block;width:100%;height:auto}
.t3-filmstrip figcaption{padding:.2rem .45rem;font-size:.75rem;color:var(--muted-foreground);text-align:center}
.t3-output-list,.t3-cues{list-style:none;padding:0;margin:0;display:grid;gap:.5rem}
.t3-output-list li{padding:.65rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--muted)}
.t3-output-list code{display:block;font-size:.75rem;color:var(--muted-foreground);overflow-wrap:anywhere;margin-block-start:.25rem}
.t3-cues li{display:grid;grid-template-columns:3.25rem minmax(0,1fr);gap:.6rem;align-items:baseline;padding:.35rem .5rem;border-radius:var(--radius);background:var(--muted)}
.t3-cues time{font-family:var(--font-mono);font-size:.75rem;color:var(--muted-foreground)}
.t3-error{border-inline-start-color:var(--destructive)}
.t3-muted{color:var(--muted-foreground)}
.t3-path{font-family:var(--font-mono);font-size:.78rem;overflow-wrap:anywhere;display:block;padding:.5rem;border-radius:var(--radius);background:var(--muted)}
</style>`;

  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
${threadPageV2Marker}
${VIDEO_THREAD_PAGE_MARKER}
${SIG_PREFIX}${sig}-->
<title>${escapeHtml(input.title)}</title>
${extraStyles}
</head>
<body>
<main class="t3-page" data-mode="document" data-template="media">
  <header class="t3-summary" data-t3-section="summary" data-t3-item="summary" data-t3-label="סיכום סרטון">
    <div class="t3-meta">
      <span class="t3-tag" data-tone="${badge.tone}">${escapeHtml(badge.label)}</span>
      <small dir="ltr">${duration} · ${take.capture.width}×${take.capture.height} · ${take.capture.fps}fps · ${escapeHtml(take.capture.videoCodec)} · ${formatBytes(take.sizeBytes)}</small>
    </div>
    <h1 dir="auto">${escapeHtml(input.title)}</h1>
    <code class="t3-path" dir="ltr">${escapeHtml(take.path)}</code>
  </header>

  ${errorBlock}

  <section class="t3-section" data-t3-section="preview" data-t3-item="preview" data-t3-label="הסרטון">
    <h2>הסרטון</h2>
    ${frameMarkup}
  </section>

  ${hookBlock || captionBlock ? `<div class="t3-grid" data-t3-section="copy">${hookBlock}${captionBlock}</div>` : ""}

  <section class="t3-section" data-t3-section="edits" data-t3-item="edits" data-t3-label="עריכות, פיצולים ותוצרים">
    <h2>עריכות, פיצולים ותוצרים</h2>
    ${outputsMarkup}
    <p class="t3-muted">בשיחה הזו אפשר לבקש: תיקוני תמלול, חיתוך שקטים, פיצול לרילסים, הוק, צריבת כתוביות ושיפור סאונד. הסוכן יעדכן כאן את העמוד.</p>
  </section>

  <details class="t3-evidence" data-t3-section="transcript"${cues.length > 0 && cues.length <= 45 ? " open" : ""}>
    <summary>תמליל עם חותמות זמן (${cues.length})</summary>
    <div class="t3-evidence-body">${cuesMarkup}</div>
  </details>
</main>
</body>
</html>`;
}

const TAKE_NOTE = ".t3take.json";
const withoutExtension = (name: string) => NodePath.basename(name, NodePath.extname(name));

async function namesIn(folder: string): Promise<Array<string>> {
  try {
    return await NodeFSP.readdir(folder);
  } catch (cause) {
    // No folder means no files. Any other failure is not an answer.
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
}

export async function listTakeOutputs(
  videoPath: string,
  limit = MAX_OUTPUTS,
): Promise<Array<VideoPageOutput>> {
  const dir = NodePath.dirname(videoPath);
  const stem = withoutExtension(videoPath).toLowerCase();
  const editsDir = NodePath.join(dir, "edits");
  const candidates: Array<VideoPageOutput & { readonly modifiedAt: number }> = [];
  const beside = await namesIn(dir);
  const takes = beside
    .filter((name) => name.endsWith(TAKE_NOTE))
    .map((name) => name.slice(0, -TAKE_NOTE.length));
  // "clip (2)" begins with "clip" too, and its files are not those of "clip".
  const longer = takes
    .map((name) => withoutExtension(name).toLowerCase())
    .filter((other) => other !== stem && other.startsWith(stem));
  const normalizedVideoPath = NodePath.resolve(videoPath).toLowerCase();
  for (const folder of [editsDir, dir]) {
    const entries = folder === dir ? beside : await namesIn(folder);
    // Files an agent named itself still belong to the take when it is the folder's only one.
    const isOnlyTake = folder === dir && takes.length === 1;
    for (const name of entries) {
      if (!name.toLowerCase().endsWith(".mp4") || name.startsWith("._")) continue;
      if (name.includes("_preview-")) continue;
      const fullPath = NodePath.join(folder, name);
      if (NodePath.resolve(fullPath).toLowerCase() === normalizedVideoPath) continue;
      const lowerName = name.toLowerCase();
      if (!isOnlyTake && !lowerName.startsWith(stem)) continue;
      if (longer.some((other) => lowerName.startsWith(other))) continue;
      try {
        const stat = await NodeFSP.stat(fullPath);
        if (!stat.isFile()) continue;
        candidates.push({
          fileName: name,
          path: fullPath,
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
        });
      } catch {
        continue;
      }
    }
  }
  return candidates
    .toSorted(
      (left, right) =>
        right.modifiedAt - left.modifiedAt ||
        (left.path < right.path ? -1 : Number(left.path > right.path)),
    )
    .slice(0, limit)
    .map(({ fileName, path, sizeBytes }) => ({ fileName, path, sizeBytes }));
}

export async function extractCompactFrameDataUris(
  videoPath: string,
  durationMs: number,
): Promise<Array<string>> {
  const durationSec = Math.max(0.5, durationMs / 1000);
  const uris: Array<string> = [];
  for (let i = 0; i < FRAME_COUNT; i++) {
    const at = Math.min(Math.max(0, ((i + 0.5) / FRAME_COUNT) * durationSec), durationSec - 0.05);
    try {
      const { stdout } = await exec(
        "ffmpeg",
        [
          "-nostdin",
          "-loglevel",
          "error",
          "-ss",
          at.toFixed(3),
          "-i",
          videoPath,
          "-frames:v",
          "1",
          "-vf",
          `scale=${FRAME_WIDTH}:-2`,
          "-q:v",
          "7",
          "-f",
          "image2pipe",
          "-vcodec",
          "mjpeg",
          "pipe:1",
        ],
        {
          encoding: "buffer",
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          timeout: 15_000,
          killSignal: "SIGKILL",
        },
      );
      if (stdout.byteLength > 0) {
        uris.push(`data:image/jpeg;base64,${stdout.toString("base64")}`);
      }
    } catch {
      break;
    }
  }
  return uris;
}

export async function writeVideoThreadPageFiles(input: {
  readonly attachmentsDir: string;
  readonly threadId: ThreadId;
  readonly source: string;
}): Promise<boolean> {
  const attachmentId = threadPageAttachmentId(input.threadId);
  if (attachmentId === null) return false;
  await NodeFSP.mkdir(input.attachmentsDir, { recursive: true });
  const filePath = NodePath.join(input.attachmentsDir, `${attachmentId}.html`);
  const sourcePath = `${filePath}.txt`;
  const rendered = injectHtmlRenderBootstrap(styleThreadPage(input.source));
  await NodeFSP.writeFile(sourcePath, input.source, "utf8");
  await NodeFSP.writeFile(filePath, rendered, "utf8");
  return true;
}

export async function readVideoThreadPageSource(
  attachmentsDir: string,
  threadId: ThreadId,
): Promise<string | undefined> {
  const attachmentId = threadPageAttachmentId(threadId);
  if (attachmentId === null) return undefined;
  try {
    return await NodeFSP.readFile(
      NodePath.join(attachmentsDir, `${attachmentId}.html.txt`),
      "utf8",
    );
  } catch {
    return undefined;
  }
}
