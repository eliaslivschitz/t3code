import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD,
  LIFECYCLE_HOOK_MAX_RULES,
  lifecycleHookRuleStartsWork,
  lifecycleHookRules,
  lifecycleHookRulesPatch,
  type LifecycleHookRule,
  type LifecycleHookUnifiedSettingsPatch,
} from "@t3tools/contracts/lifecycleHooks";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react-native";
import { use, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { NumberField } from "../../components/ui/NumberField";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { HookRunCard } from "../hooks/HookRunCard";
import {
  HOOK_RUNS_PAGE_SIZE,
  countActiveHookRuns,
  countHookRulesOn,
  newHookRule,
  removeHookRule,
  replaceHookRule,
} from "@t3tools/client-runtime/lifecycle-hooks";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SharedSettingsNote } from "./components/SharedSettingsNote";
import { StudioSettingsRow } from "./components/StudioSettingsRow";
import { HookRuleCard } from "./HookRuleCard";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

function Separated(props: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{props.children}</View>;
}

function EnvironmentHooksSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const registry = use(RegistryContext);
  const openThread = useOpenThread();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const envSettings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const settings = envSettings.lifecycleHooks;
  const hasStrongModel = envSettings.magicComposer.modelRotation.some(
    (entry) => entry.tier === "strong",
  );
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canCancel = useAtomValue(
    serverEnvironment.lifecycleHooksCancelRun.permissionAtom(environmentId),
  );
  const runs = useEnvironmentQuery(
    serverEnvironment.lifecycleHookRuns({ environmentId, input: { limit: HOOK_RUNS_PAGE_SIZE } }),
  );
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const cancel = useAtomCommand(serverEnvironment.lifecycleHooksCancelRun);
  const [busy, setBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const rules = lifecycleHookRules(settings);
  // A patch carrying any action block needs the operate scope, whichever rule it edits.
  const carriesAction = rules.some(lifecycleHookRuleStartsWork);
  const canEdit = canWrite && (canOperate || !carriesAction) && !busy;
  const activeRuns = countActiveHookRuns(runs.data?.runs ?? []);
  const enabledRules = countHookRulesOn(rules);

  const write = (patch: {
    readonly maxActiveRunsPerThread?: number;
    readonly unified?: LifecycleHookUnifiedSettingsPatch;
  }) => {
    setBusy(true);
    return update({ environmentId, input: { patch: { lifecycleHooks: patch } } }).finally(() =>
      setBusy(false),
    );
  };
  const unified = settings.unified;
  const unifiedEnableDisabled = !canWrite || !canOperate || busy;
  const unifiedDisableDisabled = !canWrite || busy;
  // Replacing the whole array is last-writer-wins across devices, so the change is applied to
  // the rules as the server last sent them, not to this render's copy.
  const writeRules = (
    change: (current: readonly LifecycleHookRule[]) => readonly LifecycleHookRule[],
  ) => {
    const latest = registry.get(serverEnvironment.configValueAtom(environmentId))?.settings
      .lifecycleHooks;
    const current = latest === undefined ? rules : lifecycleHookRules(latest);
    setBusy(true);
    return update({
      environmentId,
      input: { patch: { lifecycleHooks: lifecycleHookRulesPatch(change(current)) } },
    }).finally(() => setBusy(false));
  };

  return (
    <>
      <SettingsSection
        title={props.environmentLabel}
        footer={gt`A hook runs at a set moment, usually when an agent run settles: a project script, a panel of reviewer agents, or a workflow. The result comes back to the thread as a note, or wakes it.`}
      >
        <StudioSettingsRow feature="threads" environmentId={environmentId} />
        <Separated>
          <View className="flex-row items-center gap-3 px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Hooks on`}</Text>
            <Text className="flex-1 text-right text-sm text-foreground-muted">{enabledRules}</Text>
          </View>
        </Separated>
        {settings.flows.length > 0 ? (
          <Separated>
            <View className="flex-row items-center gap-3 px-4 py-3">
              <Text className="text-sm text-foreground">{gt`More rules, only in the Studio`}</Text>
              <Text className="flex-1 text-right text-sm text-foreground-muted">
                {settings.flows.length}
              </Text>
            </View>
          </Separated>
        ) : null}
        <Separated>
          <View className="flex-row items-center gap-3 px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Active hook runs`}</Text>
            <Text className="flex-1 text-right text-sm text-foreground-muted">{activeRuns}</Text>
          </View>
        </Separated>
        <Separated>
          <View className="flex-row items-center gap-4 px-4 py-3 android:min-h-14">
            <Text className="flex-1 text-base text-foreground">{gt`Active runs per thread`}</Text>
            <NumberField
              label={gt`Active runs per thread`}
              min={LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.minimum}
              max={LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.maximum}
              value={settings.maxActiveRunsPerThread}
              disabled={!canWrite || busy}
              onValueChange={(maxActiveRunsPerThread) => void write({ maxActiveRunsPerThread })}
            />
          </View>
        </Separated>
      </SettingsSection>

      <SettingsSection
        title={gt`Unified automation`}
        footer={gt`Coordinates Magic Composer, Beads, and Lifecycle Hooks on every thread without duplicate judges.`}
      >
        <SettingsSwitchRow
          label={gt`Default hooks on every thread`}
          subtitle={gt`Experimental: a direct merge is not held by the review.`}
          value={unified.enabled}
          disabled={unified.enabled ? unifiedDisableDisabled : unifiedEnableDisabled}
          onValueChange={(enabled) => void write({ unified: { enabled } })}
        />
        <Separated>
          <SettingsSwitchRow
            label={gt`Match or create Bead on open`}
            value={unified.threadOpenedBeadSync}
            disabled={
              !unified.enabled ||
              (unified.threadOpenedBeadSync ? unifiedDisableDisabled : unifiedEnableDisabled)
            }
            onValueChange={(threadOpenedBeadSync) =>
              void write({ unified: { threadOpenedBeadSync } })
            }
          />
        </Separated>
        <Separated>
          <SettingsSwitchRow
            label={gt`Decide & sync Beads after run`}
            value={unified.runSettledDecision}
            disabled={
              !unified.enabled ||
              (unified.runSettledDecision ? unifiedDisableDisabled : unifiedEnableDisabled)
            }
            onValueChange={(runSettledDecision) => void write({ unified: { runSettledDecision } })}
          />
        </Separated>
        <Separated>
          <SettingsSwitchRow
            label={gt`Strong-model check before main`}
            value={unified.verifyBeforeMain}
            disabled={
              !unified.enabled ||
              !unified.runSettledDecision ||
              (unified.verifyBeforeMain ? unifiedDisableDisabled : unifiedEnableDisabled)
            }
            onValueChange={(verifyBeforeMain) => void write({ unified: { verifyBeforeMain } })}
          />
          {unified.enabled &&
          unified.runSettledDecision &&
          unified.verifyBeforeMain &&
          !hasStrongModel ? (
            <Text className="px-4 pb-3 text-xs text-warning-foreground">
              {gt`No model is marked Strong in Magic Composer yet. Integration into main will be blocked until you mark at least one strong model.`}
            </Text>
          ) : null}
        </Separated>
        <Separated>
          <SettingsSwitchRow
            label={gt`Filter waiting alerts`}
            value={unified.filterWaitingNotifications}
            disabled={
              !unified.enabled ||
              (unified.filterWaitingNotifications ? unifiedDisableDisabled : unifiedEnableDisabled)
            }
            onValueChange={(filterWaitingNotifications) =>
              void write({ unified: { filterWaitingNotifications } })
            }
          />
        </Separated>
        <Separated>
          <SettingsSwitchRow
            label={gt`Start unblocked Beads after a merge`}
            value={unified.chainAfterMerge}
            disabled={
              !unified.enabled ||
              (unified.chainAfterMerge ? unifiedDisableDisabled : unifiedEnableDisabled)
            }
            onValueChange={(chainAfterMerge) => void write({ unified: { chainAfterMerge } })}
          />
        </Separated>
      </SettingsSection>

      <SettingsSection title={gt`Rules`}>
        {rules.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">{gt`No hooks yet.`}</Text>
          </View>
        ) : (
          rules.map((rule, index) => (
            <View
              key={rule.id}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              <HookRuleCard
                environmentId={environmentId}
                rule={rule}
                expanded={expandedId === rule.id}
                disabled={!canEdit}
                actionsDisabled={!canEdit || !canOperate}
                onToggleExpanded={() =>
                  setExpandedId((current) => (current === rule.id ? null : rule.id))
                }
                onChange={(change) =>
                  void writeRules((current) => {
                    const latest = current.find((entry) => entry.id === rule.id);
                    return latest === undefined
                      ? current
                      : replaceHookRule(current, change(latest));
                  })
                }
                onDelete={() =>
                  void writeRules((current) => removeHookRule(current, rule.id)).then(() =>
                    setExpandedId((current) => (current === rule.id ? null : current)),
                  )
                }
              />
            </View>
          ))
        )}
        <Separated>
          <ListActionRow
            icon="plus"
            label={gt`Add hook`}
            disabled={!canEdit || rules.length >= LIFECYCLE_HOOK_MAX_RULES}
            onPress={() => {
              const rule = newHookRule(uuidv4(), gt`New hook`);
              void writeRules((current) => replaceHookRule(current, rule)).then(() =>
                setExpandedId(rule.id),
              );
            }}
          />
        </Separated>
      </SettingsSection>

      <SettingsSection title={gt`Recent hook runs`}>
        {runs.error ? (
          <View className="gap-1 px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Could not load hook runs`}</Text>
            <Text className="text-xs text-danger-foreground">{runs.error}</Text>
          </View>
        ) : runs.data === null ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">{gt`Loading hook runs…`}</Text>
          </View>
        ) : runs.data.runs.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">{gt`No hook runs yet.`}</Text>
          </View>
        ) : (
          runs.data.runs.map((run, index) => (
            <View
              key={run.id}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              <HookRunCard
                environmentId={environmentId}
                run={run}
                canCancel={canCancel}
                cancelling={cancellingId === run.id}
                onCancel={(hookRunId) => {
                  setCancellingId(hookRunId);
                  void cancel({ environmentId, input: { hookRunId } }).finally(() => {
                    setCancellingId(null);
                    runs.refresh();
                  });
                }}
                onOpenThread={(threadId) => openThread({ environmentId, threadId })}
                onOpenWorkflowRun={(runId) =>
                  navigation.navigate("WorkflowRun", { environmentId, runId })
                }
              />
            </View>
          ))
        )}
      </SettingsSection>
    </>
  );
}

export function SettingsHooksRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();

  return (
    <SettingsScreen title={gt`Hooks`} menus={[environmentMenu]}>
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        <SharedSettingsNote />
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">{gt`Connect an environment to set up hooks.`}</Text>
        ) : (
          selectedTargets.map((target) => (
            <EnvironmentHooksSection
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
