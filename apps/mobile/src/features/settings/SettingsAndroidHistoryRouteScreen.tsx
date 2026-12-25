import { useFocusEffect } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useCallback, useState } from "react";
import { Alert, AppState, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import {
  clearAndroidAccessHistory,
  getAndroidAccessHistory,
  isAndroidControlAvailable,
  type AndroidAccessHistoryEntry,
  type AndroidAccessHistoryKind,
} from "../../lib/native/android-control";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

const KIND_LABEL: Record<AndroidAccessHistoryKind, string> = {
  media: msg("Read photos and media"),
  contacts: msg("Read contacts"),
  calendar: msg("Read calendar"),
  messages: msg("Read messages"),
  call_log: msg("Read call log"),
  location: msg("Read location"),
  health: msg("Read health data"),
  notifications: msg("Read notifications"),
  files: msg("Used shared files"),
  clipboard: msg("Read clipboard"),
  calendar_write: msg("Added a calendar event"),
};

const KIND_ICON: Record<AndroidAccessHistoryKind, AppSymbolName> = {
  media: "photo",
  contacts: "person.2",
  calendar: "calendar.badge.clock",
  messages: "text.bubble",
  call_log: "phone",
  location: "target",
  health: "stethoscope",
  notifications: "bell.badge",
  files: "folder",
  clipboard: "doc.on.doc",
  calendar_write: "calendar.badge.clock",
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SettingsAndroidHistoryRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const openThread = useOpenThread();
  const [entries, setEntries] = useState<AndroidAccessHistoryEntry[] | null>(null);
  const [supported, setSupported] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!isAndroidControlAvailable()) {
      setSupported(false);
      setEntries([]);
      setReadError(null);
      return;
    }
    await getAndroidAccessHistory().then(
      (next) => {
        setSupported(next !== null);
        setEntries(next ?? []);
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

  function who(entry: AndroidAccessHistoryEntry): string {
    if (entry.threadTitle) return entry.threadTitle;
    if (entry.environmentName) return entry.environmentName;
    return entry.localPage ? gt`Local page` : gt`T3 Agent`;
  }

  function confirmClear() {
    Alert.alert(
      gt`Clear action history?`,
      gt`This phone will forget the recorded background actions.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Clear`,
          style: "destructive",
          onPress: () => {
            setBusy(true);
            void clearAndroidAccessHistory()
              .then((next) => {
                setEntries(next ?? []);
                setReadError(null);
              })
              .catch((error: unknown) => {
                Alert.alert(gt`Action failed`, errorMessage(error));
              })
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  }

  return (
    <SettingsScreen title={gt`Action history`}>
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
              {gt`Could not read action history: ${{ error: readError }}`}
            </Text>
          </View>
        ) : null}

        <SettingsSection
          separated={supported && entries !== null && entries.length > 0}
          footer={gt`T3Code+ records when an agent reads personal data or uses a permission in the background. The toast is temporary; this list stays on the phone.`}
        >
          {!supported ? (
            <View className="px-4 py-3">
              <Text textRole="body" className="text-foreground-muted">
                {gt`Update T3Code+ to keep this history.`}
              </Text>
            </View>
          ) : entries === null ? (
            <View className="px-4 py-3">
              <Text textRole="body" className="text-foreground-muted">
                {gt`Checking…`}
              </Text>
            </View>
          ) : entries.length === 0 ? (
            <View className="px-4 py-3">
              <Text textRole="body" className="text-foreground-muted">
                {gt`No background actions recorded yet.`}
              </Text>
            </View>
          ) : (
            entries.map((entry) => {
              const { thread } = entry;
              const row = {
                icon: KIND_ICON[entry.kind],
                label: m(KIND_LABEL[entry.kind]),
                description: [who(entry), new Date(entry.atMs).toLocaleString()].join(" · "),
              };
              return thread ? (
                <ListRow key={entry.id} {...row} onPress={() => openThread(thread)} />
              ) : (
                <ListRowLayout key={entry.id} {...row} />
              );
            })
          )}
        </SettingsSection>

        {supported && entries !== null && entries.length > 0 ? (
          <SettingsSection>
            <ListActionRow
              icon="trash"
              label={gt`Clear history`}
              tone="danger"
              loading={busy}
              onPress={confirmClear}
            />
          </SettingsSection>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}
