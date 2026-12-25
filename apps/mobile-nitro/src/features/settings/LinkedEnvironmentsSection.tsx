import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  peerLinkMetadata,
  peerLinkOverview,
  peerLinkRow,
} from "@t3tools/client-runtime/peer-link-presentation";
import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { StatusDot } from "./EnvironmentRows.tsx";

export function LinkedEnvironmentsSection({
  hosts,
}: {
  readonly hosts: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const theme = useTheme();
  const m = useMessages();
  if (!hosts.length) return null;
  return (
    <View layout={{ paddingTop: 20, gap: 8 }}>
      <Text fontSize={18} fontWeight="bold" color={theme.foreground} layout={{ paddingLeft: 4 }}>
        {m(msg("Agent links"))}
      </Text>
      <Text fontSize={14} color={theme.secondary} numberOfLines={0} layout={{ paddingLeft: 4 }}>
        {m(msg("Arrows show where agents on each machine can work."))}
      </Text>
      <GroupedSection separated>
        {hosts.map((host, index) => (
          <LinkBranch key={host.environmentId} {...host} initiallyOpen={index === 0} />
        ))}
      </GroupedSection>
    </View>
  );
}

function LinkBranch(props: {
  readonly initiallyOpen: boolean;
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const m = useMessages();
  const { environmentId, label } = props;
  const result = useAtomValue(peerLinkEnvironment.list({ environmentId, input: {} }));
  const focused = useIsFocused();
  const foreground = useAppForeground();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- changes on other clients are not pushed
  useEffect(() => {
    if (focused && foreground) void peerLinkEnvironment.refreshList(appAtomRegistry, environmentId);
  }, [environmentId, focused, foreground]);
  const theme = useTheme();
  const [open, setOpen] = useState<boolean | null>(null);
  const links = AsyncResult.isSuccess(result) ? result.value.links : undefined;
  const nowMs = useNowMinuteMs();
  const overview = peerLinkOverview(links, nowMs, result.waiting, AsyncResult.isFailure(result), m);
  const hasDetails = AsyncResult.isFailure(result) || !!links?.length;
  const expanded = hasDetails && (open ?? (props.initiallyOpen && (links?.length ?? 0) <= 4));
  return (
    <View>
      <GroupedRow
        title={label}
        subtitle={overview.label}
        icon="point.3.connected.trianglepath.dotted"
        iconColor={overview.attention ? theme.warningForeground : theme.secondary}
        accessory={
          hasDetails ? (
            <Icon name={expanded ? "chevron.up" : "chevron.down"} size={14} color={theme.chevron} />
          ) : null
        }
        onPress={hasDetails ? () => setOpen(!expanded) : undefined}
      />
      {expanded ? (
        <View>
          {AsyncResult.isFailure(result) ? (
            <GroupedRow
              title={m(msg("Could not load linked environments"))}
              subtitle={
                thrownErrorMessage(Cause.squash(result.cause), m) ??
                m(msg("The environment request failed."))
              }
              detail={result.waiting ? m(msg("Checking…")) : m(msg("Retry"))}
              disabled={result.waiting}
              onPress={() => void peerLinkEnvironment.refreshList(appAtomRegistry, environmentId)}
            />
          ) : (
            links?.map((link, index) => (
              <View key={link.environmentId} layout={{ flexDirection: "row", marginLeft: 26 }}>
                <View
                  layout={{ width: 1, ...(index === links.length - 1 ? { height: 28 } : {}) }}
                  style={{ background: theme.chevron }}
                />
                <View layout={{ flex: 1 }}>
                  <LinkedEnvironmentRow link={link} nowMs={nowMs} checking={result.waiting} />
                </View>
              </View>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

function LinkedEnvironmentRow(props: {
  readonly link: PeerLinkSummary;
  readonly nowMs: number;
  readonly checking: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { link } = props;
  const { phase, caption, detail, addresses } = peerLinkRow(link, props.nowMs, props.checking, m);
  return (
    <View>
      <GroupedRow
        title={link.label}
        subtitle={caption}
        icon="arrow.right"
        accessory={
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <StatusDot phase={phase} />
            <Icon name={expanded ? "chevron.up" : "chevron.down"} size={14} color={theme.chevron} />
          </View>
        }
        onPress={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <View layout={{ gap: 10, paddingLeft: 18, paddingRight: 18, paddingBottom: 16 }}>
          {detail ? (
            <Text fontSize={14} color={theme.danger} numberOfLines={0}>
              {detail}
            </Text>
          ) : null}
          {addresses.map(({ address, label }) => (
            <View key={address} layout={{ gap: 2 }}>
              <Text fontSize={12} color={theme.muted} numberOfLines={0}>
                {label}
              </Text>
              <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                {address}
              </Text>
            </View>
          ))}
          {peerLinkMetadata(link, m).map(({ label, value }) => (
            <View
              key={label}
              layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}
            >
              <Text fontSize={14} color={theme.muted}>
                {label}
              </Text>
              <Text
                fontSize={14}
                color={theme.foreground}
                numberOfLines={0}
                layout={{ flexShrink: 1 }}
              >
                {value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
