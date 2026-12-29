import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type OpenWaConnection,
  openWaAccount,
  openWaCanStart,
  openWaConnection,
  openWaFailureReason,
} from "@t3tools/client-runtime/openwa-gateway";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthWhatsAppReadScope,
  AuthWhatsAppSendScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenWaGatewayStatus, WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import { mSource, T, useGT } from "gt-react";
import { useState } from "react";

import { openUrlInPreview } from "../../browser/openFileInPreview";
import { usePreviewAvailable } from "../../browser/previewRuntime";
import { useStartBrowserThread } from "../../browser/useStartBrowserThread";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useScratchProject } from "../../hooks/useScratchProject";
import { usePrimaryEnvironment } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsInertControl, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function OpenWaSettings() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? gt`Reconnect ${{ label: scope.label }} to manage its WhatsApp connection.`
          : gt`Connect an environment to manage its WhatsApp connection.`}
      </p>
    );
  }
  return (
    <OpenWaSettingsBody key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function useConnectionLabel() {
  const gt = useGT();
  return (connection: OpenWaConnection): string => {
    switch (connection) {
      case "unconfigured":
        return gt`Not set up`;
      case "invalid":
        return gt`Configuration error`;
      case "unreachable":
        return gt`Gateway not answering`;
      case "forbidden":
        return gt`Key rejected`;
      case "missingSession":
        return gt`Session not found`;
      case "connected":
        return gt`Connected`;
      case "wrongAccount":
        return gt`Different number linked`;
      case "needsLink":
        return gt`Waiting for link`;
      case "starting":
        return gt`Starting…`;
      case "stopped":
        return gt`Disconnected`;
      case "actionRequired":
        return gt`Needs attention`;
      case "failed":
        return gt({ context: "process state" })`Failed`;
    }
  };
}

/** A failed gateway command as one line a user can act on. */
function useFailureText() {
  const gt = useGT();
  return (error: unknown): string => {
    switch (openWaFailureReason(error)) {
      case "forbidden":
        return gt`OpenWA refused the client key for this action.`;
      case "unconfigured":
        return gt`openwa.json could not be read, or its API URL or key file is not usable.`;
      case "wrongAccount":
        return gt`openwa.json now names a different account. Refresh and try again.`;
      case null:
        return thrownErrorMessage(error, mSource) || gt`Something went wrong.`;
      default:
        return gt`OpenWA did not complete the request. Check the dashboard for details.`;
    }
  };
}

const connectionBadge = (connection: OpenWaConnection) =>
  connection === "connected"
    ? "success"
    : connection === "needsLink" || connection === "starting"
      ? "warning"
      : "error";

function OpenWaSettingsBody(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const gt = useGT();
  const setting = useSearchableSetting();
  const connectionLabel = useConnectionLabel();
  const canRead = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
  const readDenied = useEnvironmentScopeDenied(environmentId, AuthWhatsAppReadScope);
  const canSend = useEnvironmentScope(environmentId, AuthWhatsAppSendScope);
  const canManage = useAtomValue(
    serverEnvironment.whatsappGatewayStart.permissionAtom(environmentId),
  );
  const status = useEnvironmentQuery(
    canRead ? serverEnvironment.whatsappGatewayStatus({ environmentId, input: {} }) : null,
  );
  useLiveRefresh(status.refresh, { enabled: canRead, intervalMs: null });
  const start = useAtomCommand(serverEnvironment.whatsappGatewayStart, {
    label: "start whatsapp session",
    reportFailure: false,
  });
  const failureText = useFailureText();
  const [starting, setStarting] = useState(false);
  const data = status.data;
  const connection = data ? openWaConnection(data) : null;
  const account = data ? openWaAccount(data) : null;
  const manageReason = gt`Needs the Read WhatsApp and Manage providers permissions on this environment.`;

  const startSession = (expected: WhatsAppAccount) => {
    setStarting(true);
    void start({ environmentId, input: expected }).then((result) => {
      setStarting(false);
      status.refresh();
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
        toastManager.add({
          type: "error",
          title: gt`Could not start the session`,
          description: failureText(squashAtomCommandFailure(result)),
        });
    });
  };

  if (!canRead && !readDenied) {
    return (
      <SettingsSection {...setting("openwa-connection")}>
        <SettingsRow title={gt`Loading OpenWA…`} role="status" />
      </SettingsSection>
    );
  }
  if (!canRead) {
    return (
      <SettingsSection {...setting("openwa-connection")}>
        <SettingsRow
          title={gt`WhatsApp access is required.`}
          description={gt`On the host, create a new pairing link with Read WhatsApp in Sharing & access, then pair this client again.`}
        />
      </SettingsSection>
    );
  }

  return (
    <div className="grid gap-6">
      <SettingsSection
        {...setting("openwa-connection")}
        headerAction={
          <Button size="xs" variant="ghost" disabled={status.isPending} onClick={status.refresh}>
            {status.isPending ? <T>Refreshing…</T> : <T>Refresh</T>}
          </Button>
        }
      >
        {data === null || connection === null ? (
          status.error ? (
            <SettingsRow title={gt`Could not load OpenWA`} description={status.error} />
          ) : (
            <SettingsRow title={gt`Loading OpenWA…`} role="status" />
          )
        ) : (
          <>
            {status.error ? (
              <SettingsRow
                title={gt`Could not refresh`}
                description={gt`Showing the last answer. ${{ error: status.error }}`}
              />
            ) : null}
            <SettingsRow
              title={gt`Status`}
              description={<ConnectionDetails status={data} connection={connection} />}
              control={
                <div className="flex items-center gap-2">
                  <Badge variant={connectionBadge(connection)} size="sm">
                    {connectionLabel(connection)}
                  </Badge>
                  {openWaCanStart(connection) && account ? (
                    canManage ? (
                      <Button size="xs" disabled={starting} onClick={() => startSession(account)}>
                        {starting ? <T>Starting…</T> : <T>Start session</T>}
                      </Button>
                    ) : (
                      <SettingsInertControl reason={manageReason}>
                        <Button size="xs">
                          <T>Start session</T>
                        </Button>
                      </SettingsInertControl>
                    )
                  ) : null}
                </div>
              }
            />
            {connection === "needsLink" && account ? (
              canManage ? (
                // Keyed so a code shown for one account never stays up for another.
                <PairingPanel
                  key={`${account.sessionId}:${account.phone}`}
                  environmentId={environmentId}
                  account={account}
                />
              ) : (
                <SettingsRow title={gt`Link WhatsApp`} description={manageReason} />
              )
            ) : null}
          </>
        )}
      </SettingsSection>

      {data ? (
        <SettingsSection {...setting("openwa-binding")}>
          <BindingRows status={data} />
          <SettingsRow
            title={gt`This client`}
            description={gt`Permissions are set when pairing a client in Sharing & access on the host.`}
            control={
              <div className="flex flex-wrap justify-end gap-1">
                <Badge variant="success" size="sm">
                  <T>Read</T>
                </Badge>
                <Badge variant={canSend ? "success" : "secondary"} size="sm">
                  {canSend ? <T>Send</T> : <T>No send</T>}
                </Badge>
                <Badge variant={canManage ? "success" : "secondary"} size="sm">
                  {canManage ? <T>Link and start</T> : <T>No linking</T>}
                </Badge>
              </div>
            }
          />
        </SettingsSection>
      ) : null}

      {data?.binding?.dashboardUrl && account ? (
        <DashboardSection environmentId={environmentId} account={account} />
      ) : null}
    </div>
  );
}

function ConnectionDetails(props: {
  readonly status: OpenWaGatewayStatus;
  readonly connection: OpenWaConnection;
}) {
  const { status, connection } = props;
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const session = status.session;
  const lines: string[] = [];
  if (connection === "unconfigured")
    lines.push(gt`Place openwa.json beside this server's settings.json to connect WhatsApp.`);
  if (connection === "invalid")
    lines.push(gt`openwa.json could not be read, or its API URL or key file is not usable.`);
  if (connection === "unreachable")
    lines.push(
      status.binding?.keepsGatewayRunning
        ? gt`If the gateway process is down, the server runs its start command. If it answers with errors, check the dashboard.`
        : gt`Start OpenWA on the host, or add a startCommand to openwa.json.`,
    );
  if (connection === "missingSession")
    lines.push(
      gt`OpenWA has no session ${{ id: status.binding?.sessionId ?? "?" }}. Create it in the dashboard, or fix sessionId in openwa.json.`,
    );
  if (connection === "forbidden")
    lines.push(gt`OpenWA refused the client key. Check its key file and the key's permissions.`);
  if (connection === "wrongAccount")
    lines.push(
      gt`The session is linked to ${{ phone: `\u2068${session?.phone ?? "?"}\u2069` }}, not ${{ expected: `\u2068${status.binding?.phone ?? "?"}\u2069` }}. Unlink it in WhatsApp on that phone, or change the phone in openwa.json.`,
    );
  if (connection === "actionRequired" && !session?.lastError)
    lines.push(gt`OpenWA needs a step only its dashboard offers. Open it below.`);
  if (connection === "needsLink")
    lines.push(gt`WhatsApp unlinked this session. Link it again from your phone.`);
  if (session) {
    // Isolates keep a Hebrew push name from reordering the phone number around it.
    const phone = session.phone ?? status.binding?.phone ?? "";
    const who = [session.pushName, phone]
      .filter(Boolean)
      .map((part) => `\u2068${part}\u2069`)
      .join(" · ");
    if (who) lines.push(who);
    const when = session.lastActive
      ? formatRelativeTimeLabel(session.lastActive, mSource, nowMs)
      : "";
    if (when) lines.push(gt`Last active ${{ when }}`);
    if (session.lastError) lines.push(session.lastError);
  }
  return (
    <span className="grid gap-0.5">
      {lines.map((line, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- Lines can repeat; their order is fixed.
        <span key={index} className="wrap-anywhere">
          {line}
        </span>
      ))}
    </span>
  );
}

function PairingPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly account: WhatsAppAccount;
}) {
  const { environmentId, account } = props;
  const phone = `\u2068${account.phone}\u2069`;
  const gt = useGT();
  const qr = useEnvironmentQuery(
    serverEnvironment.whatsappGatewayPairingQr({ environmentId, input: account }),
  );
  const requestCode = useAtomCommand(serverEnvironment.whatsappGatewayPairingCode, {
    label: "request whatsapp pairing code",
    reportFailure: false,
  });
  const [code, setCode] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const failureText = useFailureText();
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const getCode = async () => {
    setRequesting(true);
    const result = await requestCode({ environmentId, input: account });
    setRequesting(false);
    if (result._tag === "Success") {
      setCode(result.value);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Could not get a pairing code`,
      description: failureText(squashAtomCommandFailure(result)),
    });
  };

  return (
    <div className="grid gap-4 px-3 py-4 sm:grid-cols-[auto_1fr] sm:px-4">
      <div
        className={`flex size-56 items-center justify-center rounded-lg p-2 ${qr.data?.qrCode ? "bg-white" : "bg-muted"}`}
      >
        {qr.data?.qrCode ? (
          <img
            src={qr.data.qrCode}
            alt={gt`WhatsApp pairing QR code`}
            className="size-full [image-rendering:pixelated]"
          />
        ) : (
          <span className="text-center text-xs text-muted-foreground">
            {qr.failure !== null
              ? failureText(qr.failure)
              : (qr.error ?? gt`Waiting for a QR code…`)}
          </span>
        )}
      </div>
      <div className="grid content-start gap-3 text-sm">
        <ol className="list-decimal space-y-1 ps-5 text-muted-foreground">
          <li>
            <T>On the phone, open WhatsApp → Settings → Linked devices.</T>
          </li>
          <li>
            <T>Tap Link a device and scan this code. It refreshes on its own.</T>
          </li>
        </ol>
        <div className="grid gap-2 border-t pt-3">
          <p className="text-muted-foreground">
            {gt`Scanning from this same phone? Tap Link with phone number instead in WhatsApp and enter a code for ${{ phone }}.`}
          </p>
          {code ? (
            <div className="flex items-center gap-2">
              <span className="font-mono text-2xl tracking-widest" dir="ltr">
                {code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}
              </span>
              <Button size="xs" variant="outline" onClick={() => copyToClipboard(code)}>
                {isCopied ? <T>Copied</T> : <T>Copy</T>}
              </Button>
            </div>
          ) : null}
          <div>
            <Button
              size="xs"
              variant="outline"
              disabled={requesting}
              onClick={() => void getCode()}
            >
              {requesting ? (
                <T>Requesting…</T>
              ) : code ? (
                <T>Get a new code</T>
              ) : (
                <T>Get pairing code</T>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function BindingRows(props: { readonly status: OpenWaGatewayStatus }) {
  const gt = useGT();
  const binding = props.status.binding;
  const configFile = (
    <span className="font-mono text-xs wrap-anywhere" dir="ltr">
      {props.status.configPath}
    </span>
  );
  if (binding === null) {
    return <SettingsRow title={gt`Configuration file`} description={configFile} />;
  }
  const agentKey =
    binding.agentKey === "file"
      ? gt`From a key file`
      : binding.agentKey === "inline"
        ? gt`Inline in openwa.json`
        : gt`None`;
  const agentAccess =
    binding.agentAccess === "allThreads"
      ? gt`All agent threads, including scheduled ones`
      : binding.agentAccess === "listedThreads"
        ? gt`${{ count: binding.agentThreadCount }} listed threads`
        : gt`Off`;
  return (
    <>
      <SettingsRow
        title={gt`Account`}
        description={
          <span className="grid gap-0.5" dir="ltr">
            <span>{binding.phone}</span>
            <span className="font-mono text-xs wrap-anywhere">{binding.sessionId}</span>
          </span>
        }
      />
      <SettingsRow
        title={gt`Gateway API`}
        description={
          <span className="font-mono text-xs wrap-anywhere" dir="ltr">
            {binding.apiUrl}
          </span>
        }
        control={
          <Badge variant={binding.keepsGatewayRunning ? "success" : "secondary"} size="sm">
            {binding.keepsGatewayRunning ? <T>Kept running</T> : <T>Not kept running</T>}
          </Badge>
        }
      />
      <SettingsRow
        title={gt`Keys`}
        description={
          <span className="grid gap-0.5">
            <span>{gt`Agent key: ${{ source: agentKey }}`}</span>
            <span>
              {binding.clientKey === "file"
                ? gt`Client key: its own key file`
                : gt`Client key: same as the agent key`}
            </span>
          </span>
        }
      />
      <SettingsRow title={gt`Agent access`} description={agentAccess} />
      <SettingsRow
        title={gt`Configuration file`}
        description={
          <span className="grid gap-0.5">
            {configFile}
            <span>{gt`Edit it on the host to change these. The server rereads it on every request.`}</span>
          </span>
        }
      />
    </>
  );
}

function DashboardSection(props: {
  readonly environmentId: EnvironmentId;
  readonly account: WhatsAppAccount;
}) {
  const { environmentId, account } = props;
  const gt = useGT();
  const setting = useSearchableSetting();
  const primaryEnvironment = usePrimaryEnvironment();
  const hasBrowser = usePreviewAvailable(environmentId);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  // The page opens in a scratch thread on this environment, which takes running tasks there.
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOpen = useAtomValue(
    serverEnvironment.whatsappGatewayDashboard.permissionAtom(environmentId),
  );
  const hasScratch = useScratchProject().scratchWorkspaceRootFor(environmentId) !== null;
  const startBrowserThread = useStartBrowserThread(primaryEnvironment?.environmentId ?? null);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const dashboard = useAtomCommand(serverEnvironment.whatsappGatewayDashboard, {
    reportFailure: false,
  });
  const [opening, setOpening] = useState(false);
  const failureTitle = gt`Could not open the OpenWA dashboard`;
  const unavailableReason = !hasBrowser
    ? gt`This client has no built-in browser.`
    : !canPreview || !canOperate
      ? gt`Needs the Control previews and Operate tasks permissions on this environment.`
      : !canOpen
        ? gt`Needs the Read WhatsApp, Send WhatsApp, Manage providers and Use terminals permissions on this environment.`
        : !hasScratch
          ? gt`This environment has no scratch folder to open pages in.`
          : null;

  const reportFailure = (description?: string) =>
    toastManager.add({ type: "error", title: failureTitle, description });
  const openDashboard = async () => {
    // The gateway is on the host's loopback, so its browser must run against that environment.
    const threadRef = await startBrowserThread(
      environmentId,
      failureTitle,
      () => reportFailure(),
      true,
    );
    if (threadRef === null) return;
    const session = await dashboard({ environmentId, input: account });
    if (session._tag === "Failure") {
      if (!isAtomCommandInterrupted(session)) reportFailure();
      return;
    }
    const result = await openUrlInPreview({ threadRef, url: session.value.url, openPreview });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      reportFailure(thrownErrorMessage(squashAtomCommandFailure(result), mSource) ?? undefined);
  };
  const open = () => {
    setOpening(true);
    void openDashboard().finally(() => setOpening(false));
  };

  const button = (
    <Button size="xs" variant="outline" disabled={opening} onClick={open}>
      {opening ? <T>Opening…</T> : <T>Open dashboard</T>}
    </Button>
  );
  return (
    <SettingsSection {...setting("openwa-dashboard")}>
      <SettingsRow
        title={gt`Dashboard`}
        description={gt`OpenWA's console for the linked session.`}
        control={
          unavailableReason === null ? (
            button
          ) : (
            <SettingsInertControl reason={unavailableReason}>{button}</SettingsInertControl>
          )
        }
      />
    </SettingsSection>
  );
}
