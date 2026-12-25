import { useAtomValue } from "@effect/atom-react";
import {
  connectionOverview,
  orderPinnedEnvironmentsFirst,
  projectEnvironmentConnectionSummary,
} from "@t3tools/client-runtime/state/presentation";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { Fragment, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { cloudAccountAtom, relayEnvironmentDiscovery } from "../../state/cloud.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { peerLinkEnvironment, peerLinkHostsAtom } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { CloudEnvironmentRows, ConnectionEnvironmentRow } from "./EnvironmentRows.tsx";
import { LinkedEnvironmentsSection } from "./LinkedEnvironmentsSection.tsx";

export function EnvironmentsScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const presentations = [...useAtomValue(environmentPresentations.presentationsAtom).values()];
  const signedIn = useAtomValue(cloudAccountAtom) !== null;
  const linkHosts = useAtomValue(peerLinkHostsAtom);
  const canRefresh = signedIn || linkHosts.length > 0;
  const [refreshing, setRefreshing] = useState(false);
  const ordered = orderPinnedEnvironmentsFirst(presentations, (item) => item.entry.pinned === true);
  const overview = connectionOverview(
    ordered.map((item) =>
      projectEnvironmentConnectionSummary(item.entry.target.environmentId, item),
    ),
    m,
  );
  const open = (environmentId: EnvironmentId) => navigation.push("Environment", { environmentId });

  const renderCard = (key: string, items: ReadonlyArray<(typeof presentations)[number]>) => (
    <View
      key={key}
      layout={{ overflow: "hidden" }}
      style={{ background: theme.groupedCard, cornerRadius: 24 }}
    >
      {items.map((presentation, index) => (
        <Fragment key={presentation.entry.target.environmentId}>
          {index === 0 ? null : (
            <View layout={{ height: 1, marginLeft: 16 }} style={{ background: theme.separator }} />
          )}
          <ConnectionEnvironmentRow
            presentation={presentation}
            expanded={false}
            opensDetails
            onToggle={() => open(presentation.entry.target.environmentId)}
          />
        </Fragment>
      ))}
    </View>
  );

  const refresh = () => {
    if (!canRefresh || refreshing) return;
    setRefreshing(true);
    void Promise.all([
      signedIn
        ? runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined)
        : undefined,
      ...linkHosts.map(({ environmentId }) =>
        peerLinkEnvironment.refreshList(appAtomRegistry, environmentId),
      ),
    ]).finally(() => setRefreshing(false));
  };

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        actions={{
          items: [
            ...(canRefresh
              ? [
                  {
                    id: "refresh",
                    title: m(msg("Refresh environments")),
                    systemImage: "arrow.clockwise",
                  },
                ]
              : []),
            { id: "add", title: m(msg("Add environment")), systemImage: "plus" },
          ],
          onSelect: (id) => {
            if (id === "add") navigation.push("AddEnvironment", undefined);
            else refresh();
          },
        }}
      />
      <ScrollPage
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.screen}
        {...(canRefresh ? { refreshControl: { refreshing, onRefresh: refresh } } : {})}
      >
        {ordered.length === 0 ? (
          <View
            key="empty"
            layout={{
              alignItems: "center",
              gap: 12,
              paddingLeft: 24,
              paddingRight: 24,
              paddingTop: 32,
              paddingBottom: 32,
            }}
            style={{ background: theme.groupedCard, cornerRadius: 24 }}
          >
            <View
              layout={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
              style={{ background: theme.subtle, cornerRadius: 16 }}
            >
              <Icon
                name="point.3.connected.trianglepath.dotted"
                size={20}
                color={theme.iconMuted}
              />
            </View>
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(msg("No environments connected yet."))}
            </Text>
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(msg("Tap + to add one."))}
            </Text>
          </View>
        ) : (
          <View layout={{ gap: 8 }}>
            <Text
              fontSize={18}
              fontWeight="bold"
              color={theme.foreground}
              layout={{ paddingLeft: 4 }}
            >
              {overview.label}
            </Text>
            {overview.attention ? (
              <Text
                fontSize={14}
                color={theme.warningForeground}
                numberOfLines={0}
                layout={{ paddingLeft: 4 }}
              >
                {overview.attention}
              </Text>
            ) : null}
            {renderCard("saved", ordered)}
          </View>
        )}
        <LinkedEnvironmentsSection hosts={linkHosts} />
        <CloudEnvironmentRows
          key="cloud"
          connected={[]}
          excludeSavedIds={ordered.map((item) => item.entry.target.environmentId)}
        />
      </ScrollPage>
    </View>
  );
}
