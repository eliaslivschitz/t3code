import {
  handoffProjectSelection,
  type HandoffProjectPick,
} from "@t3tools/client-runtime/handoff-request";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  getCloneDirectoryName,
  projectSubdirectory,
} from "@t3tools/client-runtime/operations/projects";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadHandoffOption } from "@t3tools/contracts/rpc";
import { withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { NavigationRow } from "../../components/ui/NavigationRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useProject, useProjects, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "../settings/components/SettingsSection";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  option?: ThreadHandoffOption,
  suggested?: ProjectId,
  turnItemId?: TurnItemId,
) {
  const gt = useGT();
  const navigation = useNavigation();
  const thread = useThreadShell(threadRef);
  const source = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const projects = useProjects();
  const mayClone = useEnvironmentScope(targetId ?? null, AuthSourceControlWriteScope);
  const mayCreate = useEnvironmentScope(targetId ?? null, AuthOrchestrationOperateScope);
  const [expanded, setExpanded] = useState<EnvironmentId>();
  const [picked, setPicked] = useState<HandoffProjectPick>();
  const { candidates, project, canAdd, adding } = handoffProjectSelection({
    source,
    projects,
    targetId: needsProject ? targetId : undefined,
    option,
    suggested,
    picked,
  });
  const remoteUrl = withoutRemoteUrlCredentials(
    source?.repositoryIdentity?.origin?.remoteUrl ??
      source?.repositoryIdentity?.locator.remoteUrl ??
      "",
  );

  const offerAdd = needsProject && canAdd && mayClone && mayCreate && remoteUrl;
  return {
    projectId: project?.id,
    clone:
      adding && offerAdd && targetId
        ? () =>
            navigation.dispatch(
              StackActions.push("AddProjectDestination", {
                environmentId: targetId,
                remoteUrl,
                repositoryTitle: source?.title,
                repositoryName: getCloneDirectoryName(remoteUrl),
                subdirectory: source
                  ? projectSubdirectory(source.repositoryIdentity?.rootPath, source.workspaceRoot)
                  : "",
                handoff: { ...threadRef, turnItemId },
              }),
            )
        : undefined,
    picker:
      needsProject && candidates.length > 0 ? (
        <SettingsSection title={gt`Choose a project`}>
          {project && candidates.length > 1 && expanded !== targetId ? (
            <NavigationRow
              title={project.title}
              subtitle={project.workspaceRoot}
              disabled={disabled}
              onPress={() => setExpanded(targetId)}
            />
          ) : (
            <>
              {candidates.map((candidate, index) => (
                <ListChoiceRow
                  key={candidate.id}
                  label={candidate.title}
                  description={candidate.workspaceRoot}
                  selected={project?.id === candidate.id}
                  separated={index > 0}
                  disabled={disabled}
                  onPress={() => {
                    setExpanded(undefined);
                    if (targetId) setPicked({ environmentId: targetId, projectId: candidate.id });
                  }}
                />
              ))}
              {offerAdd && targetId ? (
                <ListChoiceRow
                  label={gt`Add project`}
                  separated
                  selected={adding}
                  disabled={disabled}
                  onPress={() => setPicked({ environmentId: targetId, projectId: null })}
                />
              ) : null}
            </>
          )}
        </SettingsSection>
      ) : null,
  };
}
