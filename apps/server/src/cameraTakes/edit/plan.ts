// oxlint-disable effecttsgo/node-builtin-import -- the edit plan is a file beside the recording, not a database row.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import type { TimeRange, TimedText } from "./retime.ts";

const HISTORY_LIMIT = 20;

export interface EditPlan {
  readonly version: 1;
  readonly revision: number;
  readonly source: string;
  readonly keep: ReadonlyArray<TimeRange> | null;
  readonly subtitles: string | null;
  readonly timed: "source" | "output";
  readonly hooks: ReadonlyArray<TimedText>;
  readonly denoise: boolean;
  readonly loudness: boolean;
  readonly style: string;
  readonly position: number | null;
}

interface StoredPlan extends EditPlan {
  readonly history: ReadonlyArray<EditPlan>;
}

export interface PlanPatch {
  readonly keep?: ReadonlyArray<TimeRange>;
  readonly subtitles?: string;
  readonly clearSubtitles?: boolean;
  readonly timed?: "source" | "output";
  readonly hooks?: ReadonlyArray<TimedText>;
  readonly denoise?: boolean;
  readonly loudness?: boolean;
  readonly style?: string;
  readonly position?: number;
}

export function planPath(source: string): string {
  return `${source}.t3plan.json`;
}

export async function readPlan(source: string): Promise<StoredPlan | null> {
  try {
    return parsePlan(await NodeFSP.readFile(planPath(source), "utf8"), source);
  } catch (error) {
    if (error instanceof Error && error.message === "The edit plan is unreadable.") throw error;
    return null;
  }
}

/** A plan for a source that has none yet. */
export const newPlan = (source: string, patch: PlanPatch) => applyPatch(blank(source), patch);

export async function savePlan(source: string, patch: PlanPatch): Promise<StoredPlan> {
  const current = await readPlan(source);
  const next = current ? applyPatch(current, patch) : newPlan(source, patch);
  const history = current
    ? [...current.history, withoutHistory(current)].slice(-HISTORY_LIMIT)
    : [];
  const stored = { ...next, revision: (current?.revision ?? 0) + 1, history };
  await writePlan(source, stored);
  return stored;
}

export async function rollbackPlan(source: string): Promise<StoredPlan> {
  const current = await readPlan(source);
  const previous = current?.history.at(-1);
  if (!current || !previous) throw new Error("There is no earlier edit plan.");
  const stored = { ...previous, history: current.history.slice(0, -1) };
  await writePlan(source, stored);
  return stored;
}

/** What the agent sees. Earlier revisions stay in the file. */
export function presentPlan(plan: StoredPlan) {
  return { ...withoutHistory(plan), undo: plan.history.length };
}

function blank(source: string): EditPlan {
  return {
    version: 1,
    revision: 0,
    source,
    keep: null,
    subtitles: null,
    timed: "source",
    hooks: [],
    denoise: false,
    loudness: false,
    style: "classic",
    position: null,
  };
}

function applyPatch(plan: EditPlan, patch: PlanPatch): EditPlan {
  return {
    ...plan,
    keep: patch.keep === undefined ? plan.keep : patch.keep.length ? patch.keep : null,
    subtitles: patch.clearSubtitles ? null : (patch.subtitles ?? plan.subtitles),
    timed: patch.timed ?? plan.timed,
    hooks: patch.hooks ?? plan.hooks,
    denoise: patch.denoise ?? plan.denoise,
    loudness: patch.loudness ?? plan.loudness,
    style: patch.style ?? plan.style,
    position: patch.position ?? plan.position,
  };
}

function withoutHistory(plan: StoredPlan | EditPlan): EditPlan {
  return {
    version: 1,
    revision: plan.revision,
    source: plan.source,
    keep: plan.keep,
    subtitles: plan.subtitles,
    timed: plan.timed,
    hooks: plan.hooks,
    denoise: plan.denoise,
    loudness: plan.loudness,
    style: plan.style,
    position: plan.position,
  };
}

function parsePlan(text: string, source: string): StoredPlan {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("The edit plan is unreadable.");
  }
  if (!value || typeof value !== "object") throw new Error("The edit plan is unreadable.");
  const row = value as Record<string, unknown>;
  const plan = asPlan(row, source);
  if (!plan) throw new Error("The edit plan is unreadable.");
  const history = Array.isArray(row.history)
    ? row.history.flatMap((item) => {
        const earlier = asPlan(item, source);
        return earlier ? [earlier] : [];
      })
    : [];
  return { ...plan, history };
}

function asPlan(value: unknown, source: string): EditPlan | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1) return null;
  return {
    version: 1,
    revision: typeof row.revision === "number" ? row.revision : 0,
    source,
    keep: ranges(row.keep),
    subtitles: typeof row.subtitles === "string" ? row.subtitles : null,
    timed: row.timed === "output" ? "output" : "source",
    hooks: texts(row.hooks),
    denoise: row.denoise === true,
    loudness: row.loudness === true,
    style: typeof row.style === "string" ? row.style : "classic",
    position: typeof row.position === "number" ? row.position : null,
  };
}

function ranges(value: unknown): ReadonlyArray<TimeRange> | null {
  if (!Array.isArray(value) || !value.length) return null;
  const keep: Array<TimeRange> = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.start !== "number" || typeof row.end !== "number") continue;
    keep.push({ start: row.start, end: row.end });
  }
  return keep.length ? keep : null;
}

function texts(value: unknown): ReadonlyArray<TimedText> {
  if (!Array.isArray(value)) return [];
  const hooks: Array<TimedText> = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.text !== "string" ||
      typeof row.start !== "number" ||
      typeof row.end !== "number"
    )
      continue;
    hooks.push({ text: row.text, start: row.start, end: row.end });
  }
  return hooks;
}

async function writePlan(source: string, plan: StoredPlan): Promise<void> {
  const file = planPath(source);
  const tmp = `${file}.${NodeCrypto.randomBytes(16).toString("hex")}.tmp`;
  try {
    await NodeFSP.writeFile(tmp, `${JSON.stringify(plan)}\n`);
    await NodeFSP.rename(tmp, file);
  } finally {
    await NodeFSP.rm(tmp, { force: true });
  }
}
