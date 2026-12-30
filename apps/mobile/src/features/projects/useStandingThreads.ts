import { useAtomValue } from "@effect/atom-react";
import { projectStandingThreads } from "@t3tools/client-runtime/state/project-board";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useLocale, useMessages } from "gt-react-native";

import { environmentThreadShells } from "../../state/threads";
import { describeSchedule } from "../settings/scheduledTaskPresentation";

/**
 * The project page's standing threads, with how and when each one's scheduled task runs.
 * `marked` is every machine's shells listed apart, which the board keeps out of its topics.
 */
export function useStandingThreads(
  environmentId: string,
  projectId: string,
  tasks: ReadonlyArray<ScheduledTask>,
  timeZone: string | undefined,
) {
  const standing = useAtomValue(environmentThreadShells.standingThreadsAtom);
  const marked = useAtomValue(environmentThreadShells.markedThreadsAtom);
  const resolve = useMessages();
  const locale = useLocale();
  const standingThreads = projectStandingThreads(standing, tasks, environmentId, projectId).map(
    ({ thread, mark, task }) => ({
      id: thread.id,
      title: thread.title,
      updatedAt: thread.updatedAt,
      mark,
      schedule: task ? describeSchedule(task, timeZone, resolve, locale) : null,
      nextRunAt: task?.enabled ? task.nextRunAt : null,
      paused: task ? !task.enabled : false,
    }),
  );
  return { marked, standingThreads };
}
