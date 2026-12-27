import { useAtomValue } from "@effect/atom-react";
import {
  getCloneDirectoryName,
  projectSubdirectory,
} from "@t3tools/client-runtime/operations/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { environmentWorkingThreadCounts } from "@t3tools/client-runtime/state/thread-inbox";
import { readRefExists } from "@t3tools/client-runtime/state/vcs";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  repositoryGroupingKeyOf,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import { projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import type { DetailRoutes } from "../../routes.ts";
import { composerDraftsAtom } from "../../state/composerDrafts.ts";
import { environmentCatalog, environmentPresentations } from "../../state/environments.ts";
import { type NewChatDraft, newChatDraftAtom, updateNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { steadyNavigationThreadShellsAtom } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../home/ThreadListRow.tsx";
import { MachineLoad } from "../projects/FleetStrip.tsx";
import {
  ConnectionDiagnosisDetails,
  reconnectEnvironment,
  setEnvironmentPinned,
} from "../settings/EnvironmentRows.tsx";
import {
  connectionDiagnosis,
  connectionState,
  environmentStatusText,
  phaseColor,
} from "../settings/environmentStatus.ts";
import { useNewChatContext } from "./newChatContext.ts";

type MissingProjectInfo = {
  readonly remoteUrl: string;
  readonly repositoryTitle: string;
  readonly subdirectory: string;
  readonly prompt: string;
};

function workspaceFolderName(workspaceRoot: string): string | null {
  return /^(?:[a-zA-Z]:)?[/\\]*$/.test(workspaceRoot)
    ? null
    : (workspaceRoot.split(/[/\\]/).filter(Boolean).at(-1) ?? null);
}

function findMatchingProject(
  allProjects: ReadonlyArray<EnvironmentProject>,
  environmentId: EnvironmentId,
  selectedProject: EnvironmentProject,
): EnvironmentProject | undefined {
  const selectedKey = selectedProject.repositoryIdentity
    ? repositoryGroupingKeyOf(selectedProject.repositoryIdentity)
    : null;
  const selectedBasename = workspaceFolderName(selectedProject.workspaceRoot);
  return allProjects.find((project) => {
    if (project.environmentId !== environmentId) return false;
    const projectKey = project.repositoryIdentity
      ? repositoryGroupingKeyOf(project.repositoryIdentity)
      : null;
    if (selectedKey !== null && projectKey !== null) {
      return projectKey === selectedKey;
    }
    return (
      (selectedBasename !== null && workspaceFolderName(project.workspaceRoot) === selectedBasename) ||
      project.title === selectedProject.title
    );
  });
}

function EnvironmentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly pinned: boolean;
  readonly selected: boolean;
  readonly workingCount: number;
  readonly live: boolean;
  readonly missingProject?: MissingProjectInfo | undefined;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [expanded, setExpanded] = useState(false);
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  const state = connectionState(useAtomValue(environmentCatalog.stateAtom(props.environmentId)));
  const diagnosis = connectionDiagnosis(presentation, state, m);
  const canWriteSourceControl = useEnvironmentScope(
    props.environmentId,
    AuthSourceControlWriteScope,
  );
  const canCreateProject = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const connection = presentation?.connection;
  const connected = connection?.phase === "connected";
  const status =
    diagnosis?.headline ??
    (connection === undefined
      ? m(msg("Offline"))
      : // An unsupported client's error is its explanation; other errors show in the details.
        environmentStatusText(
          connection.phase === "unsupported" ? connection : { ...connection, error: null },
          m,
        ));
  const activeLabel =
    connected && props.workingCount > 0
      ? projectCountLabels(m).activeNow(props.workingCount)
      : null;
  const missing = props.missingProject;
  const hasRemote = missing !== undefined && missing.remoteUrl !== "";
  const canClone =
    missing !== undefined && hasRemote && connected && canWriteSourceControl && canCreateProject;
  const canAdd = missing !== undefined && !hasRemote && connected && canCreateProject;
  const canSetupMissing = canClone || canAdd;
  const missingNote =
    missing === undefined
      ? null
      : !connected
        ? m(msg("Not on this machine"))
        : canClone
          ? m(msg("Not on this machine · Clone project here"))
          : canAdd
            ? m(msg("Not on this machine · Add project here"))
            : m(msg("Not on this machine · No permission to add projects"));
  const handlePress = () => {
    if (missing === undefined) {
      props.onPress();
      return;
    }
    if (canClone) {
      navigation.push("AddProjectDestination", {
        environmentId: props.environmentId,
        remoteUrl: missing.remoteUrl,
        repositoryTitle: missing.repositoryTitle,
        repositoryName: getCloneDirectoryName(missing.remoteUrl),
        subdirectory: missing.subdirectory,
        ...(missing.prompt ? { prompt: missing.prompt } : {}),
      });
    } else if (canAdd) {
      navigation.push("AddProject", { environmentId: props.environmentId });
    }
  };
  const canExpand = !connected || diagnosis !== null;
  const showExpanded = expanded && canExpand;
  return (
    <View>
      <View layout={{ flexDirection: "row", alignItems: "center" }}>
        <Pressable
          onPress={handlePress}
          disabled={missing !== undefined && !canSetupMissing}
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 11,
            minHeight: 64,
            paddingLeft: 14,
            paddingRight: 16,
            paddingTop: 12,
            paddingBottom: 12,
          }}
        >
          <Icon
            name={
              ENVIRONMENT_MACHINE_SYMBOLS[
                resolveEnvironmentMachineKind(presentation?.serverConfig ?? null)
              ]
            }
            size={20}
            color={theme.iconMuted}
          />
          <View layout={{ flex: 1, gap: 4 }}>
            <Text
              fontSize={16}
              fontWeight="medium"
              color={theme.foreground}
              numberOfLines={1}
              iosRenderer="label"
            >
              {props.title}
            </Text>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View
                layout={{ width: 6, height: 6 }}
                style={{
                  background: phaseColor(theme, connection?.phase ?? "offline"),
                  cornerRadius: 3,
                }}
              />
              <Text fontSize={12} color={theme.muted} numberOfLines={2} layout={{ flexShrink: 1 }}>
                {activeLabel ? `${status} · ${activeLabel}` : status}
              </Text>
            </View>
            {missingNote !== null ? (
              <Text
                fontSize={12}
                color={canSetupMissing ? theme.foreground : theme.muted}
                numberOfLines={2}
              >
                {missingNote}
              </Text>
            ) : null}
          </View>
          {missing === undefined ? (
            props.selected ? (
              <Icon name="checkmark" size={16} color={theme.foreground} />
            ) : null
          ) : canSetupMissing ? (
            <Icon name="plus" size={16} color={theme.foreground} />
          ) : null}
        </Pressable>
        <Pressable
          onPress={() => setEnvironmentPinned(props.environmentId, !props.pinned)}
          layout={{ width: 40, minHeight: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="pin" size={14} color={props.pinned ? theme.foreground : theme.iconMuted} />
        </Pressable>
        {canExpand ? (
          <Pressable
            onPress={() => setExpanded(!expanded)}
            layout={{ width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Icon
              name={showExpanded ? "chevron.up" : "chevron.down"}
              size={13}
              color={theme.iconMuted}
            />
          </Pressable>
        ) : null}
      </View>
      {connected ? (
        <Pressable
          onPress={handlePress}
          disabled={missing !== undefined && !canSetupMissing}
          layout={{ paddingLeft: 14, paddingRight: 16, paddingBottom: 12 }}
        >
          <MachineLoad
            environmentId={props.environmentId}
            pressure={presentation?.serverConfig?.hostPressure}
            live={props.live}
          />
        </Pressable>
      ) : null}
      {showExpanded ? (
        <View layout={{ gap: 12, paddingLeft: 16, paddingRight: 16, paddingBottom: 16 }}>
          {diagnosis === null ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {status}
            </Text>
          ) : (
            <ConnectionDiagnosisDetails hostLabel={props.title} diagnosis={diagnosis} />
          )}
          {state.retryAt && connection?.phase !== "away" ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(msg`Next reconnect at ${{ time: new Date(state.retryAt).toLocaleTimeString() }}`)}
            </Text>
          ) : null}
          {connected ? null : (
            <Button
              label={m(msg("Reconnect now"))}
              onPress={() => reconnectEnvironment(props.environmentId)}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}

function EnvironmentPicker(props: { readonly draft: NewChatDraft }) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const threads = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, focused);
  const working = environmentWorkingThreadCounts(threads);
  const { targets, allProjects, environmentId, project, isScratchDraft, workspaceMode } =
    useNewChatContext(props.draft);
  const draftPrompt = useAtomValue(
    composerDraftsAtom,
    (drafts) => drafts[`${props.draft.environmentId}:${props.draft.threadId}`]?.text.trim() ?? "",
  );
  const sourceProject = isScratchDraft ? null : project;
  const select = (chosen: EnvironmentId) => {
    if (chosen !== environmentId) {
      const match =
        sourceProject === null
          ? undefined
          : findMatchingProject(allProjects, chosen, sourceProject);
      // A base picked for a new worktree goes along; one the destination lacks falls back below.
      const base =
        match !== undefined && match.workspaceRoot !== "" && workspaceMode === "worktree"
          ? props.draft.baseBranch
          : null;
      updateNewChat({
        environmentId: chosen,
        projectId: match?.id ?? null,
        baseBranch: base,
        repositories: null,
      });
      if (match !== undefined && base !== null) {
        void readRefExists(appAtomRegistry, vcsEnvironment.readRefs, {
          environmentId: chosen,
          cwd: match.workspaceRoot,
          name: base,
        }).then((exists) => {
          const draft = appAtomRegistry.get(newChatDraftAtom);
          if (
            exists === false &&
            draft?.environmentId === chosen &&
            draft.projectId === match.id &&
            draft.baseBranch === base
          )
            updateNewChat({ baseBranch: null });
        });
      }
    }
    navigation.goBack();
  };
  const matchingTargets =
    sourceProject === null
      ? targets
      : targets.filter(
          (target) =>
            target.environmentId === environmentId ||
            findMatchingProject(allProjects, target.environmentId, sourceProject) !== undefined,
        );
  const missingTargets =
    sourceProject === null
      ? []
      : targets.filter(
          (target) =>
            target.environmentId !== environmentId &&
            findMatchingProject(allProjects, target.environmentId, sourceProject) === undefined,
        );
  const missingProjectInfo: MissingProjectInfo | undefined =
    sourceProject === null
      ? undefined
      : {
          remoteUrl: withoutRemoteUrlCredentials(
            sourceProject.repositoryIdentity?.origin?.remoteUrl ??
              sourceProject.repositoryIdentity?.locator.remoteUrl ??
              "",
          ),
          repositoryTitle: sourceProject.title,
          subdirectory: projectSubdirectory(
            sourceProject.repositoryIdentity?.rootPath,
            sourceProject.workspaceRoot,
          ),
          prompt: draftPrompt,
        };
  const pinnedTargets = matchingTargets.filter((target) => target.pinned);
  const otherTargets = matchingTargets.filter((target) => !target.pinned);
  const renderRows = (items: typeof targets, missingProject?: MissingProjectInfo) =>
    items.map((target) => (
      <EnvironmentRow
        key={target.environmentId}
        environmentId={target.environmentId}
        title={target.label}
        pinned={target.pinned}
        selected={target.environmentId === environmentId}
        workingCount={working.get(target.environmentId) ?? 0}
        live={focused}
        missingProject={missingProject}
        onPress={() => select(target.environmentId)}
      />
    ));
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("Environment")) }} />
      <ScrollPage paddingTop={16} paddingBottom={24} paddingHorizontal={16}>
        <View layout={{ gap: 20 }}>
          {pinnedTargets.length > 0 ? (
            <>
              <GroupedSection
                key="pinned"
                title={m(msg({ context: "section heading for pinned environments" })`Pinned`)}
              >
                {renderRows(pinnedTargets)}
              </GroupedSection>
              {otherTargets.length > 0 ? (
                <GroupedSection
                  key="other"
                  title={m(
                    msg({ context: "section heading for unpinned environments" })`Other environments`,
                  )}
                >
                  {renderRows(otherTargets)}
                </GroupedSection>
              ) : null}
            </>
          ) : (
            <GroupedSection key="environments">{renderRows(matchingTargets)}</GroupedSection>
          )}
          {missingTargets.length > 0 && sourceProject !== null ? (
            <GroupedSection
              key="missing"
              title={m(msg`Missing ${{ project: sourceProject.title }}`)}
            >
              {renderRows(missingTargets, missingProjectInfo)}
            </GroupedSection>
          ) : null}
        </View>
      </ScrollPage>
    </View>
  );
}

/** apps/mobile's NewTaskEnvironment picker: each enabled environment with its connection status. */
export function NewChatEnvironmentScreen() {
  const draft = useAtomValue(newChatDraftAtom);
  return draft === null ? null : <EnvironmentPicker draft={draft} />;
}
