import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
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
import { AuthWhatsAppReadScope, AuthWhatsAppSendScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenWaGatewayStatus, WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import * as Clipboard from "expo-clipboard";
import { mSource as m, useGT } from "gt-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { Image, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { loopbackUrlForDevice } from "../browser/browserTabs";
import { subscribeAppActive } from "../../lib/appState";
import { useNowMinuteMs } from "../../lib/clock";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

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

function useConnectionHint() {
  const gt = useGT();
  return (status: OpenWaGatewayStatus, connection: OpenWaConnection): string | null => {
    switch (connection) {
      case "unconfigured":
        return gt`Place openwa.json beside this server's settings.json to connect WhatsApp.`;
      case "invalid":
        return gt`openwa.json could not be read, or its API URL or key file is not usable.`;
      case "unreachable":
        return status.binding?.keepsGatewayRunning
          ? gt`If the gateway process is down, the server runs its start command. If it answers with errors, check the dashboard.`
          : gt`Start OpenWA on the host, or add a startCommand to openwa.json.`;
      case "missingSession":
        return gt`OpenWA has no session ${{ id: status.binding?.sessionId ?? "?" }}. Create it in the dashboard, or fix sessionId in openwa.json.`;
      case "forbidden":
        return gt`OpenWA refused the client key. Check its key file and the key's permissions.`;
      case "wrongAccount":
        return gt`The session is linked to ${{ phone: `\u2068${status.session?.phone ?? "?"}\u2069` }}, not ${{ expected: `\u2068${status.binding?.phone ?? "?"}\u2069` }}. Unlink it in WhatsApp on that phone, or change the phone in openwa.json.`;
      case "actionRequired":
        return (
          status.session?.lastError ??
          gt`OpenWA needs a step only its dashboard offers. Open it below.`
        );
      case "needsLink":
        return gt`WhatsApp unlinked this session. Link it again from your phone.`;
      default:
        return status.session?.lastError ?? null;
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
        return thrownErrorMessage(error, m) || gt`Something went wrong.`;
      default:
        return gt`OpenWA did not complete the request. Check the dashboard for details.`;
    }
  };
}

function Row(props: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
  readonly first?: boolean;
  /** Numbers, IDs and paths, which a right-to-left layout would otherwise reorder. */
  readonly ltr?: boolean;
}) {
  return (
    <View className={`gap-0.5 px-4 py-3 ${props.first ? "" : "border-t border-border-subtle"}`}>
      <Text className="text-xs text-foreground-muted">{props.label}</Text>
      <Text
        selectable
        className={props.mono ? "font-mono text-xs text-foreground" : "text-sm text-foreground"}
        style={props.ltr || props.mono ? { writingDirection: "ltr" } : undefined}
      >
        {props.value}
      </Text>
    </View>
  );
}

function Separated(props: { readonly children: ReactNode }) {
  return <View className="border-t border-border-subtle">{props.children}</View>;
}

function PairingSection(props: {
  readonly environmentId: EnvironmentId;
  readonly account: WhatsAppAccount;
  readonly active: boolean;
}) {
  const { environmentId, account } = props;
  const phone = `\u2068${account.phone}\u2069`;
  const gt = useGT();
  const qr = useEnvironmentQuery(
    props.active
      ? serverEnvironment.whatsappGatewayPairingQr({ environmentId, input: account })
      : null,
  );
  const requestCode = useAtomCommand(serverEnvironment.whatsappGatewayPairingCode, {
    reportFailure: false,
  });
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [copied, setCopied] = useState(false);
  const failureText = useFailureText();

  const getCode = async () => {
    setRequesting(true);
    setError(null);
    const result = await requestCode({ environmentId, input: account });
    setRequesting(false);
    if (result._tag === "Success") {
      setCode(result.value);
      setCopied(false);
      return;
    }
    if (!isAtomCommandInterrupted(result)) setError(failureText(squashAtomCommandFailure(result)));
  };

  const codeAction = (
    <ListActionRow
      label={code ? gt`Get a new code` : gt`Get pairing code`}
      loading={requesting}
      onPress={() => void getCode()}
    />
  );

  return (
    <>
      <SettingsSection
        title={gt`Link with phone number`}
        footer={gt`On this phone, open WhatsApp → Settings → Linked devices → Link a device, then tap Link with phone number instead and enter the code. It is for ${{ phone }}.`}
      >
        {code ? (
          <View className="flex-row items-center justify-between gap-3 px-4 py-3">
            <Text
              selectable
              className="font-mono text-2xl tracking-widest text-foreground"
              style={{ writingDirection: "ltr" }}
            >
              {code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}
            </Text>
            <Button
              size="compact"
              label={copied ? gt`Copied` : gt`Copy`}
              onPress={() => void Clipboard.setStringAsync(code).then(() => setCopied(true))}
            />
          </View>
        ) : null}
        {error ? (
          <View className="border-t border-border-subtle px-4 py-3">
            <Text className="text-xs text-danger-foreground">{error}</Text>
          </View>
        ) : null}
        {code || error ? <Separated>{codeAction}</Separated> : codeAction}
      </SettingsSection>
      <SettingsSection
        title={gt`Scan from another phone`}
        footer={gt`In WhatsApp on that phone, open Settings → Linked devices → Link a device and scan. The code refreshes on its own.`}
      >
        <View className="items-center px-4 py-4">
          {qr.data?.qrCode ? (
            <View className="rounded-xl bg-white p-2">
              <Image
                source={{ uri: qr.data.qrCode }}
                accessibilityLabel={gt`WhatsApp pairing QR code`}
                style={{ width: 224, height: 224 }}
              />
            </View>
          ) : (
            <Text className="text-xs text-foreground-muted">
              {qr.failure !== null
                ? failureText(qr.failure)
                : (qr.error ?? gt`Waiting for a QR code…`)}
            </Text>
          )}
        </View>
      </SettingsSection>
    </>
  );
}

function EnvironmentOpenWaSections(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const connectionLabel = useConnectionLabel();
  const connectionHint = useConnectionHint();
  // A hidden screen under the dashboard must not keep polling every environment.
  const focused = useIsFocused();
  const nowMs = useNowMinuteMs();
  const canRead = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
  const readDenied = useEnvironmentScopeDenied(environmentId, AuthWhatsAppReadScope);
  const canSend = useEnvironmentScope(environmentId, AuthWhatsAppSendScope);
  const canManage = useAtomValue(
    serverEnvironment.whatsappGatewayStart.permissionAtom(environmentId),
  );
  const status = useEnvironmentQuery(
    canRead && focused
      ? serverEnvironment.whatsappGatewayStatus({ environmentId, input: {} })
      : null,
  );
  const { refresh: refreshStatus } = status;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- WhatsApp pairing completes in another app.
  useEffect(() => {
    if (canRead && focused) return subscribeAppActive(refreshStatus);
  }, [canRead, focused, refreshStatus]);
  const start = useAtomCommand(serverEnvironment.whatsappGatewayStart, { reportFailure: false });
  const failureText = useFailureText();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const data = status.data;
  const connection = data ? openWaConnection(data) : null;
  const account = data ? openWaAccount(data) : null;
  const manageReason = gt`Needs the Read WhatsApp and Manage providers permissions on this environment.`;

  if (!canRead) {
    return (
      <SettingsSection title={props.environmentLabel}>
        <View className="gap-1 px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            {readDenied ? gt`WhatsApp access is required.` : gt`Loading OpenWA…`}
          </Text>
          {readDenied ? (
            <Text className="text-xs text-foreground-muted">
              {gt`On the host, create a new pairing link with Read WhatsApp in Sharing & access, then pair this client again.`}
            </Text>
          ) : null}
        </View>
      </SettingsSection>
    );
  }
  if (data === null || connection === null) {
    return (
      <SettingsSection title={props.environmentLabel}>
        <View className="gap-1 px-4 py-3">
          <Text className="text-sm text-foreground">
            {status.error ? gt`Could not load OpenWA` : gt`Loading OpenWA…`}
          </Text>
          {status.error ? (
            <Text className="text-xs text-danger-foreground">{status.error}</Text>
          ) : null}
        </View>
        {status.error ? (
          <Separated>
            <ListActionRow
              label={gt`Retry`}
              loading={status.isPending}
              onPress={() => status.refresh()}
            />
          </Separated>
        ) : null}
      </SettingsSection>
    );
  }

  const binding = data.binding;
  const session = data.session;
  const hint = connectionHint(data, connection);
  const who = session
    ? // Isolates keep a Hebrew push name from reordering the phone number around it.
      [session.pushName, session.phone ?? binding?.phone]
        .filter(Boolean)
        .map((part) => `\u2068${part}\u2069`)
        .join(" · ")
    : null;
  const lastActive = session?.lastActive
    ? formatRelativeTimeLabel(session.lastActive, m, nowMs)
    : "";

  return (
    <>
      <SettingsSection title={props.environmentLabel}>
        <View className="gap-1 px-4 py-3">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-sm text-foreground">{gt`Status`}</Text>
            <Text
              className={
                connection === "connected"
                  ? "text-sm font-t3-medium text-success-foreground"
                  : connection === "needsLink" || connection === "starting"
                    ? "text-sm font-t3-medium text-warning-foreground"
                    : "text-sm font-t3-medium text-danger-foreground"
              }
            >
              {connectionLabel(connection)}
            </Text>
          </View>
          {who ? <Text className="text-xs text-foreground-muted">{who}</Text> : null}
          {lastActive ? (
            <Text className="text-xs text-foreground-muted">{gt`Last active ${{ when: lastActive }}`}</Text>
          ) : null}
          {hint ? <Text className="text-xs text-foreground-muted">{hint}</Text> : null}
          {status.error ? (
            <Text className="text-xs text-danger-foreground">
              {gt`Could not refresh. Showing the last answer. ${{ error: status.error }}`}
            </Text>
          ) : null}
          {startError ? <Text className="text-xs text-danger-foreground">{startError}</Text> : null}
        </View>
        {openWaCanStart(connection) && account ? (
          <Separated>
            <ListActionRow
              label={gt`Start session`}
              description={canManage ? undefined : manageReason}
              loading={starting}
              disabled={!canManage}
              onPress={() => {
                setStarting(true);
                setStartError(null);
                void start({ environmentId, input: account }).then((result) => {
                  setStarting(false);
                  status.refresh();
                  if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
                    setStartError(failureText(squashAtomCommandFailure(result)));
                });
              }}
            />
          </Separated>
        ) : null}
        <Separated>
          <ListActionRow
            label={status.isPending ? gt`Refreshing…` : gt`Refresh`}
            disabled={status.isPending}
            onPress={() => status.refresh()}
          />
        </Separated>
      </SettingsSection>

      {connection === "needsLink" && account ? (
        canManage ? (
          // Keyed so a code shown for one account never stays up for another.
          <PairingSection
            key={`${account.sessionId}:${account.phone}`}
            environmentId={environmentId}
            account={account}
            active={focused}
          />
        ) : (
          <SettingsSection title={gt`Link WhatsApp`}>
            <View className="px-4 py-3">
              <Text className="text-sm text-foreground-muted">{manageReason}</Text>
            </View>
          </SettingsSection>
        )
      ) : null}

      <SettingsSection
        title={gt`Configuration`}
        footer={gt`Edit openwa.json on the host to change these. The server rereads it on every request.`}
      >
        {binding ? (
          <>
            <Row first label={gt`Account`} value={binding.phone} ltr />
            <Row label={gt`Session`} value={binding.sessionId} mono />
            <Row label={gt`Gateway API`} value={binding.apiUrl} mono />
            <Row
              label={gt`Keep gateway running`}
              value={binding.keepsGatewayRunning ? gt`On` : gt`Off`}
            />
            <Row
              label={gt`Agent key`}
              value={
                binding.agentKey === "file"
                  ? gt`From a key file`
                  : binding.agentKey === "inline"
                    ? gt`Inline in openwa.json`
                    : gt`None`
              }
            />
            <Row
              label={gt`Client key`}
              value={
                binding.clientKey === "file" ? gt`Its own key file` : gt`Same as the agent key`
              }
            />
            <Row
              label={gt`Agent access`}
              value={
                binding.agentAccess === "allThreads"
                  ? gt`All agent threads, including scheduled ones`
                  : binding.agentAccess === "listedThreads"
                    ? gt`${{ count: binding.agentThreadCount }} listed threads`
                    : gt`Off`
              }
            />
          </>
        ) : null}
        <Row first={binding === null} label={gt`Configuration file`} value={data.configPath} mono />
        <Row
          label={gt`This client`}
          value={[
            gt`Read`,
            canSend ? gt`Send` : gt`No send`,
            canManage ? gt`Link and start` : gt`No linking`,
          ].join(" · ")}
        />
      </SettingsSection>

      {binding?.dashboardUrl && account ? (
        <DashboardSection
          environmentId={environmentId}
          url={binding.dashboardUrl}
          account={account}
        />
      ) : null}
    </>
  );
}

function DashboardSection(props: {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly account: WhatsAppAccount;
}) {
  const { environmentId, url, account } = props;
  const gt = useGT();
  const navigation = useNavigation();
  // A loopback gateway is reached through the host's preview tunnel, which takes terminal access.
  const loopback = loopbackUrlForDevice(url);
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const canOpen = useAtomValue(
    serverEnvironment.whatsappGatewayDashboard.permissionAtom(environmentId),
  );
  const dashboard = useAtomCommand(serverEnvironment.whatsappGatewayDashboard, {
    reportFailure: false,
  });
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unavailable = !canOpen
    ? gt`Needs the Read WhatsApp, Send WhatsApp, Manage providers and Use terminals permissions on this environment.`
    : loopback && tunnelOff
      ? gt`This environment does not share its localhost. Turn on the preview tunnel on the host.`
      : null;
  const openDashboard = async () => {
    setOpening(true);
    setError(null);
    const result = await dashboard({ environmentId, input: account });
    setOpening(false);
    if (result._tag === "Success") {
      navigation.navigate("ThreadLocalPreview", { environmentId, url: result.value.url });
    } else if (!isAtomCommandInterrupted(result)) {
      setError(gt`Could not open the OpenWA dashboard`);
    }
  };
  return (
    <SettingsSection
      title={gt`OpenWA dashboard`}
      footer={gt`OpenWA's console for the linked session.`}
    >
      <ListActionRow
        icon="safari"
        label={gt`Open dashboard`}
        description={unavailable ?? error ?? undefined}
        disabled={unavailable !== null}
        loading={opening}
        onPress={() => void openDashboard()}
      />
    </SettingsSection>
  );
}

export function SettingsOpenWaRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();

  return (
    <SettingsScreen title="OpenWA" menus={[environmentMenu]}>
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            {gt`Connect an environment to manage WhatsApp.`}
          </Text>
        ) : (
          selectedTargets.map((target) => (
            <EnvironmentOpenWaSections
              key={target.environmentId}
              environmentId={target.environmentId}
              environmentLabel={target.label}
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
