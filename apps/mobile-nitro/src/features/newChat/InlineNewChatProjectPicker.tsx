import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, part, plural } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  filterProjectScopes,
  PickerRow,
  selectionTarget,
  useListedProjectScopes,
} from "./NewChatProjectScreen.tsx";

function HeaderButton(props: {
  readonly icon: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
    >
      <Icon name={props.icon} size={16} color={theme.icon} />
    </Pressable>
  );
}

/**
 * The project picker nested in the new chat's hero area, so the navigation bar, workspace controls
 * and composer stay on screen. NewChatProjectScreen remains the standalone route.
 */
export function InlineNewChatProjectPicker(props: {
  readonly allProjects: ReadonlyArray<EnvironmentProject>;
  readonly environmentId: EnvironmentId | null;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly selectedProject: EnvironmentProject | null;
  readonly isScratchDraft: boolean;
  readonly scratchOffered: boolean;
  readonly scratchEnabled: boolean;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onSelectScratch: () => void;
  readonly onAddProject: (() => void) | null;
  readonly onClose: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const listed = useListedProjectScopes(props.allProjects);
  const visible = filterProjectScopes(listed, query);
  return (
    <View layout={{ flex: 1, alignSelf: "stretch", maxWidth: 640 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text
          fontSize={17}
          fontWeight="bold"
          color={theme.foreground}
          numberOfLines={1}
          iosRenderer="label"
          layout={{ flexShrink: 1 }}
        >
          {m(msg("Choose project"))}
        </Text>
        <View layout={{ flexDirection: "row", alignItems: "center" }}>
          {props.onAddProject === null ? null : (
            <HeaderButton icon="plus" onPress={props.onAddProject} />
          )}
          <HeaderButton icon="xmark" onPress={props.onClose} />
        </View>
      </View>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: 40,
          marginBottom: 8,
          paddingLeft: 14,
          paddingRight: 14,
        }}
        style={{ background: theme.inputBackground, cornerRadius: 20 }}
      >
        <Icon name="magnifyingglass" size={14} color={theme.muted} />
        <TextInput
          defaultValue={query}
          placeholder={m(msg("Search projects"))}
          onTextChanged={(change) => setQuery(change.text)}
          layout={{ flex: 1, height: 38 }}
        />
      </View>
      <ScrollPage gap={12} paddingBottom={16} safeArea={false}>
        {props.scratchOffered && listed.length > 0 ? (
          <GroupedSection key="scratch">
            <PickerRow
              leading={<Icon name="text.bubble" size={18} color={theme.iconMuted} />}
              title={m(msg("No project"))}
              subtitle={m(msg("Start a task without a project"))}
              disabled={!props.scratchEnabled}
              selected={props.isScratchDraft}
              onPress={props.onSelectScratch}
            />
          </GroupedSection>
        ) : null}
        {listed.length > 0 && visible.length === 0 ? (
          <View key="none" layout={{ alignItems: "center", gap: 8, padding: 24, paddingTop: 32 }}>
            <Text fontSize={18} fontWeight="bold" color={theme.foreground}>
              {m(msg("No matching projects"))}
            </Text>
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(msg("Try a different project name or workspace path."))}
            </Text>
          </View>
        ) : visible.length > 0 ? (
          <GroupedSection key="projects">
            {visible.map((scope) => {
              const project = selectionTarget(
                scope,
                props.environmentId,
                props.connectedEnvironmentIds,
              );
              return (
                <PickerRow
                  key={scope.key}
                  leading={
                    <ProjectFavicon
                      environmentId={scope.representative.environmentId}
                      projectTitle={scope.representative.title}
                      workspaceRoot={scope.representative.workspaceRoot}
                      faviconPath={scope.representative.faviconPath}
                      projectIcon={scope.representative.projectIcon}
                      size={20}
                    />
                  }
                  title={scope.title}
                  subtitle={
                    scope.projects.length > 1
                      ? m(
                          msg`${plural(
                            { count: scope.projects.length },
                            { other: part`${{ count: scope.projects.length }} workspaces` },
                          )}`,
                        )
                      : project.workspaceRoot
                  }
                  selected={
                    !props.isScratchDraft &&
                    scope.projects.some(
                      (member) =>
                        member.environmentId === props.selectedProject?.environmentId &&
                        member.id === props.selectedProject.id,
                    )
                  }
                  onPress={() => props.onSelectProject(project)}
                />
              );
            })}
          </GroupedSection>
        ) : null}
      </ScrollPage>
    </View>
  );
}
