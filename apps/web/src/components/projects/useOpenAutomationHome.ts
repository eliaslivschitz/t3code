import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useRemoteOpenState } from "~/remoteOpen";
import { serverEnvironment } from "~/state/server";
import { shellEnvironment } from "~/state/shell";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

// desktop-only: opens a folder on this machine's file manager.
// Remote browsers and the Android WebView get `undefined`, so the row stays static text there.
export function useOpenAutomationHome(
  environmentId: EnvironmentId,
  home: string | null,
): (() => void) | undefined {
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, "open in editor");
  const remote = useRemoteOpenState(environmentId);
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const availableEditors =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.availableEditors ?? [];
  if (!home || remote.mode !== "local-exec" || !canOperateHost) return undefined;
  if (!availableEditors.includes("file-manager")) return undefined;
  return () => {
    void openInEditor({
      environmentId,
      input: { cwd: home, editor: "file-manager" },
    });
  };
}
