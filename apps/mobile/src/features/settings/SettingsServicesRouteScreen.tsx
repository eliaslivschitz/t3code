import { useAtomValue } from "@effect/atom-react";
import {
  serviceHealthFile,
  serviceHealthSnapshot,
} from "@t3tools/client-runtime/state/serviceHealth";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

function Report({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const home = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.homeDirectory;
  const allowed = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const query = useEnvironmentQuery(
    allowed && home
      ? projectEnvironment.readFile({ environmentId, input: serviceHealthFile(home) })
      : null,
  );
  const snapshot = allowed && home && !query.error ? serviceHealthSnapshot(query.data) : null;
  const labels = {
    ok: gt`Healthy`,
    warn: gt`Warning`,
    busy: gt`Busy`,
    off: gt`Disabled`,
    failed: gt`Check failed`,
    unknown: gt`Unknown`,
  };
  const message = !allowed
    ? gt`File read access required.`
    : query.isPending
      ? gt`Loading…`
      : gt`No readable service report on this machine.`;

  return (
    <View className="gap-3">
      <Text className="text-foreground-muted">
        {snapshot ? gt`Last scan · ${{ time: snapshot.at }} · Not live` : message}
      </Text>
      {allowed && home ? (
        <Button disabled={query.isPending} onPress={query.refresh} label={gt`Reload report`} />
      ) : null}
      {snapshot?.machines.map((machine) => (
        <View key={machine.name} className="gap-2 rounded-xl bg-card p-3">
          <Text className="font-semibold">
            {machine.name} {gt`Needs review: ${{ count: machine.attention }}`}
          </Text>
          {machine.rows.map((row) => (
            <View key={row.id} className="border-t border-border py-2">
              <Text className={row.attention ? "font-semibold" : undefined}>
                {row.name} · {labels[row.level]}
                {row.ms === null ? null : gt` · ${{ time: row.ms }} ms`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {row.owner}{" "}
                {row.dependencies.length
                  ? gt`Depends on ${{ names: row.dependencies.join(", ") }}`
                  : null}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

export function SettingsServicesRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const menu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  return (
    <SettingsScreen title={gt`Service health`} menus={[menu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {selectedTargets.length === 0 ? (
          <Text>{gt`Connect an environment to view service health.`}</Text>
        ) : (
          selectedTargets.map((target) => (
            <View className="gap-2" key={target.environmentId}>
              <Text className="font-semibold">{target.label}</Text>
              <Report environmentId={target.environmentId} />
            </View>
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
