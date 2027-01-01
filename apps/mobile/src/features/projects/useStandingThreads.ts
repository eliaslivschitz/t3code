import { useAtomValue } from "@effect/atom-react";
import {
  projectStandingElsewhere,
  projectStandingThreads,
} from "@t3tools/client-runtime/state/project-board";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import { useLocale, useMessages } from "gt-react-native";

import { useEnvironmentSupportsStandingThreads } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { describeSchedule } from "../settings/scheduledTaskPresentation";

/**
 * The project page's Operations threads, each with its schedule. `marked` is every machine's
 * shells listed apart, `standingElsewhere` the other checkouts that have some, and
 * `canAddStanding` is false on a server too old to keep one.
 */
export function useStandingThreads(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  checkouts: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly workspaceRoot: string;
    readonly machine: string;
  }>,
  tasks: ReadonlyArray<ScheduledTask>,
  timeZone: string | undefined,
) {
  const standing = useAtomValue(environmentThreadShells.standingThreadsAtom);
  const marked = useAtomValue(environmentThreadShells.markedThreadsAtom);
  const supported = useEnvironmentSupportsStandingThreads(environmentId);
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
  const counts = projectCountLabels(resolve);
  const standingElsewhere = projectStandingElsewhere(
    standing,
    checkouts,
    environmentId,
    projectId,
  ).map(({ checkout, count, path }) => ({
    environmentId: checkout.environmentId,
    projectId: checkout.id,
    label: counts.standingOn(count, checkout.machine),
    path,
  }));
  return {
    marked,
    standingThreads,
    standingElsewhere,
    showStanding: standingThreads.length + standingElsewhere.length > 0,
    canAddStanding: supported,
  };
}
