import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { beadsFollowThreadsPatch, beadsIsSetUp, beadsThreadEnds } from "@t3tools/contracts/beads";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";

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
  const navigation = useNavigation();
  const gt = useGT();
  const stateLabel = useBeadsStateLabel();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = (config?.settings ?? DEFAULT_SERVER_SETTINGS).beads;
  const followsThreads = Object.values(beadsThreadEnds(settings)).some((end) => end !== "nothing");
  const serverSettings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const decision = serverSettings.decisionEngine;
  const primaryKey = decision.engine === "gemini" ? decision.geminiKey : decision.jevKey;
  const decisionReady = typeof primaryKey === "string" ? primaryKey !== "" : true;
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
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [diagnosticsDismissed, setDiagnosticsDismissed] = useState(false);

  const pathValue =
    pathDraft?.saved === settings.binaryPath ? pathDraft.value : settings.binaryPath;
  const data = status.data;
  const diagnosticsVisible =
    advancedOpen ||
    (!diagnosticsDismissed &&
      data !== null &&
      (data.binary.path === null || !data.binary.doltFound));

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
        title={gt`Beads · ${{ environment: props.environmentLabel }}`}
        footer={gt`Each project keeps a Beads database in .beads. Beads appears in the thread header when a project has a database.`}
      >
        <SettingsSwitchRow
          label={gt`Use Beads`}
          subtitle={gt`Use project Beads databases to track tasks alongside threads.`}
          value={settings.enabled}
          disabled={!canWrite || busy !== null}
          onValueChange={(enabled) =>
            void run("settings", () =>
              update({ environmentId, input: { patch: { beads: { enabled } } } }),
            )
          }
        />
        <View className="border-t border-border-subtle px-4 py-3">
          <Text
            className={
              data && (data.binary.path === null || !data.binary.doltFound)
                ? "text-sm text-danger-foreground"
                : "text-sm text-foreground-muted"
            }
          >
            {data === null
              ? gt`Checking bd and Dolt…`
              : data.binary.path === null
                ? gt`bd not found`
                : !data.binary.doltFound
                  ? gt`${{ path: data.binary.path }} · dolt not found`
                  : gt`bd ${{ version: data.binary.version ?? "" }} · Dolt ready`}
          </Text>
        </View>
      </SettingsSection>

      <SettingsSection title={gt`Task lifecycle`}>
        <SettingsSwitchRow
          label={gt`Sync tasks with threads`}
          subtitle={gt`What settling, archiving or deleting a thread does to its open tasks. Turning this on again brings back the usual: settling closes them, archiving or deleting leaves them waiting for you.`}
          value={followsThreads}
          disabled={!canWrite || busy !== null}
          onValueChange={(on) =>
            void run("settings", () =>
              update({ environmentId, input: { patch: { beads: beadsFollowThreadsPatch(on) } } }),
            )
          }
        />
        <SettingsSwitchRow
          label={gt`Automatic completion (Turn Judge)`}
          subtitle={gt`After turns that do work, Decision Engine checks and closes finished tasks, skipping owner-closes tasks.`}
          value={settings.judgeEnabled}
          disabled={!canWrite || busy !== null}
          onValueChange={(judgeEnabled) =>
            void run("settings", () =>
              update({ environmentId, input: { patch: { beads: { judgeEnabled } } } }),
            )
          }
        />
        <ListActionRow
          label={gt`Decision Engine`}
          detail={
            decisionReady
              ? decision.engine === "gemini"
                ? gt`Ready · Gemini Decision 2`
                : gt`Ready · Jev`
              : gt`Needs Decision Engine key`
          }
          onPress={() => navigation.navigate("SettingsDecisionEngine")}
        />
        <ListActionRow
          label={gt`Create tasks from Magic Composer`}
          description={gt`Uses the Magic Composer task recording setting.`}
          detail={serverSettings.magicComposer.recordTasks === false ? gt`Off` : gt`On`}
          onPress={() => navigation.navigate("SettingsMagicComposer")}
        />
      </SettingsSection>

      <SettingsSection
        title={
          data
            ? gt`Projects · ${{ ready: data.projects.filter((project) => project.state === "running").length }} / ${{ total: data.projects.length }} ready`
            : gt`Projects`
        }
        footer={gt`Create database runs bd init in the project folder. bd adds a .beads folder and commits it to the repository.`}
        trailing={
          <Button
            size="compact"
            tone="secondary"
            label={status.isPending ? gt`Refreshing…` : gt`Refresh`}
            disabled={status.isPending}
            onPress={() => status.refresh()}
          />
        }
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
          [...data.projects]
            .sort(
              (a, b) =>
                ({
                  failed: 0,
                  embedded: 1,
                  running: 2,
                  starting: 3,
                  stopped: 4,
                  "not-initialized": 5,
                  off: 6,
                  "no-binary": 7,
                })[a.state] -
                {
                  failed: 0,
                  embedded: 1,
                  running: 2,
                  starting: 3,
                  stopped: 4,
                  "not-initialized": 5,
                  off: 6,
                  "no-binary": 7,
                }[b.state],
            )
            .map((project, index) => (
              <View
                key={project.projectId}
                className={index === 0 ? undefined : "border-t border-border-subtle"}
              >
                <View className="gap-1 px-4 py-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
                      {project.name}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {stateLabel(project.state)}
                    </Text>
                  </View>
                  <Text className="font-mono text-xs text-foreground-muted">
                    {project.beadsDir}
                  </Text>
                  {project.error ? (
                    <Text className="text-xs text-foreground-muted">{project.error}</Text>
                  ) : null}
                  {project.state === "embedded" ? (
                    <Text className="text-xs text-danger-foreground">{gt`Needs Dolt server mode to work with T3 Code`}</Text>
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
      <SettingsSection title={gt`Advanced / Diagnostics`}>
        <ListActionRow
          label={diagnosticsVisible ? gt`Hide diagnostics` : gt`Show diagnostics`}
          onPress={() => {
            setAdvancedOpen(!diagnosticsVisible);
            setDiagnosticsDismissed(diagnosticsVisible);
          }}
        />
        {diagnosticsVisible ? (
          <View className="gap-2 px-4 py-3">
            <Text className="text-xs text-foreground-muted">{gt`Leave empty to find bd on PATH. bd serve needs Dolt, so dolt must be on PATH or next to bd.`}</Text>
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
            <Text className="font-mono text-xs text-foreground-muted">
              {data?.binary.path ?? gt`bd not found`}
            </Text>
          </View>
        ) : null}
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
