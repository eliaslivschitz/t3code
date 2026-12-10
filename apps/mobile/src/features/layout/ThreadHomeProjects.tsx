import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useProjects } from "../../state/entities";
import { useWorkspaceState } from "../../state/workspace";
import { homeListFilterEnvironments } from "../home/home-list-filter-menu";
import { useHomeListOptions } from "../home/home-list-options";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "../home/homeThreadList";

/** Project list for the empty thread pane. Choosing one filters the thread list beside it. */
export function ThreadHomeProjects(props: { readonly fallback: ReactNode }) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const { environments, state } = useWorkspaceState();
  const environmentIds = new Set(
    homeListFilterEnvironments(environments).map((environment) => environment.environmentId),
  );
  const { options, setSelectedProjectKey } = useHomeListOptions(environmentIds);
  const scopes = buildHomeProjectScopes(
    {
      projects,
      environmentId: options.selectedEnvironmentId,
      projectGroupingMode: options.projectGroupingMode,
    },
    m,
  );
  const pickable = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes,
      threads: [],
      pendingTasks: [],
      projectSortOrder: options.projectSortOrder,
    }),
  );
  const selected = resolveHomeProjectFilterScope(scopes, projects, options);

  if (pickable.length === 0) {
    if (
      state.isLoadingConnections ||
      state.hasPendingShellSnapshot ||
      state.hasSyncingConnectedEnvironment
    ) {
      return <View className="flex-1 bg-screen" />;
    }
    return (
      <View className="flex-1 items-center justify-center bg-screen px-10">{props.fallback}</View>
    );
  }

  return (
    <ScrollView className="flex-1 bg-screen" contentContainerClassName="gap-3 px-4 py-4">
      <Button
        label={gt`All projects`}
        tone={selected === null ? "primary" : "secondary"}
        fullWidth
        onPress={() => setSelectedProjectKey(null)}
      />
      <View className="overflow-hidden rounded-2xl border border-border bg-card">
        {pickable.map((scope, index) => {
          const pressed = selected?.key === scope.key;
          return (
            <Pressable
              key={scope.key}
              accessibilityRole="button"
              accessibilityState={{ selected: pressed }}
              className={
                index > 0 ? "border-t border-border active:opacity-70" : "active:opacity-70"
              }
              onPress={() => setSelectedProjectKey(scope.key)}
            >
              <ListRowLayout
                label={scope.title}
                accessory={
                  pressed ? (
                    <SymbolView name="checkmark" size={16} tintColorClassName="accent-icon" />
                  ) : undefined
                }
              />
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}
