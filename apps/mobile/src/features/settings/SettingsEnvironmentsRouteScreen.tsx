import { useGT } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useNavigation } from "@react-navigation/native";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useContext, useRef, useState } from "react";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SettingsScreen } from "./components/SettingsScreen";
import { CloudEnvironmentRows } from "../connection/CloudEnvironmentRows";
import { LinkedEnvironmentsSection } from "../connection/LinkedEnvironmentsSection";
import { TailscaleSection } from "../connection/TailscaleSection";
import { LocalEnvironmentList } from "../connection/LocalEnvironmentList";
import { PullRequestRoutingSettings } from "../connection/PullRequestRoutingSettings";
import { splitEnvironmentSections } from "../connection/environmentSections";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { peerLinkEnvironment, usePeerLinkHosts } from "../../state/peerLinks";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  applyShowcaseLocalEnvironmentDisplayUrls,
  resolveShowcaseEnvironmentUpdateDisplayUrl,
  SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
  SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS,
} from "../showcase/showcaseEnvironmentRows";

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const {
    connectedEnvironments,
    onReconnectEnvironment,
    onRemoveEnvironmentPress,
    onSetEnvironmentEnabled,
    onSetEnvironmentPinned,
    onUpdateEnvironment,
  } = useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const saved = SHOWCASE_ENABLED
    ? [
        ...applyShowcaseLocalEnvironmentDisplayUrls(
          splitEnvironmentSections({ connectedEnvironments, cloudEnvironments: null })
            .localEnvironments,
        ),
        ...SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS,
      ]
    : connectedEnvironments;
  const headerIconColor = useUniwindTheme()["--color-icon"];
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const refreshRelayEnvironments = useAtomCommand(
    relayEnvironmentDiscovery.refresh,
    "relay environment refresh",
  );
  const registry = useContext(RegistryContext);
  const linkHosts = usePeerLinkHosts();
  const canRefresh = relaySession !== null || linkHosts.length > 0;
  const [refreshing, setRefreshing] = useState(false);
  const refreshPending = useRef(false);
  function refreshEnvironments() {
    if (!canRefresh || refreshPending.current) return;
    refreshPending.current = true;
    setRefreshing(true);
    void Promise.all([
      relaySession ? refreshRelayEnvironments() : undefined,
      ...linkHosts.map((host) => peerLinkEnvironment.refreshList(registry, host.environmentId)),
    ]).finally(() => {
      refreshPending.current = false;
      setRefreshing(false);
    });
  }

  const openEnvironment = (environmentId: EnvironmentId) => {
    navigation.navigate("SettingsEnvironmentDetail", { environmentId });
  };
  const handleUpdateEnvironment = (
    environmentId: EnvironmentId,
    updates: { readonly displayUrl: string },
  ) => {
    if (!SHOWCASE_ENABLED) return onUpdateEnvironment(environmentId, updates);
    const actualEnvironment = connectedEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    const presentedEnvironment = saved.find(
      (environment) => environment.environmentId === environmentId,
    );
    return onUpdateEnvironment(environmentId, {
      ...updates,
      displayUrl:
        actualEnvironment && presentedEnvironment
          ? resolveShowcaseEnvironmentUpdateDisplayUrl({
              actualDisplayUrl: actualEnvironment.displayUrl,
              presentedDisplayUrl: presentedEnvironment.displayUrl,
              submittedDisplayUrl: updates.displayUrl,
            })
          : updates.displayUrl,
    });
  };

  return (
    <SettingsScreen
      title={gt`Environments`}
      refresh={
        canRefresh
          ? {
              accessibilityLabel: gt`Refresh environments`,
              disabled: refreshing,
              onPress: refreshEnvironments,
            }
          : undefined
      }
      actions={[
        {
          accessibilityLabel: gt`Add environment`,
          icon: "plus",
          tintColor: headerIconColor,
          onPress: () => navigation.navigate("SettingsEnvironmentNew"),
        },
      ]}
    >
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
        refreshControl={
          canRefresh ? (
            <RefreshControl refreshing={refreshing} onRefresh={refreshEnvironments} />
          ) : undefined
        }
      >
        <LocalEnvironmentList
          environments={saved}
          expandedId={null}
          onToggle={openEnvironment}
          opensDetails
          onReconnect={onReconnectEnvironment}
          onRemove={onRemoveEnvironmentPress}
          onSetEnabled={onSetEnvironmentEnabled}
          onSetPinned={onSetEnvironmentPinned}
          onUpdate={handleUpdateEnvironment}
        />
        <LinkedEnvironmentsSection hosts={linkHosts} />
        <CloudEnvironmentRows
          connectedCloudEnvironments={[]}
          excludeSavedIds={saved.map((item) => item.environmentId)}
          onSetEnvironmentEnabled={onSetEnvironmentEnabled}
          onRemoveEnvironment={onRemoveEnvironmentPress}
          {...(SHOWCASE_ENABLED
            ? {
                showcaseAvailableEnvironments: SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
                showcaseSignedIn: true,
              }
            : {})}
        />
        <TailscaleSection title={gt`Advanced`} />
        <PullRequestRoutingSettings />
      </ScrollView>
    </SettingsScreen>
  );
}
