import { RegistryContext } from "@effect/atom-react";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { peerLinkMetadata, peerLinkRow } from "@t3tools/client-runtime/peer-link-presentation";
import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useContext, useState } from "react";
import { AppState, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ConnectionStatusDot } from "./ConnectionStatusDot";
import { LinkSeveralEnvironmentsAction } from "./LinkSeveralEnvironments";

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
        </View>
      ) : null}
    </View>
  );
}
