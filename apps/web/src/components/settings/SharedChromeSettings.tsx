import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { SharedChromeStatus } from "@t3tools/contracts/sharedChrome";
import { useGT } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function statusLabel(gt: ReturnType<typeof useGT>, status: SharedChromeStatus | null): string {
  if (!status) return gt`Checking…`;
  if (status.linkedEnvironment) return gt`Linked`;
  if (!status.chromeAvailable) return gt`Unavailable`;
  switch (status.state) {
    case "connected":
      return gt`Connected`;
    case "connecting":
      return gt`Connecting…`;
    case "error":
      return gt`Error`;
    case "disconnected":
      return gt`Disconnected`;
  }
}

function statusDescription(
  gt: ReturnType<typeof useGT>,
  status: SharedChromeStatus | null,
): string {
  if (status?.linkedEnvironment)
    return gt`Agents here use My Chrome on ${{ name: status.linkedEnvironment }}. Open it and sign in on that computer.`;
  if (status && !status.chromeAvailable)
    return gt`Needs Google Chrome on Windows, on this computer or on one it is linked to with full access.`;
  if (status?.state === "error")
    return gt`Could not connect. Close the My Chrome window, then open it again.`;
  if (status?.manuallyDisconnected)
    return gt`Agents cannot use this window until you open it again. Your tabs stay open.`;
  return gt`A separate Chrome window for sites that need your accounts. Sign in there once. Agents use it only when a page needs your sign-ins, also from environments linked to this one with full access. Tests and searches stay in the built-in browser.`;
}

export function SharedChromeSettingsSection() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const canOperate = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const [busy, setBusy] = useState(false);
  const connect = useAtomCommand(previewEnvironment.sharedChromeConnect, { reportFailure: false });
  const disconnect = useAtomCommand(previewEnvironment.sharedChromeDisconnect, {
    reportFailure: false,
  });
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : previewEnvironment.sharedChromeStatus({ environmentId, input: {} }),
  );
  if (environmentId === null) return null;

  const status = query.data;
  const connected = status?.state === "connected";

  const toggle = async () => {
    setBusy(true);
    const result = await (connected ? disconnect : connect)({ environmentId, input: {} });
    setBusy(false);
    query.refresh();
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: connected ? gt`Could not disconnect My Chrome` : gt`Could not open My Chrome`,
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };

  return (
    <SettingsSection id="shared-chrome" title={gt`My Chrome`}>
      <SettingsRow
        serverScoped
        title={gt`Signed-in browser`}
        description={statusDescription(gt, status)}
        control={
          <div className="flex items-center gap-2">
            <Badge
              variant={connected ? "success" : status?.state === "error" ? "error" : "secondary"}
            >
              {statusLabel(gt, status)}
            </Badge>
            {!status?.linkedEnvironment && (
              <Button
                size="sm"
                variant={connected ? "destructive-outline" : "outline"}
                disabled={!canOperate || busy || !status?.chromeAvailable}
                onClick={() => void toggle()}
              >
                {connected ? gt`Disconnect` : gt`Open`}
              </Button>
            )}
          </div>
        }
      />
    </SettingsSection>
  );
}
