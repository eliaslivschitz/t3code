import {
  connectionOverview,
  orderPinnedEnvironmentsFirst,
} from "@t3tools/client-runtime/state/presentation";
import { T, useMessages } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { View } from "react-native";

import { SettingsSection } from "../settings/components/SettingsSection";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ConnectionEnvironmentRow } from "./ConnectionEnvironmentRow";

type EnvironmentRowProps = ComponentProps<typeof ConnectionEnvironmentRow>;

export function LocalEnvironmentList({
  environments,
  expandedId,
  onToggle,
  draftUrls,
  ...rowActions
}: Pick<
  EnvironmentRowProps,
  | "onDraftUrlChange"
  | "onReconnect"
  | "onRemove"
  | "onSetEnabled"
  | "onSetPinned"
  | "onUpdate"
  | "opensDetails"
> & {
  readonly environments: ReadonlyArray<EnvironmentRowProps["environment"]>;
  readonly expandedId: EnvironmentId | null;
  readonly onToggle: (environmentId: EnvironmentId) => void;
  readonly draftUrls?: Readonly<Partial<Record<EnvironmentId, string>>>;
}) {
  const m = useMessages();
  if (environments.length === 0) {
    return (
      <View
        collapsable={false}
        className="items-center gap-3 rounded-[24px] bg-grouped-card px-6 py-8"
      >
        <View className="h-12 w-12 items-center justify-center rounded-[16px] bg-subtle">
          <SymbolView
            name="point.3.connected.trianglepath.dotted"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <Text className="text-center text-sm leading-normal text-foreground-muted">
          <T>No environments connected yet.</T>
          {"\n"}
          <T>
            Tap <Text className="font-t3-bold text-foreground">+</Text> to add one.
          </T>
        </Text>
      </View>
    );
  }

  const overview = connectionOverview(environments, m);
  const ordered = orderPinnedEnvironmentsFirst(environments, (item) => item.isPinned);
  return (
    <View className="gap-2">
      <View className="gap-1 px-1">
        <Text accessibilityRole="header" className="text-lg font-t3-bold text-foreground">
          {overview.label}
        </Text>
        {overview.attention ? (
          <Text className="text-sm text-warning-foreground">{overview.attention}</Text>
        ) : null}
      </View>
      <SettingsSection separated>
        {ordered.map((environment) => (
          <View key={environment.environmentId} collapsable={false}>
            <ConnectionEnvironmentRow
              environment={environment}
              expanded={expandedId === environment.environmentId}
              draftUrl={draftUrls?.[environment.environmentId]}
              onToggle={() => onToggle(environment.environmentId)}
              {...rowActions}
            />
          </View>
        ))}
      </SettingsSection>
    </View>
  );
}
