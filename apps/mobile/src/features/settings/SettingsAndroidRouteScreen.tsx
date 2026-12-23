import { useFocusEffect } from "@react-navigation/native";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { useGT } from "gt-react-native";
import { useCallback, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import {
  getAndroidBridgeSnapshot,
  reconnectAndroidBridge,
  setAndroidBridgeBackgroundUpdatesEnabled,
  subscribeAndroidBridgeState,
} from "../../connection/android-bridge";
import {
  readBackgroundThreadSyncEnabled,
  setBackgroundThreadSyncEnabled,
} from "../../connection/background-thread-sync";
import {
  ANDROID_BRIDGE_CAPABILITIES,
  dispatchAndroidBridge,
  drainAndroidUpdateMailboxNow,
  getAndroidControlConsentStatus,
  getAndroidControlStatus,
  getAndroidMailboxStatus,
  isAndroidControlAvailable,
  isAndroidUpdateMailboxAvailable,
  isThreadSyncControlAvailable,
  isThreadSyncHolding,
  missingCommonAndroidPermissions,
  openAndroidControlScreen,
  openStagedAndroidUpdateInstaller,
  requestAndroidRole,
  runAndroidMailboxSelfTest,
  setAndroidControlConsentPaused,
  stopAndroidControlConsent,
  type AndroidControlConsentStatus,
  type AndroidControlStatusSummary,
  type AndroidMailboxStatusSummary,
} from "../../lib/native/android-control";
import { useEnvironments } from "../../state/environments";
import { updateChanges } from "../updates/private-update-rules";
import { startUpdateNow } from "../updates/private-updates";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

// The service only counts as holding after its first pulses.
const THREAD_SYNC_SETTLE_MS = 6_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readThreadSync() {
  return { enabled: readBackgroundThreadSyncEnabled(), holding: isThreadSyncHolding() };
}

function StatusBadge({ granted }: { readonly granted: boolean }) {
  return (
    <SymbolView
      name={granted ? "checkmark.circle.fill" : "circle.dashed"}
      size={18}
      tintColorClassName={granted ? "accent-success-foreground" : "accent-icon"}
      type="monochrome"
      weight="regular"
    />
  );
}

export function SettingsAndroidRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const available = isAndroidControlAvailable();
  const { environments } = useEnvironments();
  const bridge = useSyncExternalStore(
    subscribeAndroidBridgeState,
    getAndroidBridgeSnapshot,
    getAndroidBridgeSnapshot,
  );
  const [status, setStatus] = useState<AndroidControlStatusSummary | null>(null);
  const [mailboxStatus, setMailboxStatus] = useState<AndroidMailboxStatusSummary | null>(null);
  const [consent, setConsent] = useState<AndroidControlConsentStatus | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const mailboxSupported = isAndroidUpdateMailboxAvailable();
  const threadSyncAvailable = isThreadSyncControlAvailable();
  const [threadSync, setThreadSync] = useState(readThreadSync);
  const [threadSyncStarting, setThreadSyncStarting] = useState(false);
  const { downloadedUpdate, isRestarting, isUpdatePending } = Updates.useUpdates();
  const waitingChanges = updateChanges(downloadedUpdate?.manifest, Constants.expoConfig?.version)
    .map((change) => change.subject)
    .join(" · ");

  const refresh = useCallback(async () => {
    if (!available) return;
    setThreadSync(readThreadSync());
    const failures = await Promise.all([
      getAndroidControlStatus().then(
        (next) => {
          setStatus(next);
          return null;
        },
        (error: unknown) => errorMessage(error),
      ),
      getAndroidControlConsentStatus().then(
        (next) => {
          setConsent(next);
          return null;
        },
        (error: unknown) => errorMessage(error),
      ),
      mailboxSupported
        ? getAndroidMailboxStatus().then(
            (next) => {
              if (next) setMailboxStatus(next);
              return null;
            },
            (error: unknown) => errorMessage(error),
          )
        : null,
    ]);
    setReadError(failures.find((failure) => failure !== null) ?? null);
  }, [available, mailboxSupported]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") void refresh();
      });
      return () => subscription.remove();
    }, [refresh]),
  );

  /** `action` resolves to what went wrong, or null. */
  async function runAction(key: string, action: () => Promise<string | null>) {
    setBusyKey(key);
    const failure = await action().catch(errorMessage);
    setBusyKey(null);
    if (failure !== null) Alert.alert(gt`Action failed`, failure);
    await refresh();
  }

  const incomplete = () => gt`Android did not complete the request.`;

  function openAppInfo() {
    void Linking.openSettings().catch((error: unknown) => {
      Alert.alert(gt`Action failed`, errorMessage(error));
    });
  }

  function handleBattery() {
    // Android opens no page for an exemption it already granted.
    if (status?.special?.batteryUnrestricted) {
      openAppInfo();
      return;
    }
    void runAction("battery", async () => {
      const reply = await dispatchAndroidBridge("requestSpecial", { name: "batteryUnrestricted" });
      return reply.ok ? null : (reply.error ?? incomplete());
    });
  }

  function handleToggleThreadSync(next: boolean) {
    setThreadSyncStarting(next);
    void runAction("thread-sync", async () => {
      await setBackgroundThreadSyncEnabled(next);
      if (next) {
        setTimeout(() => {
          setThreadSync(readThreadSync());
          setThreadSyncStarting(false);
        }, THREAD_SYNC_SETTLE_MS);
      }
      return null;
    });
  }

  const connectedNames = bridge.connectedEnvironmentIds.map((envId) => {
    const match = environments.find((env) => env.environmentId === envId);
    return match?.label ?? envId;
  });

  const bridgeValue = bridge.identityUnavailable
    ? gt`Device ID unavailable`
    : bridge.reconnecting && bridge.connectedCount === 0
      ? gt`Reconnecting…`
      : bridge.connectedCount === 0
        ? gt`Waiting for T3 Connect`
        : bridge.connectedCount === 1
          ? gt`1 environment live`
          : gt`${{ count: bridge.connectedCount }} environments live`;

  const deviceLabel = status?.phone?.deviceModel ?? bridge.deviceName;
  const bridgeDescription = bridge.identityUnavailable
    ? gt`The device ID is unavailable. The bridge will retry automatically.`
    : [connectedNames.join(", "), deviceLabel].filter(Boolean).join(" · ");

  const mailboxRestricted =
    Boolean(mailboxStatus?.backgroundRestricted) ||
    mailboxStatus?.ignoringBatteryOptimizations === false ||
    mailboxStatus?.appStandbyBucketLabel === "rare" ||
    mailboxStatus?.appStandbyBucketLabel === "restricted";
  const batteryRow =
    mailboxRestricted || status?.special?.batteryUnrestricted === false ? (
      <ListActionRow
        icon="bolt.circle"
        label={gt`Unrestricted battery recommended`}
        description={gt`Sleeping apps or battery restrictions can pause background delivery`}
        detail={gt`Settings`}
        loading={busyKey === "battery"}
        onPress={handleBattery}
      />
    ) : null;

  const commonSummary =
    status === null
      ? gt`Checking…`
      : missingCommonAndroidPermissions(status).length === 0
        ? gt`Common permissions allowed`
        : gt`Common permissions missing`;
  const accessibility = status?.special?.accessibility;
  const permissionsSummary =
    accessibility === undefined
      ? commonSummary
      : `${commonSummary} · ${accessibility ? gt`Accessibility on` : gt`Accessibility off`}`;

  const home = status?.roles?.home;
  const webAppsCount = status?.phone?.webAppsCount;
  const webAppsDetail =
    webAppsCount === undefined
      ? undefined
      : webAppsCount === 1
        ? gt`1 web app`
        : gt`${{ count: webAppsCount }} web apps`;

  const selfTestDetail =
    mailboxStatus?.nativePingOk === true
      ? gt`Passed`
      : mailboxStatus?.nativePingOk === false
        ? gt`Failed`
        : undefined;
  const selfTestDescription =
    mailboxStatus?.nativePing?.error ??
    mailboxStatus?.selfTestError ??
    (mailboxStatus?.nativePingOk
      ? gt`Native DPoP auth verified · WorkManager ${{ workState: mailboxStatus.periodicWorkState }} · standby ${{ standbyBucket: mailboxStatus.appStandbyBucketLabel }}`
      : gt`Test native T3 Connect DPoP auth and WorkManager background sync without JS`);
  const methodCount = status?.bridge?.methods?.length ?? ANDROID_BRIDGE_CAPABILITIES.length;

  return (
    <SettingsScreen title={gt`Android integration`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {readError !== null ? (
          <View className="px-2">
            <Text textRole="footnote" className="text-danger-foreground">
              {gt`Could not read Android status: ${{ error: readError }}`}
            </Text>
          </View>
        ) : null}

        {consent?.active ? (
          <SettingsSection title={gt`Agent controlling phone`}>
            <View className="bg-grouped-card">
              <ListRowLayout
                icon="exclamationmark.shield"
                label={consent.callerTitle ?? gt`T3 Agent`}
                description={[
                  consent.waitingAction
                    ? gt`Waiting: ${{ action: consent.waitingAction }}`
                    : consent.currentAction,
                  consent.reason,
                  consent.callerMeta,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                detail={consent.paused ? gt`Paused` : gt`Active`}
              />
            </View>
            <ListActionRow
              icon={consent.paused ? "play.fill" : "pause.fill"}
              label={consent.paused ? gt`Resume` : gt`Pause`}
              loading={busyKey === "consent:pause"}
              onPress={() => {
                void runAction("consent:pause", async () =>
                  (await setAndroidControlConsentPaused(!consent.paused)) ? null : incomplete(),
                );
              }}
            />
            <ListActionRow
              icon="stop.fill"
              label={gt`Stop agent control`}
              loading={busyKey === "consent:stop"}
              onPress={() => {
                void runAction("consent:stop", async () =>
                  (await stopAndroidControlConsent()) ? null : incomplete(),
                );
              }}
            />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={gt`This phone`}
          footer={gt`Agents on your connected T3 environments reach this phone over this bridge.`}
        >
          <View className="bg-grouped-card">
            <ListRowLayout
              icon="bolt.circle"
              label={gt`Bridge status`}
              description={bridgeDescription}
              detail={bridgeValue}
              accessory={<StatusBadge granted={bridge.connectedCount > 0} />}
            />
          </View>
          <ListActionRow
            icon="arrow.clockwise"
            label={gt`Reconnect bridge`}
            disabled={bridge.identityUnavailable}
            loading={bridge.reconnecting && bridge.connectedCount === 0}
            onPress={() => reconnectAndroidBridge()}
          />
        </SettingsSection>

        {mailboxSupported ? (
          <SettingsSection
            title={gt`Updates`}
            footer={gt`Background delivery is best-effort. APK installs always need your confirmation in Android.`}
          >
            {(mailboxStatus?.stagedApks ?? []).map((staged) => (
              <ListActionRow
                key={`${staged.target}:${staged.jobId}`}
                icon="tray.and.arrow.down"
                label={
                  staged.target === "lite"
                    ? gt`Install staged T3 Lite update`
                    : gt`Install staged T3Code+ update`
                }
                description={
                  staged.notificationsDisabled
                    ? gt`Version ${{ version: staged.versionName ?? String(staged.versionCode) }} is verified. Notifications are off, so tap here to open the Android installer.`
                    : gt`Version ${{ version: staged.versionName ?? String(staged.versionCode) }} is verified. Tap to review it in the Android installer.`
                }
                detail={gt`Install`}
                loading={busyKey === `install:${staged.target}`}
                onPress={() => {
                  void runAction(`install:${staged.target}`, async () =>
                    (await openStagedAndroidUpdateInstaller(staged.target))
                      ? null
                      : gt`Could not open the Android installer.`,
                  );
                }}
              />
            ))}
            {isUpdatePending ? (
              <ListActionRow
                icon="arrow.down.circle"
                label={gt`T3Code+ update ready`}
                description={waitingChanges || gt`Reload to apply the update.`}
                detail={gt({
                  context: "button, reloads the app to apply a downloaded update",
                })`Reload`}
                loading={busyKey === "update:start" || isRestarting}
                onPress={() => {
                  void runAction("update:start", async () => {
                    let failure: string | null = null;
                    await startUpdateNow({
                      onFailure: (message) => {
                        failure = message;
                      },
                    });
                    return failure;
                  });
                }}
              />
            ) : null}
            <SettingsSwitchRow
              icon="arrow.down.circle"
              label={gt`Background updates`}
              subtitle={
                mailboxStatus === null
                  ? gt`Checking…`
                  : gt`Download signed updates while the app is closed`
              }
              value={mailboxStatus?.enabled ?? false}
              disabled={mailboxStatus === null || busyKey === "mailbox:toggle"}
              onValueChange={(next) => {
                void runAction("mailbox:toggle", async () => {
                  await setAndroidBridgeBackgroundUpdatesEnabled(next);
                  return null;
                });
              }}
            />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Check for updates now`}
              loading={busyKey === "mailbox:drain"}
              onPress={() => {
                void runAction("mailbox:drain", async () =>
                  (await drainAndroidUpdateMailboxNow()) ? null : incomplete(),
                );
              }}
            />
            {threadSyncAvailable ? null : batteryRow}
          </SettingsSection>
        ) : null}

        {threadSyncAvailable ? (
          <SettingsSection
            title={gt`Background sync`}
            footer={gt`Android keeps a quiet notification while this is on and uses a little more battery. A force stop in system settings ends it until the next open.`}
          >
            <SettingsSwitchRow
              icon="arrow.triangle.2.circlepath"
              label={gt`Keep threads in sync`}
              subtitle={
                threadSync.enabled && !threadSync.holding && !threadSyncStarting
                  ? gt`The background service is not active right now. Turn this off and on, or check the battery settings.`
                  : gt`Stay connected while the phone is locked or T3Code+ is closed`
              }
              value={threadSync.enabled}
              disabled={busyKey === "thread-sync"}
              onValueChange={handleToggleThreadSync}
            />
            {batteryRow}
          </SettingsSection>
        ) : null}

        <SettingsSection title={gt`Permissions & privacy`}>
          <SettingsRow
            icon="exclamationmark.shield"
            label={gt`Permissions & privacy`}
            value={permissionsSummary}
            target="SettingsAndroidPermissions"
          />
        </SettingsSection>

        <SettingsSection title={gt`Launcher & apps`}>
          {status !== null && !home ? null : (
            <ListActionRow
              icon="house"
              label={gt`Home role`}
              description={gt`Use T3Code+ as your Android launcher`}
              detail={
                !home
                  ? gt`Checking…`
                  : !home.available
                    ? gt`Unavailable`
                    : home.held
                      ? gt`On`
                      : gt`Off`
              }
              disabled={!home?.available}
              loading={busyKey === "role:home"}
              onPress={() => {
                void runAction("role:home", async () =>
                  (await requestAndroidRole("home")) ? null : incomplete(),
                );
              }}
            />
          )}
          <ListActionRow
            icon="square.grid.2x2"
            label={gt`App drawer`}
            description={gt`Browse and launch installed Android apps`}
            onPress={() => openAndroidControlScreen("apps")}
          />
          <ListActionRow
            icon="globe"
            label={gt`Web apps`}
            description={gt`Manage pinned web apps and local pages`}
            detail={webAppsDetail}
            onPress={() => openAndroidControlScreen("webapps")}
          />
        </SettingsSection>

        <SettingsSection title={gt`Related settings`}>
          <SettingsRow icon="paintbrush" label={gt`Navigation style`} target="SettingsAppearance" />
          <SettingsRow icon="waveform" label={gt`Dictation & voice`} target="SettingsVoice" />
          <SettingsRow icon="bell.badge" label={gt`Notifications`} target="SettingsNotifications" />
        </SettingsSection>

        <SettingsSection>
          <ListActionRow
            icon={diagnosticsOpen ? "chevron.up" : "chevron.down"}
            label={gt`Diagnostics`}
            detail={diagnosticsOpen ? gt`Hide` : gt`Show`}
            onPress={() => setDiagnosticsOpen((value) => !value)}
          />
          {diagnosticsOpen ? (
            <>
              {mailboxSupported ? (
                <>
                  <ListActionRow
                    icon="checkmark.circle"
                    label={gt`Run background update self-test`}
                    description={selfTestDescription}
                    detail={selfTestDetail}
                    loading={busyKey === "mailbox:selftest"}
                    onPress={() => {
                      void runAction("mailbox:selftest", async () => {
                        const result = await runAndroidMailboxSelfTest(null);
                        if (!result) return incomplete();
                        setMailboxStatus(result);
                        return null;
                      });
                    }}
                  />
                  <View className="bg-grouped-card">
                    <ListRowLayout
                      icon="server.rack"
                      label={gt`Update enrollments`}
                      description={mailboxStatus?.lastSync?.lastError ?? undefined}
                      detail={
                        mailboxStatus === null ? gt`Checking…` : String(mailboxStatus.enrolledCount)
                      }
                    />
                  </View>
                </>
              ) : null}
              <View className="bg-grouped-card">
                <ListRowLayout
                  icon="wrench.and.screwdriver"
                  label={gt`Advertised bridge methods`}
                  detail={String(methodCount)}
                />
              </View>
              <ListActionRow
                icon="info.circle"
                label={gt`Open Android app info`}
                onPress={openAppInfo}
              />
            </>
          ) : null}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
