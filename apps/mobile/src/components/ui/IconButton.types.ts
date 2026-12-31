import type { AppSymbolName } from "./AppSymbol";

export interface IconButtonProps {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress?: () => void;
  readonly onLongPress?: () => void;
  readonly longPressHint?: string;
  readonly longPressActionLabel?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly variant?: "standard" | "primary" | "tonal" | "danger";
  readonly tintColorClassName?: string;
  /** A count in the corner, which `accessibilityLabel` has to say too. */
  readonly badge?: number;
  /** Android only. */
  readonly iconScale?: number;
}
