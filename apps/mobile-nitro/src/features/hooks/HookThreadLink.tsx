import type { ThreadId } from "@t3tools/contracts";
import { Text } from "nitro-ui-renderer";

import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

/** A thread named by `label`, opening it by id on tap; no thread data is read for it. */
export function HookThreadLink(props: {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => props.onOpen(props.threadId)}
      layout={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28 }}
    >
      <Text fontSize={13} color={theme.primary} numberOfLines={1} layout={{ flexShrink: 1 }}>
        {props.label}
      </Text>
      <Icon name="arrow.up.right" size={10} color={theme.primary} />
    </Pressable>
  );
}
