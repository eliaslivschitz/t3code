import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  isMainThread,
  type SettingsThread,
  type SettingsThreadPageId,
} from "@t3tools/contracts/orchestrationV2";

import type { EnvironmentThreadShell } from "./models.ts";
import { threadTitleMatchesQuery } from "./threadSearch.ts";

type SettingsThreadRow = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "title" | "updatedAt" | "settingsThread"
>;

export function normalizeSettingsThread(input: {
  readonly featureName?: string | null | undefined;
  readonly settingsPage?: SettingsThreadPageId | "" | null | undefined;
  readonly skillName?: string | null | undefined;
}): SettingsThread {
  const featureName = input.featureName?.trim() ?? "";
  const skillName = input.skillName?.trim() ?? "";
  const settingsPage = input.settingsPage ?? "";
  return {
    ...(featureName.length > 0 ? { featureName } : {}),
    ...(settingsPage !== "" ? { settingsPage } : {}),
    ...(skillName.length > 0 ? { skillName } : {}),
  };
}

export function settingsThreadDisplayTitle(
  thread: Pick<SettingsThreadRow, "title" | "settingsThread">,
): string {
  return thread.settingsThread?.featureName ?? thread.settingsThread?.skillName ?? thread.title;
}

export function hasSettingsThreadFeatureMetadata(
  settingsThread: SettingsThread | null | undefined,
): boolean {
  return Boolean(
    settingsThread?.featureName || settingsThread?.settingsPage || settingsThread?.skillName,
  );
}

/**
 * Where a thread is listed, for the action that moves it. Null for threads no list offers to move:
 * subagents and side chats live in their parent, Studio and camera chats in their own screens.
 */
export function settingsPlacement(
  thread: Pick<EnvironmentThreadShell, "id" | "lineage" | "settingsThread">,
): "list" | "settings" | "project" | null {
  if (!isListedThreadLineage(thread.lineage)) return null;
  if (thread.settingsThread != null) {
    return thread.settingsThread.standing ? "project" : "settings";
  }
  return isMainThread(thread) ? "list" : null;
}

export function newestSettingsThreadFirst(
  left: Pick<SettingsThreadRow, "id" | "updatedAt">,
  right: Pick<SettingsThreadRow, "id" | "updatedAt">,
): number {
  if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? 1 : -1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * The thread a skill's settings open. Skills of two machines can share a name, so only a thread on
 * the skill's own machine that names it exactly counts. Of several, `openedFrom` wins when it is
 * one of them, and otherwise the newest opens.
 */
export function settingsThreadForSkill<Thread extends SettingsThreadRow>(
  threads: ReadonlyArray<Thread>,
  environmentId: EnvironmentId,
  skillName: string,
  openedFrom?: ThreadId,
): Thread | null {
  let newest: Thread | null = null;
  for (const thread of threads) {
    if (thread.environmentId !== environmentId || thread.settingsThread?.skillName !== skillName) {
      continue;
    }
    if (thread.id === openedFrom) return thread;
    if (newest === null || newestSettingsThreadFirst(thread, newest) < 0) newest = thread;
  }
  return newest;
}

/** Rows whose title, feature metadata and environment name together hold every word of the query. */
export function searchSettingsThreads<Thread extends SettingsThreadRow>(
  threads: ReadonlyArray<Thread>,
  query: string,
  environmentLabel: (environmentId: EnvironmentId) => string | null,
  settingsPageLabel?: (page: SettingsThreadPageId) => string | null,
): ReadonlyArray<Thread> {
  if (query.trim().length === 0) return threads;
  return threads.filter((thread) => {
    const page = thread.settingsThread?.settingsPage;
    return threadTitleMatchesQuery(
      [
        thread.title,
        thread.settingsThread?.featureName ?? "",
        thread.settingsThread?.skillName ?? "",
        page ? (settingsPageLabel?.(page) ?? page) : "",
        environmentLabel(thread.environmentId) ?? "",
      ].join(" "),
      query,
    );
  });
}
