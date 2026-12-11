import { providerClients } from "@t3tools/client-runtime/provider-clients";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  sessionAndWeeklyWindows,
} from "@t3tools/shared/usageLimits";
import { useNavigation } from "@react-navigation/native";
import { use, useState } from "react";
import { Pressable, ScrollView } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { environmentPresentations } from "../../state/presentation";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { openSettings } from "../settings/settings-navigation";

function limitTone(used: number) {
  if (used >= 90) return "text-danger-foreground";
  if (used >= 70) return "text-warning-foreground";
  return "text-foreground-muted";
}

/** One short row of session and weekly limits, from the snapshot the client already has. */
export function UsageLimitsStrip() {
  const navigation = useNavigation();
  const [now] = useState(() => Date.now());
  const presentations = useAtomValueWhileVisible(
    environmentPresentations.presentationsWithProvidersAtom,
    use(NativeWorkspaceTabActivityContext)?.active ?? true,
  );
  const badges = collectLimitPools(collectLimitAccounts(presentations), now).flatMap((pool) => {
    const windows = sessionAndWeeklyWindows(displayLimitWindows(pool));
    if (windows.length === 0) return [];
    return [
      {
        driver: pool.driver,
        label: providerClients.get(pool.driver)?.label ?? pool.driver,
        windows,
      },
    ];
  });
  if (badges.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      className="max-h-7 grow-0"
      contentContainerClassName="h-7 items-center gap-3 px-4"
    >
      {badges.map((badge) => (
        <Pressable
          key={badge.driver}
          accessibilityRole="button"
          onPress={() => openSettings(navigation, "SettingsUsage")}
          className="h-7 flex-row items-center gap-1.5 active:opacity-70"
        >
          <ProviderIcon provider={badge.driver} size={14} />
          <Text className="text-xs font-t3-medium text-foreground">{badge.label}</Text>
          {badge.windows.map((window, index) => {
            const used = Math.round(window.usedPercent);
            return (
              <Text
                key={`${window.kind}:${window.id}`}
                className={cn("text-xs tabular-nums", limitTone(used))}
              >
                {index > 0 ? "· " : ""}
                {window.label} {used}%
              </Text>
            );
          })}
        </Pressable>
      ))}
    </ScrollView>
  );
}
