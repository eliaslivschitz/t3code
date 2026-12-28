import type { ComponentProps } from "react";
import { View, type ViewProps } from "nitro-ui-renderer";

import { Icon } from "./Icon.tsx";
import { MenuOverlay } from "./MenuButton.tsx";
import { useTheme } from "./theme.ts";

export function RoundAction(props: {
  readonly title: string;
  readonly icon: string;
  readonly layout: ViewProps["layout"];
  readonly onPress: () => void;
  readonly longPress?: ComponentProps<typeof MenuOverlay>["longPress"];
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        ...props.layout,
        width: 48,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
      style={{ background: theme.primary, cornerRadius: 24 }}
    >
      <Icon name={props.icon} size={22} color={theme.primaryForeground} />
      <MenuOverlay
        accessibilityTitle={props.title}
        items={[]}
        onSelect={props.onPress}
        onPress={props.onPress}
        longPress={props.longPress}
      />
    </View>
  );
}
