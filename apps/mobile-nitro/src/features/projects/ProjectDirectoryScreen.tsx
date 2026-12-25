import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  type ProjectDirectoryRow,
  type ProjectDirectorySort,
  visibleDirectoryRows,
  splitProjectDirectoryRows,
} from "@t3tools/client-runtime/state/project-directory";
import type { EnvironmentId } from "@t3tools/contracts";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { msg } from "gt-i18n";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { AddProjectRoutes, SettingsRoutes } from "../../routes.ts";
import { environmentProjects, steadyNavigationThreadShellsAtom } from "../../state/threads.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { filterGroup, filterMenu, NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { FleetStrip, useFleetMachines } from "./FleetStrip.tsx";
import {
  type ProjectDirectoryThreadFilter,
  useProjectDirectoryRows,
  useProjectDirectoryThreadFilter,
} from "./useProjectDirectory.ts";

type Navigation = StackNavigationProp<SettingsRoutes & AddProjectRoutes>;

/** Open the project and its checkouts, or use the adjacent control to filter Chats in place. */
export function ProjectDirectoryScreen() {
  const m = useMessages();
  const theme = useTheme();
  const locale = useFormattingLocale();
  const size = useTextRoles();
  const navigation = useNavigation<Navigation>();
  const focused = useIsFocused();
  const projects = useAtomValueWhileVisible(environmentProjects.projectsAtom, focused);
  const shells = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, focused);
  const machines = useFleetMachines();
  const rows = useProjectDirectoryRows(projects, shells);
  const filter = useProjectDirectoryThreadFilter();
  const nowMs = useNowMinuteMs();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ProjectDirectorySort>("recent");
  const [earlierOpen, setEarlierOpen] = useState(false);
  const labels = projectDashboardLabels(m);
  const counts = projectCountLabels(m);
  const needle = query.trim();
  const machineLabel = (environmentId: EnvironmentId) =>
    machines.find((machine) => machine.environmentId === environmentId)?.label ?? environmentId;
  const matches = visibleDirectoryRows(rows, { query, sort, locale, machineLabel });
  const { recent, earlier } = splitProjectDirectoryRows(matches, nowMs);
  // A search shows its matches, wherever they fall; otherwise earlier projects wait to be asked for.
  const earlierShown = earlierOpen || needle !== "";

  const menu = filterMenu([
    filterGroup(
      labels.sortBy,
      [
        { value: "recent", label: labels.recentFirst },
        { value: "name", label: labels.projectName },
        { value: "newest", label: labels.newestFirst },
      ],
      sort,
      setSort,
    ),
  ]);

  const renderRow = (row: ProjectDirectoryRow) => {
    const waiting = row.waitingCount > 0 ? counts.needsYou(row.waitingCount) : null;
    const active = row.activeCount > 0 ? counts.activeNow(row.activeCount) : null;
    const relative = formatCompactRelativeTime(row.lastActiveAt, m, nowMs);
    const stats = [relative, counts.threads(row.threadCount), waiting, active]
      .filter(Boolean)
      .join(" · ");
    const selected = filter.isSelected(row);
    return (
      <View key={row.key} layout={{ flexDirection: "row", alignItems: "center" }}>
        <View layout={{ flex: 1 }}>
          <GroupedRow
            icon="folder"
            title={row.title}
            subtitle={stats}
            onPress={() => {
              if (row.representative.isScratch) {
                filter.select(row);
                openAppLink({ kind: "chats" });
              } else {
                navigation.push("Project", { groupKey: row.key });
              }
            }}
          />
        </View>
        <Pressable
          layout={{ minWidth: 56, paddingLeft: 6, paddingRight: 6, alignSelf: "stretch", alignItems: "center", justifyContent: "center", gap: 2 }}
          onPress={() => filter.toggle(row)}
        >
          <Icon
            name={selected ? "checkmark.circle.fill" : "circle"}
            size={22}
            color={selected ? theme.primaryText : theme.chevron}
          />
          <Text fontSize={size("caption")} color={selected ? theme.primaryText : theme.muted}>
            {selected ? m(msg("Clear")) : m(msg("Filter"))}
          </Text>
        </Pressable>
      </View>
    );
  };

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        search={{ placeholder: labels.projectSearch, onChange: setQuery }}
        filters={menu}
      />
      <SettingsPage lazy>
        <FleetStrip key="fleet" />
        <FilterBar key="filter" filter={filter} />
        {rows.length === 0 ? (
          <Note key="empty">{m(msg("No projects yet."))}</Note>
        ) : matches.length === 0 ? (
          <Note key="none">{labels.noProjectsMatch}</Note>
        ) : null}
        {recent.length > 0 ? (
          <GroupedSection key="recent" title={labels.recentProjects}>
            {recent.map(renderRow)}
          </GroupedSection>
        ) : null}
        {earlier.length > 0 ? (
          <GroupedSection key="earlier">
            {needle === ""
              ? [
                  <GroupedRow
                    key="toggle"
                    icon={earlierShown ? "chevron.down" : "chevron.right"}
                    title={
                      earlierShown
                        ? m(msg`Hide ${{ title: labels.earlierProjects }}`)
                        : m(msg`Show ${{ title: labels.earlierProjects }}`)
                    }
                    detail={String(earlier.length)}
                    onPress={() => setEarlierOpen(!earlierOpen)}
                  />,
                ]
              : []}
            {earlierShown ? earlier.map(renderRow) : []}
          </GroupedSection>
        ) : null}
        <GroupedSection key="manage">
          <GroupedRow
            icon="plus"
            title={m(msg("Add project"))}
            subtitle={m(msg("Clone a repository, open a folder, or start a new one"))}
            chevron
            onPress={() => navigation.push("AddProject", undefined)}
          />
          <GroupedRow
            icon="slider.horizontal.3"
            title={m(msg("Manage projects"))}
            subtitle={m(msg("Rename, pin, archive or remove projects"))}
            chevron
            onPress={() => navigation.push("ManageProjects", undefined)}
          />
        </GroupedSection>
      </SettingsPage>
    </View>
  );
}

/** Says the Chats list is filtered to a project, and clears or restores that filter. */
function FilterBar(props: { readonly filter: ProjectDirectoryThreadFilter }) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const { filter } = props;
  const { activeTitle } = filter;
  if (activeTitle === null && !filter.canRestore) return null;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 4 }}>
      <Text
        fontSize={size("footnote")}
        color={theme.muted}
        numberOfLines={1}
        layout={{ flex: 1 }}
      >
        {activeTitle === null
          ? m(msg("Thread filter cleared"))
          : m(msg`Threads filtered to ${{ project: activeTitle }}`)}
      </Text>
      <Pressable onPress={activeTitle === null ? filter.restore : filter.clear} layout={{ minHeight: 44, justifyContent: "center" }}>
        <Text fontSize={size("footnote")} fontWeight="medium" color={theme.primaryText}>
          {activeTitle === null ? m(msg("Restore filter")) : m(msg("Clear filter"))}
        </Text>
      </Pressable>
    </View>
  );
}
