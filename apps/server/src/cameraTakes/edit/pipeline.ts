// oxlint-disable effecttsgo/global-console, effecttsgo/global-date -- the edit log and the retry clock sit outside an Effect service.
import { burnCaptioned } from "./burn.ts";
import { draftIdeas } from "./ideas.ts";
import { joinClips } from "./join.ts";
import {
  captionedPath,
  joinedPath,
  readSidecar,
  writeSidecar,
  type EditSidecar,
  type JournalTake,
} from "./sidecar.ts";
import { captionStyleFor, type TextStyle } from "./textStyle.ts";
import { transcribeVideo } from "./transcribe.ts";

const MAX_ATTEMPTS = 2;
const STALE_MS = 30 * 60_000;

interface EditDeps {
  readonly transcribe: (videoPath: string) => Promise<string>;
  readonly ideas: (srt: string) => Promise<{ hooks: Array<string>; caption: string }>;
  readonly join: (clipPaths: ReadonlyArray<string>, output: string) => Promise<void>;
  readonly burn: (
    input: string,
    output: string,
    captionsSrt: string,
    hookText: string | null,
    captionStyle: TextStyle,
  ) => Promise<void>;
  readonly now: () => number;
  readonly log: (line: string) => void;
}

const defaultDeps = (): EditDeps => ({
  transcribe: transcribeVideo,
  ideas: draftIdeas,
  join: joinClips,
  burn: burnCaptioned,
  now: Date.now,
  log: (line) => console.log(`[camera-edit] ${line}`),
});

/** What one edit covers: a single take, or a group's clips in join order. */
export interface EditUnit {
  readonly clips: ReadonlyArray<JournalTake>;
  readonly groupId: string | null;
  readonly missing: ReadonlyArray<number>;
}

export function processTake(take: JournalTake, deps?: EditDeps): Promise<EditSidecar> {
  return processEdit({ clips: [take], groupId: null, missing: [] }, deps);
}

/** Every clip gets the same note under its own take id, so the phone can follow any of them. */
export async function processEdit(
  unit: EditUnit,
  deps: EditDeps = defaultDeps(),
): Promise<EditSidecar> {
  const [first] = unit.clips;
  if (!first) throw new Error("An edit needs at least one take.");
  const label = unit.groupId ?? first.takeId;
  const existing = await Promise.all(unit.clips.map((clip) => readSidecar(clip.path)));
  let current = existing.find((sidecar) => sidecar !== null) ?? null;
  // A clip that arrived after an earlier join starts the group's retries over.
  const attempt = existing.every((sidecar) => sidecar !== null)
    ? Math.max(...existing.map((sidecar) => sidecar?.attempt ?? 0)) + 1
    : 1;
  const look = existing.find(
    (sidecar) => sidecar?.captionStyle !== undefined || sidecar?.captionPosY !== undefined,
  );
  const extras = {
    ...(unit.groupId === null ? {} : { groupId: unit.groupId }),
    ...(unit.missing.length === 0 ? {} : { missingClips: unit.missing }),
    ...(look?.captionStyle === undefined ? {} : { captionStyle: look.captionStyle }),
    ...(look?.captionPosY === undefined ? {} : { captionPosY: look.captionPosY }),
  };
  const save = async (
    patch: Partial<EditSidecar> & Pick<EditSidecar, "status">,
  ): Promise<EditSidecar> => {
    const body: EditSidecar = {
      version: 1,
      takeId: first.takeId,
      status: patch.status,
      hook: patch.hook ?? current?.hook ?? null,
      caption: patch.caption ?? current?.caption ?? null,
      outputPath: patch.outputPath ?? current?.outputPath ?? null,
      error: patch.error ?? null,
      updatedAt: deps.now(),
      attempt,
      ...extras,
    };
    current = body;
    await Promise.all(
      unit.clips.map((clip) => writeSidecar(clip.path, { ...body, takeId: clip.takeId })),
    );
    return body;
  };

  try {
    await save({ status: "queued" });
    let source = first.path;
    if (unit.groupId !== null) {
      source = joinedPath(first.path);
      await deps.join(
        unit.clips.map((clip) => clip.path),
        source,
      );
      const missing = unit.missing.length > 0 ? ` without clips ${unit.missing.join(", ")}` : "";
      deps.log(`${label} joined ${unit.clips.length} clips${missing}`);
    }
    await save({ status: "transcribing" });
    const srt = await deps.transcribe(source);
    const drafted = await deps.ideas(srt);
    const hook = drafted.hooks.join("\n");
    await save({ status: "rendering", hook, caption: drafted.caption });
    const outputPath = captionedPath(source);
    await deps.burn(
      source,
      outputPath,
      srt,
      drafted.hooks[0] ?? null,
      captionStyleFor(look?.captionStyle, look?.captionPosY),
    );
    deps.log(`${label} ready`);
    return await save({
      status: "ready",
      hook,
      caption: drafted.caption,
      outputPath,
      error: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The edit failed.";
    deps.log(`${label} failed: ${message}`);
    return await save({ status: "failed", error: message.slice(0, 200) });
  }
}

/** A finished take, or one that already used its retries, leaves the queue. */
export function isSettled(existing: EditSidecar | null): boolean {
  if (!existing) return false;
  if (existing.status === "ready" && existing.outputPath) return true;
  return existing.status === "failed" && existing.attempt >= MAX_ATTEMPTS;
}

/** The clips' notes are written together; the least finished one speaks for the group. */
export function groupSidecar(sidecars: ReadonlyArray<EditSidecar | null>): EditSidecar | null {
  for (const sidecar of sidecars) {
    if (!isSettled(sidecar)) return sidecar;
  }
  return sidecars[0] ?? null;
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
