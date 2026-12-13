import { useFocusEffect } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useCallback, useState, useSyncExternalStore } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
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
  getAndroidControlStatus,
  getAndroidMailboxStatus,
  isAndroidControlAvailable,
  isAndroidUpdateMailboxAvailable,
  isThreadSyncControlAvailable,
  openAndroidControlScreen,
  openStagedAndroidUpdateInstaller,
  requestAndroidRole,
  runAndroidMailboxSelfTest,
  type AndroidControlStatusSummary,
  type AndroidMailboxStatusSummary,
} from "../../lib/native/android-control";
import { useEnvironments } from "../../state/environments";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

interface SpecialAccessDefinition {
  readonly key: string;
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly description: string;
}

const SPECIAL_ACCESS_ITEMS: readonly SpecialAccessDefinition[] = [
  {
    key: "accessibility",
    icon: "eye",
    label: msg("Accessibility service"),
    description: msg("Inspect UI trees, tap, swipe, type, and record recent actions"),
  },
  {
    key: "notificationAccess",
    icon: "bell.badge",
    label: msg("Notification access"),
    description: msg("Read, dismiss, and reply to incoming notifications"),
  },
  {
    key: "allFiles",
    icon: "folder",
    label: msg("All files access"),
    description: msg("Read, write, and receive files in shared storage and Downloads"),
  },
  {
    key: "installApps",
    icon: "tray.and.arrow.down",
    label: msg("Install unknown apps"),
    description: msg("Install pushed APK updates directly on this device"),
  },
  {
    key: "batteryUnrestricted",
    icon: "bolt.circle",
    label: msg("Unrestricted battery"),
    description: msg("Keep the T3 Connect bridge responsive in the background"),
  },
  {
    key: "writeSettings",
    icon: "gearshape",
    label: msg("Modify system settings"),
    description: msg("Adjust brightness and device preferences"),
  },
  {
    key: "usageAccess",
    icon: "chart.bar.xaxis",
    label: msg("Usage access"),
    description: msg("Detect which app is currently in the foreground"),
  },
  {
    key: "exactAlarms",
    icon: "alarm",
    label: msg("Alarms and reminders"),
    description: msg("Schedule exact timers and alarms"),
  },
];

function groupIcon(title: string): AppSymbolName {
  const lower = title.toLowerCase();
  if (lower.includes("notification")) return "bell.badge";
  if (lower.includes("camera")) return "camera";
  if (lower.includes("microphone")) return "mic";
  if (lower.includes("location")) return "target";
  if (lower.includes("contact")) return "person.2";
  if (lower.includes("calendar")) return "calendar.badge.clock";
  if (lower.includes("phone") || lower.includes("call")) return "iphone";
  if (lower.includes("sms")) return "text.bubble";
  if (lower.includes("nearby")) return "wifi";
  if (lower.includes("photo") || lower.includes("media")) return "photo";
  if (lower.includes("sensor") || lower.includes("activity")) return "chart.bar.xaxis";
  return "checkmark.circle";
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
  const m = useMessages();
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
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const mailboxSupported = isAndroidUpdateMailboxAvailable();
  const threadSyncAvailable = isThreadSyncControlAvailable();
  const [threadSyncEnabled, setThreadSyncEnabled] = useState(() =>
    threadSyncAvailable ? readBackgroundThreadSyncEnabled() : false,
  );

  const refreshStatus = useCallback(async () => {
    if (!available) return;
    await Promise.all([
      getAndroidControlStatus(),
      mailboxSupported ? getAndroidMailboxStatus().catch(() => null) : Promise.resolve(null),
    ])
      .then(([next, nextMailbox]) => {
        setStatus(next);
        if (nextMailbox) setMailboxStatus(nextMailbox);
      })
      .catch(() => {
        // Ignore transient native read failures; next focus refreshes.
      });
  }, [available, mailboxSupported]);

  useFocusEffect(
    useCallback(() => {
      if (threadSyncAvailable) setThreadSyncEnabled(readBackgroundThreadSyncEnabled());
      void refreshStatus();
    }, [refreshStatus, threadSyncAvailable]),
  );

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

  const capabilityCount = status?.bridge?.methods?.length ?? ANDROID_BRIDGE_CAPABILITIES.length;
  const deviceLabel = status?.phone?.deviceModel ?? bridge.deviceName;
  const bridgeDescription = bridge.identityUnavailable
    ? gt`The device ID is unavailable. The bridge will retry automatically.`
    : connectedNames.length > 0
      ? `${connectedNames.join(", ")} · ${deviceLabel} · ${capabilityCount} tools`
      : `${deviceLabel} · ${capabilityCount} tools ready`;

  const specialMap = status?.special ?? {};
  const specialItems = SPECIAL_ACCESS_ITEMS.filter(
    (item) => status?.special === undefined || Object.hasOwn(specialMap, item.key),
  );
  const specialAllowedCount = specialItems.filter((item) => Boolean(specialMap[item.key])).length;

  const groups = status?.groups ?? [];
  const perms = status?.permissions ?? {};
  const allowedGroupsCount = groups.filter((group) =>
    group.permissions.every((permission) => Boolean(perms[permission])),
  ).length;

  const homeHeld = Boolean(status?.roles?.home?.held);
  const webAppsCount = status?.phone?.webAppsCount;
  const webAppsDetail =
    webAppsCount === undefined
      ? undefined
      : webAppsCount === 1
        ? gt`1 web app`
        : gt`${{ count: webAppsCount }} web apps`;

  async function refreshAfterAction() {
    setBusyKey(null);
    await refreshStatus();
  }

  async function handleRequestSpecial(name: string) {
    setBusyKey(`special:${name}`);
    await dispatchAndroidBridge("requestSpecial", { name }).finally(refreshAfterAction);
  }

  async function handleRequestGroup(title: string, permissions: readonly string[]) {
    setBusyKey(`group:${title}`);
    await dispatchAndroidBridge("requestPermissions", { permissions: [...permissions] }).finally(
      refreshAfterAction,
    );
  }

  async function handleHomeRole() {
    setBusyKey("role:home");
    await requestAndroidRole("home").finally(refreshAfterAction);
  }

  async function handleToggleThreadSync() {
    const next = !threadSyncEnabled;
    setBusyKey("thread-sync");
    try {
      await setBackgroundThreadSyncEnabled(next);
    } catch {
      // The native side turns the preference back off when the service cannot start.
    }
    setThreadSyncEnabled(readBackgroundThreadSyncEnabled());
    setBusyKey(null);
  }

  async function handleToggleBackgroundUpdates() {
    const nextEnabled = !(mailboxStatus?.enabled ?? true);
    setBusyKey("mailbox:toggle");
    await setAndroidBridgeBackgroundUpdatesEnabled(nextEnabled).finally(refreshAfterAction);
  }

  async function handleRunMailboxSelfTest() {
    setBusyKey("mailbox:selftest");
    await runAndroidMailboxSelfTest(null)
      .then((result) => {
        if (result) setMailboxStatus(result);
      })
      .finally(() => setBusyKey(null));
  }

  async function handleOpenStagedInstaller(target: "plus" | "lite") {
    setBusyKey(`mailbox:install:${target}`);
    await openStagedAndroidUpdateInstaller(target).finally(refreshAfterAction);
  }

  const mailboxEnabled = mailboxStatus?.enabled ?? true;
  const mailboxRestricted =
    Boolean(mailboxStatus?.backgroundRestricted) ||
    mailboxStatus?.ignoringBatteryOptimizations === false ||
    mailboxStatus?.appStandbyBucketLabel === "rare" ||
    mailboxStatus?.appStandbyBucketLabel === "restricted";

  const mailboxSelfTestDetail =
    mailboxStatus?.nativePingOk === true
      ? gt`Passed`
      : mailboxStatus?.nativePingOk === false
        ? gt`Failed`
        : undefined;

  const mailboxSelfTestDescription =
    mailboxStatus?.nativePing?.error ??
    mailboxStatus?.selfTestError ??
    (mailboxStatus?.nativePingOk
      ? gt`Native DPoP auth verified · WorkManager ${{ workState: mailboxStatus.periodicWorkState }} · standby ${{ standbyBucket: mailboxStatus.appStandbyBucketLabel }}`
      : gt`Test native T3 Connect DPoP auth and WorkManager background sync without JS`);

  const mailboxStatusDescription = mailboxStatus
    ? gt`${{ count: mailboxStatus.enrolledCount }} enrolled · WorkManager ${{ workState: mailboxStatus.periodicWorkState }} · standby ${{ standbyBucket: mailboxStatus.appStandbyBucketLabel }}`
    : gt`Download signed APK and OTA updates in the background and resume after reconnect`;

  return (
    <SettingsScreen title={gt`Android integration`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        <SettingsSection
          title={gt`T3 Connect bridge`}
          footer={gt`Agents running on your connected T3 environments can inspect status, manage files, read notifications, and push APKs over this bridge.`}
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
            description={gt`Reset active phone bridge streams without restarting the app`}
            disabled={bridge.identityUnavailable}
            loading={bridge.reconnecting && bridge.connectedCount === 0}
            onPress={() => reconnectAndroidBridge()}
          />
        </SettingsSection>

        {threadSyncAvailable ? (
          <SettingsSection
            title={gt`Thread sync`}
            footer={gt`Android keeps a quiet notification while this is on and uses a little more battery. A force stop in system settings ends it until the next open. If the phone still drops the connection, allow unrestricted battery under Special access.`}
          >
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Keep threads in sync`}
              description={gt`Stay connected while the phone is locked or T3Code+ is closed, so opening it does not start over with a reconnect and a thread sync.`}
              detail={threadSyncEnabled ? gt`On` : gt`Off`}
              loading={busyKey === "thread-sync"}
              onPress={() => {
                void handleToggleThreadSync();
              }}
            />
          </SettingsSection>
        ) : null}

        {mailboxSupported ? (
          <SettingsSection
            title={gt`Background updates`}
            footer={gt`WorkManager runs best-effort under Android Doze. Force-stopping Plus requires reopening once, and APK installs always require your confirmation in Android.`}
          >
            <ListActionRow
              icon="arrow.down.circle"
              label={gt`Background update delivery`}
              description={mailboxStatusDescription}
              detail={mailboxEnabled ? gt`On` : gt`Off`}
              loading={busyKey === "mailbox:toggle"}
              onPress={() => {
                void handleToggleBackgroundUpdates();
              }}
            />
            {mailboxRestricted ? (
              <ListActionRow
                icon="bolt.circle"
                label={gt`Unrestricted battery recommended`}
                description={gt`Samsung Sleeping Apps or battery restrictions can pause WorkManager delivery`}
                detail={gt`Settings`}
                loading={busyKey === "special:batteryUnrestricted"}
                onPress={() => {
                  void handleRequestSpecial("batteryUnrestricted");
                }}
              />
            ) : null}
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
                    ? gt`Verified and ready. Notifications are off, so tap here to open the Android installer.`
                    : gt`Verified and ready (${{ version: staged.versionName ?? String(staged.versionCode) }}). Tap to review in Android installer.`
                }
                detail={gt`Install`}
                loading={busyKey === `mailbox:install:${staged.target}`}
                onPress={() => {
                  void handleOpenStagedInstaller(staged.target);
                }}
              />
            ))}
            <ListActionRow
              icon="checkmark.circle"
              label={gt`Run background update self-test`}
              description={mailboxSelfTestDescription}
              detail={mailboxSelfTestDetail}
              loading={busyKey === "mailbox:selftest"}
              onPress={() => {
                void handleRunMailboxSelfTest();
              }}
            />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={gt`Special access`}
          trailing={
            status?.special ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {`${specialAllowedCount}/${specialItems.length}`}
              </Text>
            ) : undefined
          }
          footer={gt`Tap any item to open its Android settings page. If a sideloaded setting is greyed out, open Android app info → ⋮ → Allow restricted settings.`}
        >
          {specialItems.map((item) => {
            const granted = Boolean(specialMap[item.key]);
            return (
              <ListActionRow
                key={item.key}
                icon={item.icon}
                label={m(item.label)}
                description={m(item.description)}
                detail={granted ? gt`Allowed` : gt`Off`}
                loading={busyKey === `special:${item.key}`}
                onPress={() => {
                  void handleRequestSpecial(item.key);
                }}
              />
            );
          })}
          <ListActionRow
            icon="info.circle"
            label={gt`Open Android app info`}
            description={gt`Allow restricted settings or manage app-level defaults`}
            onPress={() => {
              void Linking.openSettings();
            }}
          />
        </SettingsSection>

        <SettingsSection
          title={gt`Permissions`}
          trailing={
            groups.length > 0 ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {`${allowedGroupsCount}/${groups.length}`}
              </Text>
            ) : undefined
          }
          footer={gt`Tap any permission group to grant it individually, or use guided setup for all remaining prompts.`}
        >
          {groups.map((group) => {
            const granted = group.permissions.every((permission) => Boolean(perms[permission]));
            return (
              <ListActionRow
                key={group.title}
                icon={groupIcon(group.title)}
                label={group.title}
                description={group.why}
                detail={granted ? gt`Allowed` : gt`Off`}
                loading={busyKey === `group:${group.title}`}
                onPress={() => {
                  void handleRequestGroup(group.title, group.permissions);
                }}
              />
            );
          })}
          <ListActionRow
            icon="slider.horizontal.3"
            label={gt`Run guided permission setup`}
            description={gt`Step through all remaining runtime and special permissions`}
            onPress={() => openAndroidControlScreen("permissions")}
          />
        </SettingsSection>

        <SettingsSection
          title={gt`Launcher & apps`}
          footer={gt`Optional Android host surfaces built into T3Code+.`}
        >
          <ListActionRow
            icon="house"
            label={gt`Home role`}
            description={gt`Use T3Code+ as your Android launcher`}
            detail={homeHeld ? gt`On` : gt`Off`}
            loading={busyKey === "role:home"}
            onPress={() => {
              void handleHomeRole();
            }}
          />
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
      </ScrollView>
    </SettingsScreen>
  );
}
