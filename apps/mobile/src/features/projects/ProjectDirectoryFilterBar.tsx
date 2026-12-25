import { isolateText } from "@t3tools/shared/projectDashboardCopy";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import type { ProjectDirectoryThreadFilter } from "./projectDirectoryFilter";

/** Says the thread list is filtered to a project, and clears or restores that filter. */
export function ProjectDirectoryFilterBar({
  filter,
}: {
  readonly filter: ProjectDirectoryThreadFilter;
}) {
  const gt = useGT();
  const { activeTitle } = filter;
  if (activeTitle === null && !filter.canRestore) return null;
  return (
    <View className="flex-row items-center gap-3 px-4 py-2">
      <AppText
        textRole="footnote"
        numberOfLines={1}
        className="min-w-0 flex-1 text-foreground-muted"
        style={{ writingDirection: "auto" }}
      >
        {activeTitle === null
          ? gt`Thread filter cleared`
          : gt`Threads filtered to ${{ project: isolateText(activeTitle) }}`}
      </AppText>
      <Pressable
        accessibilityRole="button"
        hitSlop={8}
        onPress={activeTitle === null ? filter.restore : filter.clear}
        className="min-h-8 justify-center active:opacity-70"
      >
        <AppText textRole="footnote" className="font-t3-medium text-primary">
          {activeTitle === null ? gt`Restore filter` : gt`Clear filter`}
        </AppText>
      </Pressable>
    </View>
  );
}
