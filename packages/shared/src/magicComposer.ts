import {
  type MagicComposerRouteTask,
  type ProjectId,
  type RepositoryIdentity,
  repositoryGroupingKeyOf,
} from "@t3tools/contracts";

import { workspaceRelativeFilePath } from "./path.ts";

interface NamedProject {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
}

/**
 * A project's name in Magic Composer's rules. The user's machines share the rules, but each gives
 * its projects ids of its own, so a project goes by its repository and its folder there.
 */
export function magicComposerProjectKey(project: NamedProject): string {
  const repository = project.repositoryIdentity;
  const folder =
    repository && workspaceRelativeFilePath(project.workspaceRoot, repository.rootPath);
  if (!repository || !folder) return project.id;
  const key = `repository:${repositoryGroupingKeyOf(repository)}`;
  return folder === "." ? key : `${key}/${folder.toLowerCase()}`;
}

/** Whether the rules name this project, by its key or by its id here. */
export const namesMagicComposerProject = (names: ReadonlyArray<string>, project: NamedProject) =>
  names.includes(project.id) || names.includes(magicComposerProjectKey(project));

/**
 * 0ms fast-path guard shared by clients and server.
 * Only a blank draft or a native slash/bang command skips assessment.
 */
export function shouldSkipMagicAssess(text: string, _targetKind: "existing" | "new"): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return true;
  return false;
}

interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** Builds destination text only from each task's span and declared shared ranges. */
export function materializeMagicComposerTasks(
  originalText: string,
  tasks: ReadonlyArray<MagicComposerRouteTask>,
): ReadonlyArray<{ readonly task: MagicComposerRouteTask; readonly text: string }> | undefined {
  if (tasks.length === 0) return undefined;
  const declared = new Set<string>();
  const primary: TextRange[] = [];
  const materialized: Array<{ readonly task: MagicComposerRouteTask; readonly text: string }> = [];
  // Legacy spans stay in source order. Explicit ranges may interleave around them.
  let legacyEnd = 0;

  for (const task of tasks) {
    if (!task.id || declared.has(task.id)) return undefined;
    const explicit = task.sourceRanges;
    if (explicit !== undefined && (task.start !== undefined || task.end !== undefined)) {
      return undefined;
    }
    const ranges =
      explicit !== undefined
        ? readOrderedRanges(originalText, explicit)
        : readLegacySpan(originalText, task.start, task.end);
    const first = ranges?.[0];
    if (
      ranges === undefined ||
      first === undefined ||
      concatRanges(originalText, ranges) !== task.text
    ) {
      return undefined;
    }
    if (explicit === undefined && first.start < legacyEnd) return undefined;
    const shared = readSharedPrefix(originalText, task.sharedRanges, first.start);
    if (shared === undefined || !linksEarlierTasks(task, declared)) return undefined;
    if (explicit === undefined) legacyEnd = first.end;
    declared.add(task.id);
    primary.push(...ranges);
    materialized.push({ task, text: shared + task.text });
  }
  return coversExactly(primary, originalText.length) ? materialized : undefined;
}

function readLegacySpan(
  originalText: string,
  start: number | undefined,
  end: number | undefined,
): ReadonlyArray<TextRange> | undefined {
  if (start === undefined || end === undefined) return undefined;
  return readOrderedRanges(originalText, [{ start, end }]);
}

function readSharedPrefix(
  originalText: string,
  ranges: MagicComposerRouteTask["sharedRanges"],
  firstSourceStart: number,
): string | undefined {
  if (ranges === undefined || ranges.length === 0) return "";
  let cursor = 0;
  let text = "";
  for (const range of ranges) {
    if (
      !isCut(originalText, range.start, range.end) ||
      range.start !== cursor ||
      range.end > firstSourceStart
    ) {
      return undefined;
    }
    text += originalText.slice(range.start, range.end);
    cursor = range.end;
  }
  return text;
}

function readOrderedRanges(
  originalText: string,
  ranges: ReadonlyArray<TextRange>,
): ReadonlyArray<TextRange> | undefined {
  if (ranges.length === 0) return undefined;
  const read: TextRange[] = [];
  let previousEnd = 0;
  for (const range of ranges) {
    if (!isCut(originalText, range.start, range.end) || range.start < previousEnd) return undefined;
    read.push({ start: range.start, end: range.end });
    previousEnd = range.end;
  }
  return read;
}

function concatRanges(originalText: string, ranges: ReadonlyArray<TextRange>): string {
  let text = "";
  for (const range of ranges) text += originalText.slice(range.start, range.end);
  return text;
}

function coversExactly(ranges: ReadonlyArray<TextRange>, length: number): boolean {
  const ordered = [...ranges].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  let cursor = 0;
  for (const range of ordered) {
    if (range.start !== cursor) return false;
    cursor = range.end;
  }
  return cursor === length;
}

function linksEarlierTasks(task: MagicComposerRouteTask, declared: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  for (const dependency of task.dependsOn ?? []) {
    if (seen.has(dependency) || !declared.has(dependency)) return false;
    seen.add(dependency);
  }
  return true;
}

function isCut(originalText: string, start: number, end: number): boolean {
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= originalText.length &&
    isBoundary(originalText, start) &&
    isBoundary(originalText, end)
  );
}

function isBoundary(originalText: string, offset: number): boolean {
  if (offset <= 0 || offset >= originalText.length) return true;
  const before = originalText.charCodeAt(offset - 1);
  const after = originalText.charCodeAt(offset);
  return !(
    (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) ||
    (before === 0x0d && after === 0x0a)
  );
}

export const MAGIC_COMPOSER_DESTINATION_KINDS = [
  "here",
  "thread",
  "sideChat",
  "fork",
  "new",
] as const;

export type MagicComposerDestinationKind = (typeof MAGIC_COMPOSER_DESTINATION_KINDS)[number];
export type MagicComposerStageKind = "engine" | "agent";

export const MAGIC_COMPOSER_PIPELINE_PRESETS = [
  { id: "basic", stages: ["engine"] as const },
  { id: "engine-agent", stages: ["engine", "agent"] as const },
  { id: "agent-engine", stages: ["agent", "engine"] as const },
  { id: "loop-verify", stages: ["engine", "agent", "engine"] as const },
] as const;

export type MagicComposerPipelinePresetId = (typeof MAGIC_COMPOSER_PIPELINE_PRESETS)[number]["id"];

export function isSameMagicPipeline(
  left: ReadonlyArray<MagicComposerStageKind>,
  right: ReadonlyArray<MagicComposerStageKind>,
): boolean {
  return left.length === right.length && left.every((stage, index) => stage === right[index]);
}
