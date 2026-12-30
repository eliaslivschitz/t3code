import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type RepositoryIdentity, repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import type {
  MagicComposerModelTier,
  MagicComposerOverride,
  MagicComposerRotationEntry,
  MagicComposerSegment,
  MagicComposerSettingSource,
  MagicComposerSettings,
} from "@t3tools/contracts/magicComposer";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import { MAGIC_COMPOSER_WAY_RULE_KEYS } from "./magicComposerFlow.ts";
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
 * Resolves a model's strength tier from Magic Composer's model rotation.
 * Unlisted models or entries without an explicit tier default to `"standard"`.
 */
export function magicComposerModelTier(
  rotation: ReadonlyArray<MagicComposerRotationEntry>,
  selection: Pick<ModelSelection, "instanceId" | "model"> | null | undefined,
): MagicComposerModelTier {
  if (selection == null) return "standard";
  const matched = rotation.find(
    (entry) => entry.instanceId === selection.instanceId && entry.model === selection.model,
  );
  return matched?.tier ?? "standard";
}

export function isStrongMagicComposerModel(
  rotation: ReadonlyArray<MagicComposerRotationEntry>,
  selection: Pick<ModelSelection, "instanceId" | "model"> | null | undefined,
): boolean {
  return magicComposerModelTier(rotation, selection) === "strong";
}

/** Concurrent edits and legacy copies need the same winner in either sync direction. */
export function preferMagicComposerRule(candidate: unknown, current: unknown): boolean {
  if (candidate === undefined || current === undefined)
    return candidate === undefined && current !== undefined;
  const text = JSON.stringify(candidate);
  const other = JSON.stringify(current);
  return text.length === other.length ? text > other : text.length > other.length;
}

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
export function materializeMagicComposerTasks<Task extends MagicComposerSegment>(
  originalText: string,
  tasks: ReadonlyArray<Task>,
): ReadonlyArray<{ readonly task: Task; readonly text: string }> | undefined {
  if (tasks.length === 0) return undefined;
  const declared = new Set<string>();
  const primary: TextRange[] = [];
  const materialized: Array<{ readonly task: Task; readonly text: string }> = [];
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
  ranges: MagicComposerSegment["sharedRanges"],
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

function linksEarlierTasks(task: MagicComposerSegment, declared: ReadonlySet<string>): boolean {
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

const WAY_RULE_KEY_SET: ReadonlySet<string> = new Set(MAGIC_COMPOSER_WAY_RULE_KEYS);

const ALL_MAGIC_COMPOSER_KEYS = [
  "enabled",
  "newThreadEnabled",
  "shadowMode",
  "skipShortFollowUpWords",
  "detailLevel",
  "autoConfidence",
  "instructions",
  "projectInstructions",
  "modelInstructions",
  "systemProjectIds",
  "modelRotation",
  "allowedEfforts",
  "pipeline",
  "flow",
  "questions",
  "agentModelSelection",
  "requireConfirmation",
  "undoMs",
  "useMemory",
  "recordTasks",
  "openDestination",
  "allowedDestinations",
  "undoAction",
  "onNoDecision",
  "onDependency",
] as const satisfies ReadonlyArray<keyof MagicComposerSettings>;

export type MagicComposerRuleKey = (typeof ALL_MAGIC_COMPOSER_KEYS)[number];

export type MagicComposerSettingSources = Readonly<
  Record<MagicComposerRuleKey, MagicComposerSettingSource>
>;

export function cleanMagicComposerOverride(
  override: MagicComposerOverride | null | undefined,
): MagicComposerOverride | undefined {
  if (override == null) return undefined;
  const cleaned = Object.fromEntries(
    Object.entries(override).filter(([, value]) => value !== undefined),
  ) as MagicComposerOverride;
  return Object.keys(cleaned).length === 0 ? undefined : cleaned;
}

function applyLayer(
  current: MagicComposerSettings,
  sources: Record<MagicComposerRuleKey, MagicComposerSettingSource>,
  override: MagicComposerOverride | undefined,
  source: Exclude<MagicComposerSettingSource, "global" | "policy">,
): MagicComposerSettings {
  if (override === undefined) return current;
  const next: Record<string, unknown> = { ...current };
  let overridesWayRuleWithoutFlow = false;
  for (const key of ALL_MAGIC_COMPOSER_KEYS) {
    if (!Object.hasOwn(override, key)) continue;
    const value = override[key];
    if (value === undefined) continue;
    if (value === null) {
      if (key === "agentModelSelection") next[key] = null;
      else delete next[key];
    } else {
      next[key] = value;
    }
    sources[key] = source;
    if (key !== "flow" && WAY_RULE_KEY_SET.has(key)) overridesWayRuleWithoutFlow = true;
  }
  // A higher layer changing any way-rule without supplying its own flow supersedes an inherited drawn flow.
  if (overridesWayRuleWithoutFlow && override.flow === undefined && sources.flow !== source) {
    delete next.flow;
    sources.flow = source;
  }
  return next as MagicComposerSettings;
}

export interface MagicComposerPolicyConstraint {
  readonly lockedPaths: ReadonlyArray<string>;
  /** Effective top-level Magic Composer settings after managed policy locks are applied. */
  readonly lockedSettings: MagicComposerSettings;
}

export interface ResolvedMagicComposerSettings {
  readonly settings: MagicComposerSettings;
  readonly sources: MagicComposerSettingSources;
  readonly hasProjectOverride: boolean;
  readonly hasThreadOverride: boolean;
}

/**
 * Resolves Magic Composer settings in order: global -> project -> thread -> managed policy locks.
 * Absent keys inherit from the lower layer; explicit `null` clears optional keys at that layer.
 */
export function resolveMagicComposerSettings(input: {
  readonly global: MagicComposerSettings;
  readonly project?: MagicComposerOverride | null | undefined;
  readonly thread?: MagicComposerOverride | null | undefined;
  readonly policy?: MagicComposerPolicyConstraint | undefined;
}): ResolvedMagicComposerSettings {
  const project = cleanMagicComposerOverride(input.project);
  const thread = cleanMagicComposerOverride(input.thread);
  const sources = Object.fromEntries(
    ALL_MAGIC_COMPOSER_KEYS.map((key) => [key, "global" as MagicComposerSettingSource]),
  ) as Record<MagicComposerRuleKey, MagicComposerSettingSource>;

  let effective = applyLayer(input.global, sources, project, "project");
  effective = applyLayer(effective, sources, thread, "thread");

  const policy = input.policy;
  if (policy !== undefined && policy.lockedPaths.length > 0) {
    const lockedWhole = policy.lockedPaths.includes("magicComposer");
    const next: Record<string, unknown> = lockedWhole
      ? { ...policy.lockedSettings }
      : { ...effective };
    if (lockedWhole) {
      for (const key of ALL_MAGIC_COMPOSER_KEYS) sources[key] = "policy";
    } else {
      let wayRuleLocked = false;
      for (const key of ALL_MAGIC_COMPOSER_KEYS) {
        const path = `magicComposer.${key}`;
        const isLocked = policy.lockedPaths.some(
          (locked) => locked === path || locked.startsWith(`${path}.`),
        );
        if (!isLocked) continue;
        if (policy.lockedSettings[key] === undefined) delete next[key];
        else next[key] = policy.lockedSettings[key];
        sources[key] = "policy";
        if (WAY_RULE_KEY_SET.has(key)) wayRuleLocked = true;
      }
      if (wayRuleLocked && !policy.lockedPaths.includes("magicComposer.flow")) {
        delete next.flow;
        sources.flow = "policy";
      }
    }
    effective = next as MagicComposerSettings;
  }

  return {
    settings: effective,
    sources,
    hasProjectOverride: project !== undefined,
    hasThreadOverride: thread !== undefined,
  };
}

export function resolveEffectiveMagicComposerForScope(
  serverSettings: {
    readonly magicComposer: MagicComposerSettings;
    readonly projectSettingsOverrides: Readonly<
      Record<string, { readonly magicComposer?: MagicComposerOverride | undefined } | undefined>
    >;
  },
  scope: {
    readonly projectId?: ProjectId | null | undefined;
    readonly threadOverride?: MagicComposerOverride | null | undefined;
    readonly lockedPaths?: ReadonlyArray<string> | undefined;
  },
): ResolvedMagicComposerSettings {
  const project =
    scope.projectId == null
      ? undefined
      : serverSettings.projectSettingsOverrides[scope.projectId]?.magicComposer;
  return resolveMagicComposerSettings({
    global: serverSettings.magicComposer,
    project,
    thread: scope.threadOverride,
    ...(scope.lockedPaths !== undefined && scope.lockedPaths.length > 0
      ? { policy: { lockedPaths: scope.lockedPaths, lockedSettings: serverSettings.magicComposer } }
      : {}),
  });
}

const sameRule = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return (left ?? null) === (right ?? null);
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) =>
      sameRule((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
};

/**
 * One layer after an edit of what is in force on it. A rule that is set back to what it would
 * inherit leaves the layer, and rules that the edit does not name stay as they were.
 */
export function editMagicComposerOverride(input: {
  /** What the layers below this one amount to. */
  readonly inherited: MagicComposerSettings;
  readonly override: MagicComposerOverride | null | undefined;
  readonly changes: MagicComposerOverride;
}): MagicComposerOverride | undefined {
  const { inherited, changes } = input;
  const next: Record<string, unknown> = { ...cleanMagicComposerOverride(input.override) };
  const flowOf = (override: MagicComposerOverride) =>
    resolveMagicComposerSettings({ global: inherited, project: override }).settings.flow;
  // Another rule on this layer can take a drawn way out of force, so the edit settles which way it is.
  const flow =
    changes.flow === undefined
      ? flowOf(next as MagicComposerOverride)
      : (changes.flow ?? undefined);
  for (const key of ALL_MAGIC_COMPOSER_KEYS) {
    const value = changes[key];
    if (value === undefined) continue;
    if (sameRule(value, inherited[key])) delete next[key];
    else next[key] = value;
  }
  if (!sameRule(flowOf(next as MagicComposerOverride), flow)) next.flow = flow ?? null;
  return cleanMagicComposerOverride(next as MagicComposerOverride);
}
