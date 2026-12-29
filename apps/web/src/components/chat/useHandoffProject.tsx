import {
  handoffProjectSelection,
  type HandoffProjectPick,
} from "@t3tools/client-runtime/handoff-request";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadHandoffOption } from "@t3tools/contracts/rpc";
import { useGT } from "gt-react";
import { useState } from "react";

import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { useLogicalProjectEnvironments } from "~/hooks/useLogicalProjectEnvironments";
import { useProject, useProjects, useThreadWorkspace } from "~/state/entities";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  option?: ThreadHandoffOption,
  suggested?: ProjectId,
) {
  const gt = useGT();
  const workspace = useThreadWorkspace(threadRef);
  const source = useProject(
    workspace ? { environmentId: threadRef.environmentId, projectId: workspace.projectId } : null,
  );
  const projects = useProjects();
  const cloneTargets = useAddProjectTargets(source, useLogicalProjectEnvironments(source, false));
  const [picked, setPicked] = useState<HandoffProjectPick>();
  const { candidates, project, canAdd, adding } = handoffProjectSelection({
    source,
    projects,
    targetId: needsProject ? targetId : undefined,
    option,
    suggested,
    picked,
  });
  const add =
    needsProject &&
    canAdd &&
    source !== null &&
    cloneTargets.some((target) => target.environmentId === targetId) &&
    targetId !== undefined
      ? (onReady: (projectId: ProjectId) => void) =>
          openAddProjectToMachine({
            projectRef: { projectId: source.id, environmentId: source.environmentId },
            targetEnvironmentId: targetId,
            onReady: (target) => onReady(target.projectId),
          })
      : undefined;

  return {
    projectId: project?.id,
    clone: adding ? add : undefined,
    picker:
      needsProject && candidates.length > 0 ? (
        <>
          <Select
            value={project?.id ?? null}
            disabled={disabled}
            onValueChange={(projectId) => {
              if (projectId && targetId) setPicked({ environmentId: targetId, projectId });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Choose a project`}>
              <SelectValue>
                {adding ? gt`Add project` : (project?.title ?? gt`Choose a project`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {candidates.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  <bdi>{candidate.title}</bdi>
                  {candidate.workspaceRoot && (
                    <>
                      {" "}
                      · <bdi>{candidate.workspaceRoot}</bdi>
                    </>
                  )}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {add && !adding && targetId ? (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => setPicked({ environmentId: targetId, projectId: null })}
            >{gt`Add project`}</Button>
          ) : null}
        </>
      ) : null,
  };
}
