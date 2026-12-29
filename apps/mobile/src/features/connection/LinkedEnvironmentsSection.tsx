import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import {
  peerLinkMetadata,
  peerLinkOverview,
  peerLinkRow,
} from "@t3tools/client-runtime/peer-link-presentation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useContext, useState } from "react";
import { AppState, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { isEmbeddedTailscaleAvailable } from "../../lib/native/tailnet";
import { isTailscaleHostUrl, useConnectLinkedEnvironment } from "../../state/linkedThread";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ConnectionStatusDot } from "./ConnectionStatusDot";
import {
  LinkSeveralEnvironmentsAction,
  useCanLinkSeveralEnvironments,
} from "./LinkSeveralEnvironments";
import { useRetryEnvironment } from "./useRetryEnvironment";

export function LinkedEnvironmentsSection({
  hosts,
}: {
  readonly hosts: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const gt = useGT();
  if (hosts.length === 0) return null;
  return (
    <View className="mt-5 gap-2">
      <View className="gap-1 px-1">
        <Text
          accessibilityRole="header"
          className="text-lg font-t3-bold text-foreground"
        >{gt`Agent links`}</Text>
        <Text className="text-sm text-foreground-muted">{gt`Arrows show where agents on each machine can work.`}</Text>
      </View>
      <SettingsSection separated>
        {hosts.map((host, index) => (
          <LinkBranch
            key={host.environmentId}
            environmentId={host.environmentId}
            environmentLabel={host.label}
            initiallyOpen={index === 0}
          />
        ))}
      </SettingsSection>
    </View>
  );
}

function LinkBranch(props: {
  readonly initiallyOpen: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const { environmentId, environmentLabel } = props;
  const [open, setOpen] = useState<boolean | null>(null);
  const m = useMessages();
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

  const overview = peerLinkOverview(links.data?.links, nowMs, links.isPending, !!links.error, m);
  const canLinkSeveral = useCanLinkSeveralEnvironments(environmentId);
  const hasDetails = canLinkSeveral || !!links.error || !!links.data?.links.length;
  const expanded =
    hasDetails && (open ?? (props.initiallyOpen && (links.data?.links.length ?? 0) <= 4));
  return (
    <View>
      <Pressable
        disabled={!hasDetails}
        accessibilityRole={hasDetails ? "button" : "text"}
        accessibilityLabel={gt`Linked from ${{ environment: environmentLabel }}`}
        accessibilityValue={{ text: overview.label }}
        accessibilityState={hasDetails ? { expanded } : {}}
        className="flex-row items-center gap-3 px-4 py-3 active:opacity-70"
        onPress={() => setOpen(!expanded)}
      >
        <SymbolView
          name="point.3.connected.trianglepath.dotted"
          size={18}
          tintColorClassName="accent-foreground-muted"
        />
        <View className="flex-1 gap-0.5">
          <Text
            className="text-base font-t3-bold text-foreground"
            numberOfLines={expanded ? undefined : 1}
          >
            {environmentLabel}
          </Text>
          <Text
            className={cn(
              "text-xs",
              overview.attention ? "text-warning-foreground" : "text-foreground-muted",
            )}
          >
            {overview.label}
          </Text>
        </View>
        {hasDetails ? (
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-icon-subtle"
          />
        ) : null}
      </Pressable>
      {expanded ? (
        <View className="pb-3">
          {links.error ? (
            <Pressable
              accessibilityRole="button"
              disabled={links.isPending}
              onPress={links.refresh}
              className="gap-1 p-4 active:opacity-70"
            >
              <Text className="text-xs text-foreground-muted">{links.error}</Text>
              <Text className="text-sm text-primary-text">
                {links.isPending ? gt`Checking…` : gt`Retry`}
              </Text>
            </Pressable>
          ) : (
            links.data?.links.map((link, index, all) => (
              <View key={link.environmentId} className="flex-row pl-6">
                <View className="w-4">
                  <View className="absolute left-0 top-0 h-6 w-3 rounded-bl-lg border-b border-l border-icon-muted" />
                  {index < all.length - 1 ? (
                    <View className="absolute left-0 top-0 bottom-0 w-px bg-icon-muted" />
                  ) : null}
                  <View className="absolute left-2 top-5 size-1.5 rotate-45 border-r border-t border-icon-muted" />
                </View>
                <View className="min-w-0 flex-1">
                  <LinkedEnvironmentRow
                    viaEnvironmentId={environmentId}
                    link={link}
                    nowMs={nowMs}
                    checking={links.isPending}
                  />
                </View>
              </View>
            ))
          )}
          {canLinkSeveral ? (
            <View className="px-4">
              <LinkSeveralEnvironmentsAction
                environmentId={environmentId}
                environmentLabel={environmentLabel}
              />
            </View>
          ) : null}
        </View>
      ) : null}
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
        className="flex-row items-center gap-3 pl-1.5 pr-4 py-2 active:opacity-70"
        onPress={() => setExpanded(!expanded)}
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <ConnectionStatusDot state={phase} pulse={false} size={8} />
            <Text
              className="shrink text-sm font-t3-medium leading-snug text-foreground"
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
