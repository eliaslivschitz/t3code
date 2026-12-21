import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import { peerLinkMetadata, peerLinkRow } from "@t3tools/client-runtime/peer-link-presentation";
import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useContext, useState } from "react";
import { AppState, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { isEmbeddedTailscaleAvailable } from "../../lib/native/android-control";
import { isTailscaleHostUrl, useConnectLinkedEnvironment } from "../../state/linkedThread";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ConnectionStatusDot } from "./ConnectionStatusDot";
import { LinkSeveralEnvironmentsAction } from "./LinkSeveralEnvironments";
import { useRetryEnvironment } from "./useRetryEnvironment";

export function LinkedEnvironmentsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const { environmentId, environmentLabel } = props;
  const registry = useContext(RegistryContext);
  const links = useEnvironmentQuery(peerLinkEnvironment.list({ environmentId, input: {} }));
  const focused = useIsFocused();
  const nowMs = useNowMinuteMs(focused && (links.data?.links.length ?? 0) > 0);
  // A link can change outside this client. Recheck on return, never on a timer.
  useFocusEffect(
    useCallback(() => {
      const check = () => void peerLinkEnvironment.refreshList(registry, environmentId);
      check();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") check();
      });
      return () => subscription.remove();
    }, [environmentId, registry]),
  );

  return (
    <View className="mt-5">
      <SettingsSection
        title={gt`Linked from ${{ environment: environmentLabel }}`}
        {...(links.data?.links.length
          ? {
              footer: gt`Agents on ${{ environment: environmentLabel }} can use these links even when this device is disconnected from those machines.`,
            }
          : {})}
      >
        {links.error ? (
          <Pressable
            accessibilityRole="button"
            disabled={links.isPending}
            onPress={links.refresh}
            className="gap-1 p-4 active:opacity-70"
          >
            <Text className="text-sm text-danger-foreground">{gt`Could not load linked environments`}</Text>
            <Text className="text-xs text-foreground-muted">{links.error}</Text>
            <Text className="text-sm text-primary-text">
              {links.isPending ? gt`Checking…` : gt`Retry`}
            </Text>
          </Pressable>
        ) : !links.data || links.data.links.length === 0 ? (
          <Text className="p-4 text-sm text-foreground-muted">
            {links.isPending ? gt`Loading linked environments…` : gt`No linked environments`}
          </Text>
        ) : (
          links.data.links.map((link) => (
            <LinkedEnvironmentRow
              key={link.environmentId}
              viaEnvironmentId={environmentId}
              link={link}
              nowMs={nowMs}
              checking={links.isPending}
            />
          ))
        )}
      </SettingsSection>
      <LinkSeveralEnvironmentsAction {...props} />
    </View>
  );
}

function LinkedEnvironmentRow(props: {
  readonly link: PeerLinkSummary;
  readonly viaEnvironmentId: EnvironmentId;
  readonly nowMs: number;
  readonly checking: boolean;
}) {
  const { link, checking } = props;
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { phase, caption, detail, addresses } = peerLinkRow(link, props.nowMs, checking, m);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${link.label}, ${caption}`}
        accessibilityState={{ expanded }}
        className="flex-row items-center gap-3 px-4 py-3.5 active:opacity-70"
        onPress={() => setExpanded(!expanded)}
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <ConnectionStatusDot state={phase} pulse={false} size={8} />
            <SymbolView name="link" size={14} tintColorClassName="accent-foreground-muted" />
            <Text
              className="shrink text-base font-t3-bold leading-snug text-foreground"
              numberOfLines={expanded ? undefined : 1}
            >
              {link.label}
            </Text>
          </View>
          <Text
            className={cn(
              "text-xs",
              phase === "error"
                ? "text-danger-foreground"
                : phase === "connecting" && !checking
                  ? "text-warning-foreground"
                  : "text-foreground-muted",
            )}
          >
            {caption}
          </Text>
        </View>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-icon-subtle"
        />
      </Pressable>
      {expanded ? (
        <View className="gap-3 px-4 pb-4">
          {detail ? (
            <Text selectable className="text-sm text-danger-foreground">
              {detail}
            </Text>
          ) : null}
          {addresses.map((route) => (
            <View key={route.address} className="gap-0.5">
              <Text className="text-xs font-t3-medium text-foreground-muted">{route.label}</Text>
              <Text selectable className="text-sm text-foreground">
                {route.address}
              </Text>
            </View>
          ))}
          <View className="gap-1.5">
            {peerLinkMetadata(link, m).map(({ label, value }) => (
              <View key={label} className="flex-row flex-wrap justify-between gap-x-3">
                <Text className="text-sm text-foreground-muted">{label}</Text>
                <Text selectable className="shrink text-sm text-foreground">
                  {value}
                </Text>
              </View>
            ))}
          </View>
          {isEmbeddedTailscaleAvailable() &&
          link.access === "full-access" &&
          link.status !== "expired" &&
          link.urls.some(isTailscaleHostUrl) ? (
            <ConnectHost link={link} viaEnvironmentId={props.viaEnvironmentId} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ConnectHost(props: {
  readonly link: PeerLinkSummary;
  readonly viaEnvironmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { label, environmentId } = props.link;
  const direct = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const retry = useRetryEnvironment();
  const { connect, state } = useConnectLinkedEnvironment({
    label,
    environmentId,
    viaEnvironmentId: props.viaEnvironmentId,
  });
  const saved = direct
    ? connectionRoutes(direct.entry).some((route) =>
        isTailscaleHostUrl(routeHttpBaseUrl(route) ?? ""),
      )
    : false;
  const connected = saved && direct?.connection.phase === "connected";
  const onPress = async () => {
    if (saved) {
      await retry(environmentId);
      return;
    }
    const outcome = await connect();
    if (outcome.type === "manual" && navigation.isFocused()) {
      navigation.navigate("ConnectionsNew", { linked: environmentId });
    }
  };
  return (
    <View className="gap-2">
      {state.phase === "unreachable" && !connected ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
          {gt`Check that Tailscale is connected on this device and the host is online.`}
        </Text>
      ) : null}
      <Button
        tone="secondary"
        label={connected ? gt`Connected` : saved ? gt`Reconnect` : gt`Connect directly`}
        disabled={connected}
        loading={
          state.phase === "connecting" || (saved && direct?.connection.phase === "connecting")
        }
        onPress={() => void onPress()}
      />
    </View>
  );
}
