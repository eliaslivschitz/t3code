import { View } from "react-native";

import { AppText } from "./AppText";

/** A count in the corner of an icon button; the button's own label says it to a screen reader. */
export function IconBadge(props: { readonly count: number | undefined }) {
  return props.count ? (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute right-1 top-1 min-w-4 items-center rounded-full bg-primary px-1"
    >
      <AppText className="text-2xs font-t3-bold text-primary-foreground">{props.count}</AppText>
    </View>
  ) : null;
}
