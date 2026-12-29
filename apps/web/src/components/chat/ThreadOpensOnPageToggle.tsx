import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useQuietThreadProjection, useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/** Reads and updates whether opening the thread lands on its thread page first. */
export function useThreadOpensOnPage(threadRef: ScopedThreadRef) {
  const shell = useThreadShell(threadRef);
  // A thread outside the shell list still opens on its page, so it needs the way back too.
  const detail = useQuietThreadProjection(shell === null ? threadRef : null)?.projection.thread;
  const thread = shell ?? detail ?? null;
  const supported =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities.threadOpensOnPage ===
    true;
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setOpensOnPage = useOrchestrationCommand(threadEnvironment.setOpensOnPage, {
    label: "set thread opens on page",
  });
  if (thread === null || !supported) return null;
  return {
    enabled: thread.opensOnPage === true,
    canOperate,
    setEnabled: (enabled: boolean) => {
      void setOpensOnPage({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, enabled },
      });
    },
  };
}
