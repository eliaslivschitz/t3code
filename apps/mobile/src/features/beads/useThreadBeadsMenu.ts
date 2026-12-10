import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  AuthOrchestrationReadScope,
  beadsIsSetUp,
  type BeadsProjectStatus,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { openSettings } from "../settings/settings-navigation";

/**
 * The thread's main menu once this project is known to have a Beads database: its ready beads,
 * with Git nested at the bottom. Null leaves Git in its place.
 */
export function useThreadBeadsMenu(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly gitMenu: AppBarMenu | null;
}): AppBarMenu | null {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, projectId, gitMenu } = input;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const enabled = config?.settings.beads.enabled === true && projectId !== null && canRead;
  const query = useEnvironmentQuery(
    enabled && projectId !== null
      ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId } })
      : null,
  );
  const status: BeadsProjectStatus | null = enabled ? query.data : null;
  if (status === null || !beadsIsSetUp(status.state)) return null;

  const items: Array<AppBarMenuItem> = [];
  if (status.state !== "running") {
    items.push({
      id: "beads-down",
      title:
        status.state === "embedded"
          ? gt`Beads cannot open this database`
          : gt`Beads is not running`,
      subtitle: status.error ?? gt`It starts the next time a thread or agent uses it.`,
      icon: "exclamationmark.triangle",
      onPress: query.refresh,
    });
  } else if (status.ready.length === 0) {
    items.push({
      id: "beads-empty",
      title: gt`Nothing ready in this project`,
      disabled: true,
      onPress: () => {},
    });
  } else {
    for (const issue of status.ready) {
      items.push({
        id: `beads-ready:${issue.id}`,
        title: issue.title,
        subtitle: `P${issue.priority} · ${issue.id}`,
        icon: "circle",
        onPress: () => void Clipboard.setStringAsync(issue.id),
      });
    }
  }
  items.push(
    { id: "beads-refresh", title: gt`Refresh`, icon: "arrow.clockwise", onPress: query.refresh },
    {
      id: "beads-settings",
      title: gt`Beads settings`,
      icon: "gearshape",
      onPress: () => openSettings(navigation, "SettingsBeads"),
    },
  );
  if (gitMenu !== null) {
    items.push({
      id: "thread-git-submenu",
      title: gitMenu.title,
      icon: typeof gitMenu.icon === "string" ? gitMenu.icon : gitMenu.icon.ios,
      items: gitMenu.items,
    });
  }

  const counts = status.counts;
  return {
    title: gt`Beads`,
    icon: status.state !== "running" ? "exclamationmark.triangle" : "circle.inset.filled",
    status:
      counts === null
        ? gt`Beads`
        : gt`${{ ready: counts.ready }} ready · ${{ inProgress: counts.inProgress }} active`,
    separateBackground: false,
    items,
  };
}
