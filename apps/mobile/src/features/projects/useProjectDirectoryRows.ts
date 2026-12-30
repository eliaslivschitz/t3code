import { useAtomValue } from "@effect/atom-react";
import {
  buildProjectDirectoryRows,
  type ProjectDirectoryRow,
} from "@t3tools/client-runtime/state/project-directory";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { useMessages } from "gt-react-native";

import { useQuietThreadShells } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { environmentThreadShells } from "../../state/threads";

/** One row per logical project, grouped as the thread list's project picker groups them. */
export function useProjectDirectoryRows(
  projects: ReadonlyArray<EnvironmentProject>,
): ProjectDirectoryRow<EnvironmentProject>[] {
  const resolve = useMessages();
  const settings = useMobileProjectGroupingSettings();
  const shells = useQuietThreadShells();
  const standing = useAtomValue(environmentThreadShells.standingThreadsAtom);
  return buildProjectDirectoryRows(
    {
      projects,
      settings,
      activity: projectDirectoryActivity(shells, standing),
    },
    resolve,
  );
}
