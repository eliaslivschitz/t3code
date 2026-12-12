// oxlint-disable effecttsgo/global-console, effecttsgo/global-date -- the edit log and the retry clock sit outside an Effect service.
import { burnCaptioned } from "./burn.ts";
import { draftIdeas } from "./ideas.ts";
import {
  captionedPath,
  readSidecar,
  writeSidecar,
  type EditSidecar,
  type JournalTake,
} from "./sidecar.ts";
import { transcribeVideo } from "./transcribe.ts";

const MAX_ATTEMPTS = 2;
const STALE_MS = 30 * 60_000;

interface EditDeps {
  readonly transcribe: (videoPath: string) => Promise<string>;
  readonly ideas: (srt: string) => Promise<{ hooks: Array<string>; caption: string }>;
  readonly burn: (
    input: string,
    output: string,
    captionsSrt: string,
    hookText: string | null,
  ) => Promise<void>;
  readonly now: () => number;
  readonly log: (line: string) => void;
}

const defaultDeps = (): EditDeps => ({
  transcribe: transcribeVideo,
  ideas: draftIdeas,
  burn: burnCaptioned,
  now: Date.now,
  log: (line) => console.log(`[camera-edit] ${line}`),
});

export async function processTake(
  take: JournalTake,
  deps: EditDeps = defaultDeps(),
): Promise<EditSidecar> {
  let current = await readSidecar(take.path);
  const attempt = (current?.attempt ?? 0) + 1;
  const save = async (
    patch: Partial<EditSidecar> & Pick<EditSidecar, "status">,
  ): Promise<EditSidecar> => {
    const body: EditSidecar = {
      version: 1,
      takeId: take.takeId,
      status: patch.status,
      hook: patch.hook ?? current?.hook ?? null,
      caption: patch.caption ?? current?.caption ?? null,
      outputPath: patch.outputPath ?? current?.outputPath ?? null,
      error: patch.error ?? null,
      updatedAt: deps.now(),
      attempt,
    };
    current = body;
    await writeSidecar(take.path, body);
    return body;
  };

  try {
    await save({ status: "queued" });
    await save({ status: "transcribing" });
    const srt = await deps.transcribe(take.path);
    const drafted = await deps.ideas(srt);
    const hook = drafted.hooks.join("\n");
    await save({ status: "rendering", hook, caption: drafted.caption });
    const outputPath = captionedPath(take.path);
    await deps.burn(take.path, outputPath, srt, drafted.hooks[0] ?? null);
    deps.log(`${take.takeId} ready`);
    return await save({
      status: "ready",
      hook,
      caption: drafted.caption,
      outputPath,
      error: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The edit failed.";
    deps.log(`${take.takeId} failed: ${message}`);
    return await save({ status: "failed", error: message.slice(0, 200) });
  }
}

/** A finished take, or one that already used its retries, leaves the queue. */
export function isSettled(existing: EditSidecar | null): boolean {
  if (!existing) return false;
  if (existing.status === "ready" && existing.outputPath) return true;
  return existing.status === "failed" && existing.attempt >= MAX_ATTEMPTS;
}

/** True when this take should be transcribed or burned now. */
export function shouldProcess(existing: EditSidecar | null, now = Date.now()): boolean {
  if (!existing) return true;
  if (isSettled(existing)) return false;
  if (
    existing.status === "queued" ||
    existing.status === "transcribing" ||
    existing.status === "rendering"
  ) {
    return now - existing.updatedAt > STALE_MS;
  }
  return true;
}
