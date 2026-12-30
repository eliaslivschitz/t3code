import { useAtomValue } from "@effect/atom-react";
import {
  buildQuickDictationFeed,
  type QuickDictationFeedSort,
} from "@t3tools/client-runtime/state/quick-dictation-feed";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isQuickDictationThread } from "@t3tools/contracts/threadTags";
import { useMemo } from "react";

import { useNowMinuteMs } from "../../lib/clock";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { environmentProjects } from "../../state/projects";
import { threadOutboxManager } from "../../state/thread-outbox";
import { environmentThreadShells } from "../../state/threads";

export function useQuickDictationFeed(options?: {
  readonly sort?: QuickDictationFeedSort;
  readonly categoryKey?: string;
  readonly selectedEnvironmentId?: EnvironmentId | null;
  readonly selectedProjectKeys?: ReadonlySet<string> | null;
}) {
  const nowMs = useNowMinuteMs();
  const threads = useAtomValue(environmentThreadShells.allThreadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const queuedByThreadKey = useAtomValue(threadOutboxManager.queuedMessagesByThreadKeyAtom);

  const projectLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project.title);
    }
    return map;
  }, [projects]);

  const pending = useMemo(() => {
    const list: Array<{
      readonly key: string;
      readonly environmentId: (typeof threads)[number]["environmentId"];
      readonly projectId: (typeof projects)[number]["id"];
      readonly threadId: (typeof threads)[number]["id"];
      readonly text: string;
      readonly createdAt: string;
    }> = [];
    for (const [key, messages] of Object.entries(queuedByThreadKey)) {
      for (const message of messages) {
        if (!message.creation || !isQuickDictationThread(message.creation.tags)) continue;
        list.push({
          key: `${key}:${message.messageId}`,
          environmentId: message.environmentId,
          projectId: message.creation.projectId,
          threadId: message.threadId,
          text: message.creation.requestSummary ?? message.text,
          createdAt: message.createdAt,
        });
      }
    }
    return list;
  }, [queuedByThreadKey]);

  return useMemo(
    () =>
      buildQuickDictationFeed({
        threads,
        nowMs,
        projectLabels,
        pending,
        sort: options?.sort,
        categoryKey: options?.categoryKey,
        selectedEnvironmentId: options?.selectedEnvironmentId,
        selectedProjectKeys: options?.selectedProjectKeys,
      }),
    [
      threads,
      nowMs,
      projectLabels,
      pending,
      options?.sort,
      options?.categoryKey,
      options?.selectedEnvironmentId,
      options?.selectedProjectKeys,
    ],
  );
}

export function useQuickDictationUnreadCount(): number {
  const { unreadCount } = useQuickDictationFeed();
  return unreadCount;
}
