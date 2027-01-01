import { isHiddenFromAllProjects } from "@t3tools/client-runtime/state/all-projects-visibility";
import { buildHomeProjectScopes } from "@t3tools/client-runtime/state/home-project-scopes";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAllProjectsVisibility } from "../../state/allProjectsVisibility";
import { useProjects } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { resolveMobileProjectGroupingSettings } from "../../state/project-grouping";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** Which projects' threads the thread list shows while its filter is on "All projects". */
export function SettingsAllProjectsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const groupingMode = resolveMobileProjectGroupingSettings(
    AsyncResult.isSuccess(preferences) ? preferences.value : {},
  ).sidebarProjectGroupingMode;
  const scopes = pickableProjectGroups(
    buildHomeProjectScopes({ projects, environmentId: null, projectGroupingMode: groupingMode }, m),
  );
  const { hiddenKeys, canEdit, setHidden } = useAllProjectsVisibility();

  return (
    <SettingsScreen title={gt`Show in All projects`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Text className="px-1 text-sm text-foreground-muted">
          {canEdit
            ? gt`Only checked projects list their threads.`
            : gt`Update your server to choose these projects.`}
        </Text>
        <SettingsSection title={gt`Projects`}>
          {scopes.map((scope) => (
            <SettingsSwitchRow
              key={scope.key}
              label={scope.title}
              value={scope.projects.some(
                (project) => !isHiddenFromAllProjects(hiddenKeys, project),
              )}
              disabled={!canEdit}
              onValueChange={(shown) => setHidden(scope.projects, !shown)}
            />
          ))}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
