import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { ProjectDirectoryDensity } from "@t3tools/client-runtime/semantic-zoom";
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
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { AddProjectRoutes, SettingsRoutes } from "../../routes.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { environmentProjects, steadyNavigationThreadShellsAtom } from "../../state/threads.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { filterGroup, filterMenu, NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { impactHaptic } from "../../ui/uikit.ts";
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
  const density = useAtomValueWhileVisible(
    preferencesAtom,
    focused,
  ).projectDirectoryDensity;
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

  const setDensity = (next: ProjectDirectoryDensity) => {
    if (next === density) return;
    impactHaptic();
    void savePreferences({ projectDirectoryDensity: next });
  };

  const menu = filterMenu([
    filterGroup(
      labels.viewSize,
      [
        { value: "icon", label: labels.densityIcons },
        { value: "compact", label: labels.densityCompact },
        { value: "full", label: labels.densityStandard },
        { value: "expanded", label: labels.densityDetailed },
      ],
      density,
      setDensity,
    ),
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

  const openProject = (row: ProjectDirectoryRow) => {
    if (row.representative.isScratch) {
      filter.select(row);
      openAppLink({ kind: "chats" });
    } else {
      navigation.push("Project", { groupKey: row.key });
    }
  };

  const renderIconGrid = (list: ReadonlyArray<ProjectDirectoryRow>) => (
    <View
      layout={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 10,
      }}
    >
      {list.map((row) => {
        const project = row.representative;
        const selected = filter.isSelected(row);
        const dotColor =
          row.waitingCount > 0
            ? theme.warningForeground
            : row.activeCount > 0
              ? theme.working
              : null;
        return (
          <Pressable
            key={row.key}
            onPress={() => openProject(row)}
            layout={{
              width: "22%",
              minWidth: 78,
              flexGrow: 1,
              alignItems: "center",
              justifyContent: "flex-start",
              gap: 6,
              paddingTop: 12,
              paddingBottom: 10,
              paddingLeft: 6,
              paddingRight: 6,
              ...(selected ? { borderWidth: 1.5 } : {}),
            }}
            style={{
              background: theme.groupedCard,
              cornerRadius: Platform.OS === "android" ? 18 : 16,
              ...(selected ? { borderColor: theme.primaryText } : {}),
            }}
          >
            <View layout={{ position: "relative" }}>
              <ProjectFavicon
                environmentId={project.environmentId}
                projectTitle={row.title}
                workspaceRoot={project.workspaceRoot}
                faviconPath={project.faviconPath}
                projectIcon={project.projectIcon}
                size={40}
              />
              {dotColor !== null ? (
                <View
                  layout={{
                    position: "absolute",
                    top: -2,
                    right: -2,
                    width: 10,
                    height: 10,
                    borderWidth: 2,
                  }}
                  style={{
                    background: dotColor,
                    cornerRadius: 5,
                    borderColor: theme.groupedCard,
                  }}
                />
              ) : null}
            </View>
            <Text
              fontSize={size("caption")}
              fontWeight="medium"
              color={theme.foreground}
              numberOfLines={1}
              ellipsizeMode="tail"
              textAlign="center"
            >
              {row.title}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const renderRow = (row: ProjectDirectoryRow) => {
    const project = row.representative;
    const waiting = row.waitingCount > 0 ? counts.needsYou(row.waitingCount) : null;
    const active = row.activeCount > 0 ? counts.activeNow(row.activeCount) : null;
    const relative = formatCompactRelativeTime(row.lastActiveAt, m, nowMs);
    const stats = [relative, counts.threads(row.threadCount), waiting, active]
      .filter(Boolean)
      .join(" · ");
    const selected = filter.isSelected(row);
    const iconSize = density === "compact" ? 20 : density === "expanded" ? 38 : 26;
    const rowPaddingY = density === "compact" ? 8 : density === "expanded" ? 14 : 11;
    const machineNames = row.environmentIds.map(machineLabel).join(" · ");
    return (
      <View key={row.key} layout={{ flexDirection: "row", alignItems: "center" }}>
        <Pressable
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: density === "expanded" ? "flex-start" : "center",
            gap: density === "expanded" ? 12 : 10,
            paddingLeft: 14,
            paddingRight: 8,
            paddingTop: rowPaddingY,
            paddingBottom: rowPaddingY,
          }}
          onPress={() => openProject(row)}
        >
          <ProjectFavicon
            environmentId={project.environmentId}
            projectTitle={row.title}
            workspaceRoot={project.workspaceRoot}
            faviconPath={project.faviconPath}
            projectIcon={project.projectIcon}
            size={iconSize}
          />
          <View layout={{ flex: 1, gap: density === "expanded" ? 4 : 2 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                fontSize={density === "expanded" ? size("body") + 1 : size("body")}
                fontWeight={density === "expanded" ? "semibold" : "medium"}
                color={theme.foreground}
                numberOfLines={1}
                ellipsizeMode="tail"
                layout={{ flex: 1 }}
              >
                {row.title}
              </Text>
              {density === "compact" && row.threadCount > 0 ? (
                <Text fontSize={size("caption")} color={theme.muted}>
                  {String(row.threadCount)}
                </Text>
              ) : null}
            </View>
            {density !== "compact" ? (
              <Text
                fontSize={size("footnote")}
                color={theme.muted}
                numberOfLines={density === "expanded" ? 2 : 1}
                ellipsizeMode="tail"
              >
                {stats}
              </Text>
            ) : null}
            {density === "expanded" ? (
              <Text
                fontSize={size("caption")}
                color={theme.tertiary}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {[machineNames, project.workspaceRoot].filter(Boolean).join(" · ")}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <Pressable
          layout={{
            minWidth: 52,
            paddingLeft: 6,
            paddingRight: 6,
            alignSelf: "stretch",
            alignItems: "center",
            justifyContent: "center",
            gap: 2,
          }}
          onPress={() => filter.toggle(row)}
        >
          <Icon
            name={selected ? "checkmark.circle.fill" : "circle"}
            size={22}
            color={selected ? theme.primaryText : theme.chevron}
          />
          {density !== "compact" ? (
            <Text fontSize={size("caption")} color={selected ? theme.primaryText : theme.muted}>
              {selected ? m(msg("Clear")) : m(msg("Filter"))}
            </Text>
          ) : null}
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
          density === "icon" ? (
            <View key="recent" layout={{ gap: 8 }}>
              <Text
                fontSize={size("footnote")}
                fontWeight="medium"
                color={theme.muted}
                layout={{ paddingLeft: 4 }}
              >
                {labels.recentProjects}
              </Text>
              {renderIconGrid(recent)}
            </View>
          ) : (
            <GroupedSection key="recent" title={labels.recentProjects}>
              {recent.map(renderRow)}
            </GroupedSection>
          )
        ) : null}
        {earlier.length > 0 ? (
          density === "icon" ? (
            <View key="earlier" layout={{ gap: 8 }}>
              {needle === "" ? (
                <GroupedSection>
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
                  />
                </GroupedSection>
              ) : null}
              {earlierShown ? renderIconGrid(earlier) : null}
            </View>
          ) : (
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
          )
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
