import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  beadsIsSetUp,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useBeadsStateLabel } from "../beads/useBeadsStateLabel";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

function EnvironmentBeadsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const stateLabel = useBeadsStateLabel();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = (config?.settings ?? DEFAULT_SERVER_SETTINGS).beads;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSetPath = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperate = useAtomValue(serverEnvironment.beadsRestart.permissionAtom(environmentId));
  const status = useEnvironmentQuery(serverEnvironment.beadsStatus({ environmentId, input: {} }));
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const initialize = useAtomCommand(serverEnvironment.beadsInitialize);
  const restart = useAtomCommand(serverEnvironment.beadsRestart);
  const [pathDraft, setPathDraft] = useState<{ readonly saved: string; readonly value: string }>();
  /** The project an action is running for, or "settings" for a settings write. */
  const [busy, setBusy] = useState<string | null>(null);

  const pathValue =
    pathDraft?.saved === settings.binaryPath ? pathDraft.value : settings.binaryPath;
  const data = status.data;

  const run = (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    return action().finally(() => {
      setBusy(null);
      status.refresh();
    });
  };

  return (
    <>
      <SettingsSection
        title={props.environmentLabel}
        footer={gt`Each project keeps its own Beads database in its .beads folder, served by bd on this machine. In threads of a project with a database, the thread header lists Beads and opens its tasks beside the chat.`}
      >
        <SettingsSwitchRow
          label={gt`Use Beads`}
          value={settings.enabled}
          disabled={!canWrite || busy !== null}
          onValueChange={(enabled) =>
            void run("settings", () =>
              update({ environmentId, input: { patch: { beads: { enabled } } } }),
            )
          }
        />
        <SettingsSwitchRow
          label={gt`Sync tasks with threads`}
          subtitle={gt`Settling a thread closes the open tasks it made. Tasks only you close wait for you instead. When you reopen or pin the thread, the tasks settling closed reopen. Archiving or deleting a thread leaves its open tasks waiting for you.`}
          value={settings.syncWithThreads}
          disabled={!canWrite || busy !== null}
          onValueChange={(syncWithThreads) =>
            void run("settings", () =>
              update({ environmentId, input: { patch: { beads: { syncWithThreads } } } }),
            )
          }
        />
        <View className="gap-2 border-t border-border-subtle px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {gt`bd path. Leave empty to find bd on PATH. bd serve needs Dolt, so dolt must be on PATH or next to bd.`}
          </Text>
          <View className="flex-row items-center gap-2">
            <AppTextInput
              value={pathValue}
              editable={canSetPath && busy === null}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt`bd on PATH`}
              onChangeText={(value) => setPathDraft({ saved: settings.binaryPath, value })}
              className="flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 font-mono text-sm text-foreground"
            />
            <Button
              size="compact"
              tone="primary"
              label={gt`Save`}
              disabled={!canSetPath || busy !== null || pathValue.trim() === settings.binaryPath}
              onPress={() =>
                void run("settings", () =>
                  update({
                    environmentId,
                    input: { patch: { beads: { binaryPath: pathValue.trim() } } },
                  }),
                )
              }
            />
          </View>
        </View>
      </SettingsSection>

      <SettingsSection title={gt`bd`}>
        <ListActionRow
          label={
            data === null
              ? gt`Beads health`
              : data.binary.path === null
                ? gt`bd not found.`
                : data.binary.doltFound
                  ? data.binary.path
                  : gt`${{ path: data.binary.path }} · dolt not found`
          }
          description={data?.binary.version ?? undefined}
          detail={status.isPending ? gt`Refreshing…` : gt`Refresh`}
          disabled={status.isPending}
          onPress={() => status.refresh()}
        />
      </SettingsSection>

      <SettingsSection
        title={gt`Projects`}
        footer={gt`Create database runs bd init in the project folder. bd adds a .beads folder and commits it to the repository.`}
      >
        {status.error ? (
          <View className="gap-1 px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Could not load Beads`}</Text>
            <Text className="text-xs text-danger-foreground">{status.error}</Text>
          </View>
        ) : data === null ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">{gt`Loading Beads…`}</Text>
          </View>
        ) : data.projects.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {gt`No projects on this environment yet.`}
            </Text>
          </View>
        ) : (
          data.projects.map((project, index) => (
            <View
              key={project.projectId}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              <View className="gap-1 px-4 py-3">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
                    {project.name}
                  </Text>
                  <Text className="text-xs text-foreground-muted">{stateLabel(project.state)}</Text>
                </View>
                <Text className="font-mono text-xs text-foreground-muted">{project.beadsDir}</Text>
                {project.error ? (
                  <Text className="text-xs text-foreground-muted">{project.error}</Text>
                ) : null}
              </View>
              {project.state === "not-initialized" ? (
                <ListActionRow
                  label={gt`Create database`}
                  loading={busy === project.projectId}
                  disabled={!canOperate || busy !== null}
                  onPress={() =>
                    void run(project.projectId, () =>
                      initialize({ environmentId, input: { projectId: project.projectId } }),
                    )
                  }
                />
              ) : beadsIsSetUp(project.state) && project.state !== "embedded" ? (
                <ListActionRow
                  label={gt`Restart`}
                  loading={busy === project.projectId}
                  disabled={!canOperate || busy !== null}
                  onPress={() =>
                    void run(project.projectId, () =>
                      restart({ environmentId, input: { projectId: project.projectId } }),
                    )
                  }
                />
              ) : null}
            </View>
          ))
        )}
      </SettingsSection>
    </>
  );
}

export function SettingsBeadsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();

  return (
    <SettingsScreen title={gt`Beads`} menus={[environmentMenu]}>
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">{gt`Connect an environment to set up Beads.`}</Text>
        ) : (
          selectedTargets.map((target) => (
            <EnvironmentBeadsSection
              key={target.environmentId}
              environmentId={target.environmentId}
              environmentLabel={target.label}
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
