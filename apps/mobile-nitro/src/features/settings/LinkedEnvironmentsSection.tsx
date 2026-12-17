import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { peerLinkMetadata, peerLinkRow } from "@t3tools/client-runtime/peer-link-presentation";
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

export function LinkedEnvironmentsSection(props: {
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
  const links = AsyncResult.isSuccess(result) ? result.value.links : [];
  const nowMs = useNowMinuteMs();
  return (
    <View layout={{ paddingTop: 20 }}>
      <GroupedSection
        title={m(msg`Linked from ${{ environment: label }}`)}
        {...(links.length > 0
          ? {
              footer: m(
                msg`Agents on ${{ environment: label }} can use these links even when this device is disconnected from those machines.`,
              ),
            }
          : {})}
      >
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
        ) : links.length === 0 ? (
          <GroupedRow
            title={
              result.waiting
                ? m(msg("Loading linked environments…"))
                : m(msg("No linked environments"))
            }
          />
        ) : (
          links.map((link) => (
            <LinkedEnvironmentRow
              key={link.environmentId}
              link={link}
              nowMs={nowMs}
              checking={result.waiting}
            />
          ))
        )}
      </GroupedSection>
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
        icon="link"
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
