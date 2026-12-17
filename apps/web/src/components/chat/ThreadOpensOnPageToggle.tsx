import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";

import { useQuietThreadProjection, useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

/** Shows, on the page itself, whether opening the thread lands here, and switches it for next time. */
export function ThreadOpensOnPageToggle(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef } = props;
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
  const on = thread.opensOnPage === true;
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={on ? gt`Opens here first` : gt`Open here first`}
      side="bottom"
    >
      <Toggle
        variant="ghost"
        size="xs"
        pressed={on}
        onPressedChange={(enabled) =>
          void setOpensOnPage({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, enabled },
          })
        }
        aria-label={gt`Open here first`}
        disabled={!canOperate}
      >
        <HouseIcon />
      </Toggle>
    </SharedTooltipTrigger>
  );
}
