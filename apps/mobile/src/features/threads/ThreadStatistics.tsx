import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { quotaBreakdownDriver } from "@t3tools/client-runtime/state/usage-attribution";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useThreadStatistics } from "./useThreadStatistics";

/** Opens the thread's provider in "Who used it", when that provider reports a limit. */
function useOpenUsageLimits(threadRef: ScopedThreadRef) {
  const shell = useThreadShell(threadRef);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const navigation = useNavigation();
  if (!shell) return null;
  const instance = {
    environmentId: threadRef.environmentId,
    instanceId: shell.providerInstanceId,
  };
  const driver = quotaBreakdownDriver(presentations, instance);
  if (driver === null) return null;
  return () =>
    navigation.dispatch(
      StackActions.push("SettingsUsageBreakdown", { driver, environmentIds: null, instance }),
    );
}

/** When the thread started, how long it took, and what it used. */
export function ThreadStatistics({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { view, isPending } = useThreadStatistics(threadRef);
  const openLimits = useOpenUsageLimits(threadRef);
  const gt = useGT();
  const [open, setOpen] = useState(false);
  // About the size of the statistics, so the page moves little when they arrive.
  if (view === null) return isPending ? <View className="h-56" /> : null;

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap gap-y-3">
        {view.cells.map(({ label, value, usage }) =>
          usage && openLimits ? (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityHint={gt`Opens usage limits`}
              className="min-w-[45%] flex-1 gap-0.5 pe-2"
              onPress={openLimits}
            >
              <Text className="text-xs text-foreground-muted">{label}</Text>
              <Text className="font-t3-bold text-base text-primary">{value ?? "…"}</Text>
            </Pressable>
          ) : (
            <View key={label} className="min-w-[45%] flex-1 gap-0.5 pe-2">
              <Text className="text-xs text-foreground-muted">{label}</Text>
              <Text className="font-t3-bold text-base text-foreground">{value ?? "…"}</Text>
            </View>
          ),
        )}
      </View>
      {view.helpers && <Text className="text-sm text-foreground-muted">{view.helpers}</Text>}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="min-h-11 flex-row items-center gap-1.5"
        onPress={() => setOpen(!open)}
      >
        <Text className="text-sm text-foreground-muted">{view.howMeasured}</Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      </Pressable>
      {open &&
        view.explanations.map((explanation) => (
          <Text key={explanation} className="text-sm text-foreground-muted">
            {explanation}
          </Text>
        ))}
    </View>
  );
}
