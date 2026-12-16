import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LayoutTemplateIcon } from "lucide-react";

import { useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { showThreadOpeningView } from "./useOpenOnThreadPage";

/** Shows, on the page itself, whether opening the thread lands here, and switches it. */
export function ThreadOpensOnPageToggle(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const supported =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities.threadOpensOnPage ===
    true;
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setOpensOnPage = useOrchestrationCommand(threadEnvironment.setOpensOnPage, {
    label: "set thread opens on page",
  });
  if (shell === null || !supported) return null;
  const on = shell.opensOnPage === true;
  return (
    <Button
      size="sm"
      variant={on ? "secondary" : "ghost"}
      aria-pressed={on}
      disabled={!canOperate}
      onClick={() => {
        showThreadOpeningView(threadRef, !on);
        void setOpensOnPage({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, enabled: !on },
        });
      }}
    >
      <LayoutTemplateIcon />
      {gt`Open here first`}
    </Button>
  );
}
