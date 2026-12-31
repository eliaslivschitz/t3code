import { useFocusEffect } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useCallback, useState } from "react";
import { Alert, AppState, Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import {
  ANDROID_COMMON_PERMISSIONS,
  dispatchAndroidBridge,
  findAndroidPermissionGroup,
  getAndroidAgentReads,
  getAndroidControlStatus,
  getAndroidPermissionGroupState,
  isAndroidControlAvailable,
  missingCommonAndroidPermissions,
  setAndroidAgentReads,
  type AndroidAgentReads,
  type AndroidControlStatusSummary,
} from "../../lib/native/android-control";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

interface RuntimeItem {
  readonly kind: "runtime";
  readonly icon: AppSymbolName;
  readonly label: string;
  /** Permission names that identify the Android group on any SDK level. */
  readonly anyOf: readonly string[];
}

interface SpecialItem {
  readonly kind: "special";
  readonly key: string;
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly description: string;
}

function runtime(icon: AppSymbolName, label: string, ...anyOf: string[]): RuntimeItem {
  return { kind: "runtime", icon, label, anyOf };
}

function special(
  key: string,
  icon: AppSymbolName,
  label: string,
  description: string,
): SpecialItem {
  return { kind: "special", key, icon, label, description };
}

const [NOTIFICATIONS, CAMERA, MICROPHONE] = ANDROID_COMMON_PERMISSIONS;
const FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";
const COARSE_LOCATION = "android.permission.ACCESS_COARSE_LOCATION";
const BACKGROUND_LOCATION = "android.permission.ACCESS_BACKGROUND_LOCATION";

const COMMON_ITEMS = [
  runtime("bell.badge", msg("App notifications"), NOTIFICATIONS),
  runtime("camera", msg("Camera"), CAMERA),
  runtime("mic", msg("Microphone"), MICROPHONE),
];

const ACCESSIBILITY = special(
  "accessibility",
  "eye",
  msg("Control this phone (Accessibility)"),
  msg("Read the screen, tap, swipe, type, and record recent actions."),
);
const NOTIFICATION_ACCESS = special(
  "notificationAccess",
  "bell.badge",
  msg("Read notifications"),
  msg("Read active notifications from other apps."),
);
const ALL_FILES = special(
  "allFiles",
  "folder",
  msg("Shared files & Downloads"),
  msg("Read, write, and receive files in shared storage and Downloads."),
);

const PERSONAL_ITEMS = [
  runtime("target", msg("Location"), FINE_LOCATION, COARSE_LOCATION),
  runtime("person.2", msg("Contacts"), "android.permission.READ_CONTACTS"),
  runtime("calendar.badge.clock", msg("Calendar"), "android.permission.READ_CALENDAR"),
  runtime(
    "photo",
    msg("Photos, videos & audio"),
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_EXTERNAL_STORAGE",
  ),
  runtime("text.bubble", msg("SMS (read-only)"), "android.permission.READ_SMS"),
  runtime("phone", msg("Call log"), "android.permission.READ_CALL_LOG"),
  runtime(
    "stethoscope",
    msg("Health & body sensors"),
    "android.permission.BODY_SENSORS",
    "android.permission.health.READ_HEART_RATE",
  ),
];

const MORE_ITEMS: ReadonlyArray<RuntimeItem | SpecialItem> = [
  runtime("target", msg("Location all the time"), BACKGROUND_LOCATION),
  runtime(
    "stethoscope",
    msg("Body sensors all the time"),
    "android.permission.BODY_SENSORS_BACKGROUND",
    "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND",
  ),
  runtime("iphone", msg("Phone"), "android.permission.CALL_PHONE"),
  runtime("wifi", msg("Nearby devices"), "android.permission.BLUETOOTH_CONNECT"),
  special(
    "writeSettings",
    "gearshape",
    msg("Modify system settings"),
    msg("Change settings such as brightness."),
  ),
  special(
    "usageAccess",
    "chart.bar.xaxis",
    msg("Usage access"),
    msg("See which apps are in use and recent 30-day app usage."),
  ),
  special(
    "installApps",
    "tray.and.arrow.down",
    msg("Install unknown apps"),
    msg("Install pushed APK updates directly on this device."),
  ),
  special(
    "batteryUnrestricted",
    "bolt.circle",
    msg("Unrestricted battery"),
    msg("Keep the phone bridge responsive in the background."),
  ),
];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SettingsAndroidPermissionsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<AndroidControlStatusSummary | null>(null);
  const [agentReads, setAgentReads] = useState<AndroidAgentReads | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const refresh = useCallback(async () => {
    if (!isAndroidControlAvailable()) return;
    await Promise.all([getAndroidControlStatus(), getAndroidAgentReads()]).then(
      ([next, reads]) => {
        setStatus(next);
        setAgentReads(reads);
        setReadError(null);
      },
      (error: unknown) => setReadError(errorMessage(error)),
    );
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") void refresh();
      });
      return () => subscription.remove();
    }, [refresh]),
  );

  function openAppInfo() {
    void Linking.openSettings().catch((error: unknown) => {
      Alert.alert(gt`Action failed`, errorMessage(error));
    });
  }

  function changeAgentReads(kind: keyof AndroidAgentReads, on: boolean) {
    void setAndroidAgentReads(kind, on).then(setAgentReads, (error: unknown) => {
      Alert.alert(gt`Action failed`, errorMessage(error));
    });
  }

  async function request(key: string, method: string, params: Record<string, unknown>) {
    setBusyKey(key);
    const reply = await dispatchAndroidBridge(method, params);
    setBusyKey(null);
    if (!reply.ok) {
      Alert.alert(gt`Action failed`, reply.error ?? gt`Android did not complete the request.`);
    }
    await refresh();
  }

  function requestPermissions(key: string, permissions: readonly string[]) {
    void request(key, "requestPermissions", { permissions: [...permissions] });
  }

  function renderRuntime(item: RuntimeItem) {
    const key = item.anyOf[0]!;
    const group = findAndroidPermissionGroup(status, item.anyOf);
    // This Android version has no such permission.
    if (status !== null && group === undefined) return null;
    const state = group ? getAndroidPermissionGroupState(status, group) : "checking";
    const prerequisite =
      state === "needs-prerequisite" && group?.after
        ? findAndroidPermissionGroup(status, [group.after])
        : undefined;
    let detail: string;
    if (state === "checking") detail = gt`Checking…`;
    else if (state === "needs-prerequisite") {
      detail =
        key === BACKGROUND_LOCATION ? gt`Requires Location first` : gt`Requires body sensors first`;
    } else if (state === "off") detail = gt`Off`;
    else if (key === FINE_LOCATION) {
      detail = status?.permissions?.[FINE_LOCATION] ? gt`Precise` : gt`Approximate`;
    } else detail = state === "allowed" ? gt`Allowed` : gt`Limited`;
    return (
      <ListActionRow
        key={key}
        icon={item.icon}
        label={m(item.label)}
        description={group?.why}
        detail={detail}
        loading={busyKey === key}
        disabled={group === undefined || (state === "needs-prerequisite" && !prerequisite)}
        onPress={() => {
          if (state === "allowed") openAppInfo();
          else if (group) requestPermissions(key, (prerequisite ?? group).permissions);
        }}
      />
    );
  }

  function renderSpecial(item: SpecialItem) {
    const granted = status?.special?.[item.key];
    // This Android version has no such settings page.
    if (status !== null && granted === undefined) return null;
    return (
      <ListActionRow
        key={item.key}
        icon={item.icon}
        label={m(item.label)}
        description={m(item.description)}
        detail={status === null ? gt`Checking…` : granted ? gt`Allowed` : gt`Off`}
        loading={busyKey === item.key}
        disabled={status === null}
        onPress={() => {
          // Android opens no page for access it already granted.
          if (granted) openAppInfo();
          else void request(item.key, "requestSpecial", { name: item.key });
        }}
      />
    );
  }

  function renderRestrictedHelp(item: SpecialItem) {
    if (status?.special?.[item.key] !== false) return null;
    return (
      <ListActionRow
        icon="exclamationmark.shield"
        label={gt`Open App info (Allow restricted settings)`}
        description={gt`If the setting is greyed out for this sideloaded app, open App info → ⋮ → Allow restricted settings, then try again.`}
        onPress={openAppInfo}
      />
    );
  }

  const missingCommon = missingCommonAndroidPermissions(status);

  return (
    <SettingsScreen title={gt`Permissions & privacy`}>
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
              {gt`Could not read Android permissions: ${{ error: readError }}`}
            </Text>
          </View>
        ) : null}

        <SettingsSection
          title={gt`Common features`}
          footer={gt`Tap an allowed permission to manage it. If Android shows no prompt, change it in App info.`}
        >
          {COMMON_ITEMS.map(renderRuntime)}
          {missingCommon.length > 0 ? (
            <ListActionRow
              icon="checkmark.circle"
              label={gt`Allow common permissions`}
              loading={busyKey === "common"}
              onPress={() => requestPermissions("common", missingCommon)}
            />
          ) : null}
        </SettingsSection>

        <SettingsSection
          title={gt`Agent phone control`}
          footer={gt`Taps, typing, opening apps or links, and calls first show an approval card on screen, with 45 seconds to answer. Control ends after 2 minutes without activity or when you press Stop. Reading the screen, recent non-password typing, files, and notifications needs no approval card and follows the permissions here.`}
        >
          {renderSpecial(ACCESSIBILITY)}
          {renderRestrictedHelp(ACCESSIBILITY)}
          {renderSpecial(NOTIFICATION_ACCESS)}
          {renderRestrictedHelp(NOTIFICATION_ACCESS)}
          {renderSpecial(ALL_FILES)}
        </SettingsSection>

        <SettingsSection
          title={gt`Personal data & health (optional)`}
          footer={gt`Background reads of this data are listed in Action history.`}
        >
          <SettingsRow icon="clock" label={gt`Action history`} target="SettingsAndroidHistory" />
          {PERSONAL_ITEMS.map(renderRuntime)}
        </SettingsSection>

        {agentReads ? (
          <SettingsSection
            title={gt`Messages and calls`}
            footer={gt`An agent can read them only when this is on and Android allows it above. Android allows both by itself for its default assistant. That never turns these on.`}
          >
            <SettingsSwitchRow
              icon="text.bubble"
              label={gt`Let agents read messages`}
              value={agentReads.messages}
              onValueChange={(on) => changeAgentReads("messages", on)}
            />
            <SettingsSwitchRow
              icon="phone"
              label={gt`Let agents read the call log`}
              value={agentReads.calls}
              onValueChange={(on) => changeAgentReads("calls", on)}
            />
          </SettingsSection>
        ) : null}

        <SettingsSection>
          <ListActionRow
            icon={expanded ? "chevron.up" : "chevron.down"}
            label={gt`More Android access`}
            detail={expanded ? gt`Hide` : gt`Show`}
            onPress={() => setExpanded((value) => !value)}
          />
          {expanded ? (
            <>
              {MORE_ITEMS.map((item) =>
                item.kind === "runtime" ? renderRuntime(item) : renderSpecial(item),
              )}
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
