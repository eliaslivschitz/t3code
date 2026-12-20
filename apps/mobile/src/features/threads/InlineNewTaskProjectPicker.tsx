import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useCallback, useRef, useState } from "react";
import { Platform, View, type TextInputInstance } from "react-native";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import { useWorkspaceState } from "../../state/workspace";
import { useIncomingShare } from "../sharing/IncomingShareProvider";
import { useNewTaskFlow } from "./new-task-flow-provider";
import {
  filterProjectScopes,
  getProjectScopeSelectionTarget,
  resolveNewTaskScratchOption,
} from "./new-task-project-selection";

/**
 * The New Thread project picker, nested inside the draft's chat area so the header, workspace
 * controls and composer stay on screen. NewTaskRouteScreen remains the standalone route.
 */
export function InlineNewTaskProjectPicker(props: {
  readonly incomingShareId?: string;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const searchInputRef = useRef<TextInputInstance>(null);
  const [searchText, setSearchText] = useState("");
  const { projectScopes, selectedEnvironmentId, selectedProject, isScratchDraft } =
    useNewTaskFlow();
  const { state: catalogState } = useWorkspaceState();
  const { getShare, releaseShareReservation } = useIncomingShare();
  const incomingShare = props.incomingShareId ? getShare(props.incomingShareId) : null;
  const serverConfigs = useServerConfigs();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const connectedEnvironmentIds = new Set(
    connectedEnvironments
      .filter((environment) => environment.connectionState === "connected")
      .map((environment) => environment.environmentId),
  );
  const environmentLabels = new Map(
    connectedEnvironments.map((environment) => [
      environment.environmentId,
      environment.environmentLabel,
    ]),
  );
  const listScopes = pickableProjectGroups(projectScopes).filter(
    (scope) =>
      !scope.projects.every((project) =>
        isScratchProject(project, serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot),
      ),
  );
  const rows = filterProjectScopes(listScopes, searchText).map((scope) => ({
    scope,
    project: getProjectScopeSelectionTarget(scope, selectedEnvironmentId, connectedEnvironmentIds),
  }));
  const scratchOption = resolveNewTaskScratchOption({
    environments: connectedEnvironments,
    serverConfigs,
    selectedEnvironmentId,
  });
  const canStartScratch = scratchOption?.ready === true;
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const pendingScratchRef = useRef<AbortController | null>(null);
  const cancelPendingScratch = useCallback(() => {
    pendingScratchRef.current?.abort();
    pendingScratchRef.current = null;
  }, []);
  useFocusEffect(useCallback(() => cancelPendingScratch, [cancelPendingScratch]));

  async function selectProject(project: EnvironmentProject, signal?: AbortSignal): Promise<void> {
    const destination = incomingShare?.destination;
    if (
      incomingShare &&
      destination &&
      (destination.environmentId !== project.environmentId || destination.projectId !== project.id)
    ) {
      try {
        await releaseShareReservation(incomingShare.id, destination);
      } catch (error) {
        if (signal?.aborted) return;
        Dialog.alert(
          gt`Could not change project`,
          errorDisplayMessage(error, m) ?? gt`The shared content reservation could not be updated.`,
        );
        return;
      }
      if (signal?.aborted) return;
    }
    props.onSelectProject(project);
    props.onClose();
  }

  function chooseProject(project: EnvironmentProject): void {
    cancelPendingScratch();
    void Haptics.selectionAsync().catch(() => undefined);
    void selectProject(project);
  }

  async function startScratch(): Promise<void> {
    if (!canStartScratch || !scratchOption || pendingScratchRef.current) return;
    const request = new AbortController();
    pendingScratchRef.current = request;
    void Haptics.selectionAsync().catch(() => undefined);
    const result = await openScratch({ environmentId: scratchOption.environmentId, input: {} });
    if (request.signal.aborted) return;
    if (result._tag === "Failure") {
      pendingScratchRef.current = null;
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not start without a project`,
          errorDisplayMessage(error, m) ??
            gt`The folder for threads without a project could not be created.`,
        );
      }
      return;
    }
    await selectProject(result.value, request.signal);
    if (pendingScratchRef.current === request) pendingScratchRef.current = null;
  }

  return (
    <View collapsable={false} className="w-full flex-1 self-center px-4" style={{ maxWidth: 640 }}>
      <View className="flex-row items-center justify-between gap-2 pt-2">
        <Text textRole="headline" className="min-w-0 shrink font-t3-medium text-foreground">
          <T>Choose project</T>
        </Text>
        <View className="flex-row items-center">
          {catalogState.hasReadyEnvironment ? (
            <IconButton
              accessibilityLabel={gt`Add project`}
              icon="plus"
              onPress={() => {
                props.onClose();
                navigation.dispatch(StackActions.push("AddProject"));
              }}
            />
          ) : null}
          <IconButton accessibilityLabel={gt`Close`} icon="xmark" onPress={props.onClose} />
        </View>
      </View>
      <View className="flex-row pb-2">
        <SearchField
          autoFocus={false}
          inputRef={searchInputRef}
          accessibilityLabel={gt`Search projects`}
          clearAccessibilityLabel={gt`Clear search`}
          placeholder={gt`Search projects`}
          value={searchText}
          onChangeText={setSearchText}
        />
      </View>
      <ScrollView
        className="flex-1"
        style={{ flex: 1 }}
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ gap: 12, paddingBottom: 24 }}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {scratchOption !== null && listScopes.length > 0 ? (
          <ListSection>
            <ListChoiceRow
              label={gt`No project`}
              description={gt`Start a task without a project`}
              disabled={!canStartScratch}
              selected={isScratchDraft}
              leading={
                <SymbolView name="text.bubble" size={22} tintColorClassName="accent-icon-muted" />
              }
              onPress={() => void startScratch()}
            />
          </ListSection>
        ) : null}
        {rows.length > 0 ? (
          <ListSection>
            {rows.map(({ scope, project }, index) => (
              <ListChoiceRow
                key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
                label={scope.title}
                description={`${environmentLabels.get(project.environmentId) ?? project.environmentId} · ${project.workspaceRoot}`}
                separated={index > 0}
                selected={
                  !isScratchDraft &&
                  scope.projects.some(
                    (member) =>
                      member.environmentId === selectedProject?.environmentId &&
                      member.id === selectedProject.id,
                  )
                }
                leading={
                  <ProjectFavicon
                    environmentId={project.environmentId}
                    projectTitle={project.title}
                    workspaceRoot={project.workspaceRoot}
                    faviconPath={project.faviconPath}
                    projectIcon={project.projectIcon}
                    size={22}
                  />
                }
                onPress={() => chooseProject(project)}
              />
            ))}
          </ListSection>
        ) : listScopes.length > 0 ? (
          <View className="items-center gap-2 px-6 py-8">
            <Text className="text-center text-lg font-t3-bold text-foreground">
              <T>No matching projects</T>
            </Text>
            <Text className="text-center text-sm leading-normal text-foreground-muted">
              <T>Try a different project name or workspace path.</T>
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
