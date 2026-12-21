import { useAtomValue } from "@effect/atom-react";
import {
  AuthPreviewOperateScope,
  type ApiPendingApproval,
  type SharedChromeStatus,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const idleSharedChromeStatusAtom = Atom.make(AsyncResult.initial<SharedChromeStatus>());
const idlePendingApprovalsAtom = Atom.make(
  AsyncResult.initial<ReadonlyArray<ApiPendingApproval>>(),
);

function statusLabel(gt: ReturnType<typeof useGT>, status: SharedChromeStatus | null): string {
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

function errorLabel(
  gt: ReturnType<typeof useGT>,
  error: SharedChromeStatus["error"],
): string | undefined {
  switch (error) {
    case "chrome-not-found":
      return gt`Google Chrome was not found on this host.`;
    case "launch-failed":
      return gt`Could not launch the managed Chrome profile.`;
    case "connect-failed":
      return gt`Could not connect to the managed Chrome browser.`;
    case "invalid-origin":
      return gt`Enter a valid http(s) origin without a path or query.`;
    case "origin-not-approved":
      return gt`This origin is not approved.`;
    case "disconnected":
      return gt`Shared Chrome is disconnected.`;
    case "manually-disconnected":
      return gt`Shared Chrome was disconnected manually. Reconnect to use your signed-in browser.`;
    default:
      return undefined;
  }
}

export function SharedChromeSettingsSection() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const canOperate = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const [originDraft, setOriginDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const connect = useAtomCommand(previewEnvironment.sharedChromeConnect);
  const disconnect = useAtomCommand(previewEnvironment.sharedChromeDisconnect);
  const approveOrigin = useAtomCommand(previewEnvironment.sharedChromeApproveOrigin);
  const revokeOrigin = useAtomCommand(previewEnvironment.sharedChromeRevokeOrigin);
  const resolveApproval = useAtomCommand(previewEnvironment.sharedChromeResolveApproval);

  const statusResult = useAtomValue(
    environmentId === null
      ? idleSharedChromeStatusAtom
      : previewEnvironment.sharedChromeStatus({ environmentId, input: {} }),
  );
  const approvalsResult = useAtomValue(
    environmentId === null
      ? idlePendingApprovalsAtom
      : previewEnvironment.sharedChromePendingApprovals({ environmentId, input: {} }),
  );
  if (environmentId === null) return null;

  const status = AsyncResult.isSuccess(statusResult) ? statusResult.value : null;
  const pendingApprovals = AsyncResult.isSuccess(approvalsResult) ? approvalsResult.value : [];
  const connected = status?.state === "connected";
  const connecting = status?.state === "connecting";
  const errText = status ? errorLabel(gt, status.error) : undefined;

  const runAction = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: error instanceof Error ? error.message : gt`Shared Chrome action failed`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleConnection = () =>
    void runAction(() =>
      connected ? disconnect({ environmentId, input: {} }) : connect({ environmentId, input: {} }),
    );

  const handleApproveOrigin = () => {
    const trimmed = originDraft.trim();
    if (!trimmed) return;
    void runAction(async () => {
      await approveOrigin({ environmentId, input: { origin: trimmed } });
      setOriginDraft("");
    });
  };

  return (
    <SettingsSection id="shared-chrome" title={gt`Shared Chrome`}>
      <SettingsRow
        serverScoped
        title={gt`Managed Chrome profile`}
        description={
          errText ??
          (status?.manuallyDisconnected
            ? gt`Manually disconnected. Reconnect to use your signed-in browser; incognito stays isolated.`
            : status?.defaultOnHost
              ? gt`Default browser on this host. Incognito uses T3's built-in isolated browser. Disconnecting never closes your Chrome.`
              : gt`Uses one dedicated Chrome profile shared across agents. Disconnecting never closes your browser or tabs.`)
        }
        control={
          <div className="flex items-center gap-2">
            <Badge
              variant={connected ? "success" : status?.state === "error" ? "error" : "secondary"}
            >
              {statusLabel(gt, status)}
            </Badge>
            <Button
              size="sm"
              variant={connected ? "destructive-outline" : "outline"}
              disabled={!canOperate || busy || connecting}
              onClick={handleToggleConnection}
            >
              {connected ? gt`Disconnect` : gt`Connect`}
            </Button>
          </div>
        }
      />
      <SettingsRow
        serverScoped
        title={gt`Approved cookie origins`}
        description={gt`Only these origins may expose in-memory cookies to background tools.`}
        control={
          <div className="flex items-center gap-2">
            <Input
              value={originDraft}
              onChange={(event) => setOriginDraft(event.target.value)}
              placeholder="https://example.com"
              disabled={!canOperate || busy}
              aria-label={gt`Origin to approve`}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!canOperate || busy || originDraft.trim().length === 0}
              onClick={handleApproveOrigin}
            >
              {gt`Approve`}
            </Button>
          </div>
        }
      />
      {status && status.approvedOrigins.length > 0 ? (
        <div className="flex flex-col gap-1 px-4 pb-3">
          {status.approvedOrigins.map((origin) => (
            <div key={origin} className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate font-mono text-muted-foreground">{origin}</span>
              <Button
                size="xs"
                variant="ghost"
                disabled={!canOperate || busy}
                onClick={() =>
                  void runAction(() => revokeOrigin({ environmentId, input: { origin } }))
                }
              >
                {gt`Remove`}
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {pendingApprovals.length > 0 ? (
        <div className="flex flex-col gap-2 px-4 pb-3">
          {pendingApprovals.map((approval) => (
            <div
              key={approval.fingerprint}
              className="flex items-center justify-between gap-2 text-sm"
            >
              <span className="truncate font-mono text-muted-foreground">
                {approval.preview.method} {approval.preview.url}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canOperate || busy}
                  onClick={() =>
                    void runAction(() =>
                      resolveApproval({
                        environmentId,
                        input: { fingerprint: approval.fingerprint, approve: true },
                      }),
                    )
                  }
                >
                  {gt`Approve`}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canOperate || busy}
                  onClick={() =>
                    void runAction(() =>
                      resolveApproval({
                        environmentId,
                        input: { fingerprint: approval.fingerprint, approve: false },
                      }),
                    )
                  }
                >
                  {gt`Deny`}
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </SettingsSection>
  );
}
