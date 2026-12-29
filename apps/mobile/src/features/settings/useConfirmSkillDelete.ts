import { isTrashedSkill } from "@t3tools/client-runtime/skill-library";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { SkillRow } from "@t3tools/client-runtime/skill-library";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { RegistryContext } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { skillFolder } from "./settings-skills.logic";

/** Asks before deleting a skill's folder, then deletes it and reports a server refusal. */
export function useConfirmSkillDelete() {
  const gt = useGT();
  const messages = useMessages();
  const registry = use(RegistryContext);
  const deleteSkill = useAtomCommand(serverEnvironment.skillDelete, {
    reportFailure: false,
    reportDefect: false,
  });

  return (input: {
    readonly environmentId: EnvironmentId;
    readonly skill: Pick<SkillRow, "name" | "path">;
    readonly onDeleted?: () => void;
  }) => {
    const { environmentId, skill, onDeleted } = input;
    const restore = isTrashedSkill(skill.path);
    Dialog.confirm({
      title: restore ? gt`Restore disabled?` : gt`Delete ${{ name: skill.name }}?`,
      message: restore
        ? gt`The skill will stay disabled.`
        : gt`Move ${{ folder: skillFolder(skill.path) }} to Trash for all providers that share it. You can restore it here.`,
      confirmText: restore ? gt`Restore` : gt`Move to Trash`,
      destructive: !restore,
      onConfirm: () => {
        void deleteSkill({ environmentId, input: { path: skill.path } }).then((result) => {
          if (result._tag === "Success") {
            registry.refresh(serverEnvironment.skillList({ environmentId, input: {} }));
            return onDeleted?.();
          }
          if (isAtomCommandInterrupted(result)) return;
          const failure = squashAtomCommandFailure(result);
          Dialog.alert(
            gt`Could not move ${{ name: skill.name }}`,
            failure instanceof Error
              ? (errorDisplayMessage(failure, messages) ?? failure.message)
              : undefined,
          );
        });
      },
    });
  };
}
