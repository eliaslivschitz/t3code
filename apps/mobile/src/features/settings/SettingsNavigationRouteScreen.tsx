import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  moveNavigationTab,
  navigationCustomizationAvailable,
  toggleNavigationTabVisibility,
} from "../layout/workspace/navigation-tab-order";
import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useNavigationTabOrder,
  useHiddenNavigationTabs,
  useEnabledNavigationTabs,
  useExplicitlyHiddenNavigationTabs,
} from "../layout/workspace/navigation-tabs";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { resolveWorkspaceTabOrder } from "../layout/workspace/workspace-tabs-state";

export function SettingsNavigationRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const order = useNavigationTabOrder();
  const android = Platform.OS === "android";
  const dockHidden = useHiddenNavigationTabs();
  const explicitHidden = useExplicitlyHiddenNavigationTabs();
  const hidden = android ? explicitHidden : dockHidden;
  const enabled = useEnabledNavigationTabs();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const customizable = navigationCustomizationAvailable();
  const ready = customizable && AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const save = useAtomCommand(saveMobilePreferences);
  return (
    <SettingsScreen title={gt`Navigation tabs`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <Text className="px-2 text-sm text-foreground-muted">
          {customizable
            ? android
              ? gt`Change the order and visibility of tabs in the dock. Tabs that don’t fit are under More. Pull requests and Issues share a slot. Settings stays last.`
              : gt`Phones show the first four enabled sections; Android tablet rails show all enabled sections. Remaining sections appear at the top of Settings. Hidden sections appear only here. Settings always stays last. Saved on this device.`
            : gt`Tab customization becomes available when there are six sections, including Settings.`}
        </Text>
        <SettingsSection title={gt`Tab order`}>
          {order.map((tab, index) => (
            <View key={tab} className="flex-row items-center gap-3 px-4 py-3">
              <SymbolView
                name={NAVIGATION_TAB_ICONS[tab]}
                size={22}
                tintColorClassName="accent-icon"
              />
              <View className="flex-1">
                <Text>{m(WORKSPACE_TAB_LABELS[tab])}</Text>
                <Text className="text-xs text-foreground-muted">
                  {hidden.includes(tab)
                    ? gt({ context: "navigation tab visibility status" })`Hidden`
                    : android
                      ? gt`Tab ${{ position: order.filter((item) => !hidden.includes(item)).indexOf(tab) + 1 }}`
                    : enabled.indexOf(tab) < 4
                      ? gt`Tab ${{ position: enabled.indexOf(tab) + 1 }}`
                      : gt`In Settings`}
                </Text>
              </View>
              <IconButton
                icon={hidden.includes(tab) ? "eye.slash" : "eye"}
                accessibilityLabel={
                  hidden.includes(tab)
                    ? gt`Show ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }}`
                    : gt`Hide ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }}`
                }
                disabled={!ready}
                onPress={() => {
                  void save({
                    transform: (current) => ({
                      hiddenNavigationTabs: toggleNavigationTabVisibility(
                        current.hiddenNavigationTabs,
                        tab,
                      ),
                    }),
                  });
                }}
              />
              <IconButton
                icon="arrow.up"
                accessibilityLabel={gt`Move ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }} up`}
                disabled={!ready || index === 0}
                onPress={() => {
                  void save({
                    transform: (current) => ({
                      navigationTabOrder: moveNavigationTab(
                        resolveWorkspaceTabOrder(current.navigationTabOrder),
                        tab,
                        index - 1,
                      ),
                    }),
                  });
                }}
              />
              <IconButton
                icon="arrow.down"
                accessibilityLabel={gt`Move ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }} down`}
                disabled={!ready || index === order.length - 1}
                onPress={() => {
                  void save({
                    transform: (current) => ({
                      navigationTabOrder: moveNavigationTab(
                        resolveWorkspaceTabOrder(current.navigationTabOrder),
                        tab,
                        index + 1,
                      ),
                    }),
                  });
                }}
              />
            </View>
          ))}
        </SettingsSection>
        <Button
          label={gt`Reset tabs`}
          tone="text"
          disabled={!ready}
          onPress={() => {
            void save({ navigationTabOrder: [], hiddenNavigationTabs: [] });
          }}
        />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
