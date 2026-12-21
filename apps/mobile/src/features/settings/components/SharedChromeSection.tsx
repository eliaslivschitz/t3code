import { useAtomValue } from "@effect/atom-react";
import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type SharedChromeStatus,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { previewEnvironment } from "../../../state/preview";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "./SettingsSection";

function statusText(gt: ReturnType<typeof useGT>, status: SharedChromeStatus | null): string {
  if (!status) return gt`Checking…`;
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

export function SharedChromeSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const [originDraft, setOriginDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const connect = useAtomCommand(previewEnvironment.sharedChromeConnect);
  const disconnect = useAtomCommand(previewEnvironment.sharedChromeDisconnect);
  const approveOrigin = useAtomCommand(previewEnvironment.sharedChromeApproveOrigin);
  const revokeOrigin = useAtomCommand(previewEnvironment.sharedChromeRevokeOrigin);
  const resolveApproval = useAtomCommand(previewEnvironment.sharedChromeResolveApproval);

  const statusResult = useAtomValue(
    previewEnvironment.sharedChromeStatus({ environmentId, input: {} }),
  );
  const approvalsResult = useAtomValue(
    previewEnvironment.sharedChromePendingApprovals({ environmentId, input: {} }),
  );
  const status = AsyncResult.isSuccess(statusResult) ? statusResult.value : null;
  const pendingApprovals = AsyncResult.isSuccess(approvalsResult) ? approvalsResult.value : [];
  const connected = status?.state === "connected";
  const connecting = status?.state === "connecting";

  const runAction = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title={gt`Shared Chrome`}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-1 gap-0.5">
            <AppText textRole="body" className="text-foreground">
              {statusText(gt, status)}
            </AppText>
            <AppText textRole="caption" className="text-foreground-muted">
              {status?.manuallyDisconnected
                ? gt`Manually disconnected. Reconnect to use your signed-in browser; incognito stays isolated.`
                : status?.defaultOnHost
                  ? gt`Default browser on this host. Incognito uses T3's built-in isolated browser.`
                  : gt`Disconnecting never closes your Chrome window or tabs.`}
            </AppText>
          </View>
          <Button
            size="compact"
            tone={connected ? "danger" : "secondary"}
            label={connected ? gt`Disconnect` : gt`Connect`}
            disabled={!canOperate || busy || connecting}
            onPress={() =>
              void runAction(() =>
                connected
                  ? disconnect({ environmentId, input: {} })
                  : connect({ environmentId, input: {} }),
              )
            }
          />
        </View>
        <View className="flex-row items-center gap-2">
          <TextInput
            value={originDraft}
            onChangeText={setOriginDraft}
            placeholder="https://example.com"
            autoCapitalize="none"
            autoCorrect={false}
            editable={canOperate && !busy}
            className="flex-1 rounded-xl bg-subtle px-3 py-2 text-foreground"
          />
          <Button
            size="compact"
            label={gt`Approve`}
            disabled={!canOperate || busy || originDraft.trim().length === 0}
            onPress={() => {
              const trimmed = originDraft.trim();
              if (!trimmed) return;
              void runAction(async () => {
                await approveOrigin({ environmentId, input: { origin: trimmed } });
                setOriginDraft("");
              });
            }}
          />
        </View>
        {status?.approvedOrigins.map((origin) => (
          <View key={origin} className="flex-row items-center justify-between gap-2">
            <AppText textRole="caption" className="flex-1 text-foreground-muted" numberOfLines={1}>
              {origin}
            </AppText>
            <Button
              size="compact"
              tone="text"
              label={gt`Remove`}
              disabled={!canOperate || busy}
              onPress={() =>
                void runAction(() => revokeOrigin({ environmentId, input: { origin } }))
              }
            />
          </View>
        ))}
        {pendingApprovals.map((approval) => (
          <View key={approval.fingerprint} className="gap-1.5 rounded-xl bg-subtle px-3 py-2">
            <AppText textRole="caption" className="text-foreground" numberOfLines={2}>
              {approval.preview.method} {approval.preview.url}
            </AppText>
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={gt`Approve`}
                disabled={!canOperate || busy}
                onPress={() =>
                  void runAction(() =>
                    resolveApproval({
                      environmentId,
                      input: { fingerprint: approval.fingerprint, approve: true },
                    }),
                  )
                }
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Deny`}
                disabled={!canOperate || busy}
                onPress={() =>
                  void runAction(() =>
                    resolveApproval({
                      environmentId,
                      input: { fingerprint: approval.fingerprint, approve: false },
                    }),
                  )
                }
              />
            </View>
          </View>
        ))}
      </View>
    </SettingsSection>
  );
}
