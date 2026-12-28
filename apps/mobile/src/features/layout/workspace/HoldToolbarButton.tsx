import { QUICK_DICTATION_HOLD_MS } from "@t3tools/client-runtime/voice-input";
import { Pressable } from "react-native";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";

/** A bar button that also takes a hold. UIKit's own bar items report only taps. */
export function HoldToolbarButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly hint: string;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      accessibilityRole="button"
      className="size-11 items-center justify-center active:opacity-60"
      delayLongPress={QUICK_DICTATION_HOLD_MS}
      onLongPress={props.onLongPress}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={20}
        tintColorClassName="accent-foreground"
        type="monochrome"
      />
    </Pressable>
  );
}
