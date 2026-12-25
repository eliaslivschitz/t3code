import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadStatistics } from "./useThreadStatistics";

/** When the thread started, how long it took, and what it used. */
export function ThreadStatistics({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { view, isPending } = useThreadStatistics(threadRef);
  const [open, setOpen] = useState(false);
  // About the size of the statistics, so the page moves little when they arrive.
  if (view === null) return isPending ? <View className="h-56" /> : null;

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap gap-y-3">
        {view.cells.map(({ label, value }) => (
          <View key={label} className="min-w-[45%] flex-1 gap-0.5 pe-2">
            <Text className="text-xs text-foreground-muted">{label}</Text>
            <Text className="font-t3-bold text-base text-foreground">{value ?? "…"}</Text>
          </View>
        ))}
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
