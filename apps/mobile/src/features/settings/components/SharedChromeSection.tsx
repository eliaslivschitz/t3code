import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SharedChromeStatus } from "@t3tools/contracts/sharedChrome";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { previewEnvironment } from "../../../state/preview";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "./SettingsSection";

function statusText(gt: ReturnType<typeof useGT>, status: SharedChromeStatus | null): string {
  if (!status) return gt`Checking…`;
  if (status.linkedEnvironment) return gt`Linked`;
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
  if (status?.state === "error")
    return gt`Could not connect. Close the My Chrome window on the computer, then open it again.`;
  if (status?.manuallyDisconnected)
    return gt`Agents cannot use this window until you open it again. Your tabs stay open.`;
  return gt`A separate Chrome window on this computer for sites that need your accounts. Agents use it only when a page needs your sign-ins, also from environments linked to this one with full access.`;
}

export function SharedChromeSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const [busy, setBusy] = useState(false);
  const connect = useAtomCommand(previewEnvironment.sharedChromeConnect, { reportFailure: false });
  const disconnect = useAtomCommand(previewEnvironment.sharedChromeDisconnect, {
    reportFailure: false,
  });
  const query = useEnvironmentQuery(
    previewEnvironment.sharedChromeStatus({ environmentId, input: {} }),
  );
  const status = query.data;
  // Only Windows hosts with Chrome have this window. Agents on others can use it over a link.
  if (status && !status.chromeAvailable && !status.linkedEnvironment) return null;
  const connected = status?.state === "connected";

  const toggle = async () => {
    setBusy(true);
    const result = await (connected ? disconnect : connect)({ environmentId, input: {} });
    setBusy(false);
    query.refresh();
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      connected ? gt`Could not disconnect My Chrome` : gt`Could not open My Chrome`,
      error instanceof Error ? error.message : undefined,
    );
  };

  return (
    <SettingsSection title={gt`My Chrome`}>
      <View className="flex-row items-center justify-between gap-3 px-4 py-3">
        <View className="flex-1 gap-0.5">
          <AppText textRole="body" className="text-foreground">
            {statusText(gt, status)}
          </AppText>
          <AppText textRole="caption" className="text-foreground-muted">
            {statusDescription(gt, status)}
          </AppText>
        </View>
        {!status?.linkedEnvironment && (
          <Button
            size="compact"
            tone={connected ? "danger" : "secondary"}
            label={connected ? gt`Disconnect` : gt`Open`}
            disabled={!canOperate || busy || status === null}
            onPress={() => void toggle()}
          />
        )}
      </View>
    </SettingsSection>
  );
}
