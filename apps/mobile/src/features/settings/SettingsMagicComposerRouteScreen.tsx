import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  type MagicComposerAssessResult,
  type MagicComposerBacktestResult,
  type MagicComposerDecisionTrace,
  type MagicComposerDestination,
  type MagicComposerSettings,
  type MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useNavigation } from "@react-navigation/native";
import { magicComposerReason } from "@t3tools/client-runtime/state/magic-composer";
import {
  hasDecisionEngineKey,
  loadMagicComposerHistory,
  magicComposerTestProjects,
  summarizeMagicComposerShadow,
} from "@t3tools/client-runtime/state/magic-composer-sync";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import * as Cause from "effect/Cause";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useThreadShells } from "../../state/entities";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { magicComposerSync } from "../../state/magicComposerSync";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { MagicComposerRoutingSections } from "./MagicComposerRoutingSections";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { managedSettingReason, resolveMobileSettingsTargets } from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

function formatLatencyMs(latencyMs: number): string {
  return ` · ${Math.round(latencyMs)} ms`;
}

function shortRulesRevision(rulesRevision: string | undefined): string | undefined {
  if (rulesRevision === undefined || rulesRevision.length === 0) return undefined;
  return rulesRevision.length <= 8 ? rulesRevision : rulesRevision.slice(0, 8);
}

function nextKey(seen: Map<string, number>, value: string): string {
  const count = (seen.get(value) ?? 0) + 1;
  seen.set(value, count);
  return `${value}:${count}`;
}

function DecisionTraceLines(props: {
  readonly decisions: ReadonlyArray<MagicComposerDecisionTrace> | undefined;
}) {
  const gt = useGT();
  const stageSeen = new Map<string, number>();
  return (props.decisions ?? []).map((decision) => {
    const stageKey = nextKey(stageSeen, decision.stage);
    const choiceSeen = new Map<string, number>();
    return (
      <View key={stageKey} className="gap-0.5">
        <Text className="text-2xs text-foreground-muted">
          {gt`${{ stage: decision.stage }} · ${{ participant: decision.participant ?? "engine" }} · ${{ model: decision.model ?? decision.engine ?? "engine" }} · ${{ latency: Math.round(decision.latencyMs) }} ms · ${{ questions: decision.questionCount }} questions, ${{ options: decision.optionCount }} options`}
        </Text>
        {(decision.choices ?? []).map((choice) => (
          <Text
            key={nextKey(choiceSeen, `${choice.question}:${choice.selected}`)}
            className="text-2xs text-foreground-muted"
          >
            {gt`${{ question: choice.question }}: ${{ selected: choice.selected }} (${{ options: choice.options.join(", ") }})`}
          </Text>
        ))}
      </View>
    );
  });
}

function useDestinationLabel() {
  const gt = useGT();
  return (destination: MagicComposerDestination): string => {
    switch (destination._tag) {
      case "here":
        return gt`This thread`;
      case "thread":
        return destination.title;
      case "sideChat":
        return gt`Side chat`;
      case "fork":
        return gt`Fork current thread`;
      case "new":
        return gt`New thread`;
    }
  };
}

type GuidanceTab = "general" | "projects" | "models";

function GuidanceSection(props: {
  readonly mc: MagicComposerSettings;
  readonly disabled: boolean;
  readonly save: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const { mc } = props;
  const [tab, setTab] = useState<GuidanceTab>("general");
  // A draft holds only while the saved value it was typed over is unchanged.
  const [drafts, setDrafts] = useState<
    Partial<Record<GuidanceTab, { readonly base: string; readonly text: string }>>
  >({});
  const fields = {
    general: {
      tabLabel: gt`General`,
      placeholder: gt`Optional guidance for the Decision Engine…`,
      saved: mc.instructions,
      patch: (next: string) => ({ instructions: next }),
    },
    projects: {
      tabLabel: gt`Projects`,
      placeholder: gt`Which project owns which kind of work…`,
      saved: mc.projectInstructions,
      patch: (next: string) => ({ projectInstructions: next }),
    },
    models: {
      tabLabel: gt`Models`,
      placeholder: gt`How to pick a model and effort for a new thread…`,
      saved: mc.modelInstructions,
      patch: (next: string) => ({ modelInstructions: next }),
    },
  } as const;
  const textFor = (key: GuidanceTab) => {
    const draft = drafts[key];
    return draft?.base === fields[key].saved ? draft.text : fields[key].saved;
  };
  const field = fields[tab];
  const text = textFor(tab);
  const dirty = text !== field.saved;
  const setText = (next: string) =>
    setDrafts((current) => ({ ...current, [tab]: { base: field.saved, text: next } }));

  return (
    <SettingsSection title={gt`Guidance`}>
      <View className="gap-2 px-4 py-3">
        <View className="flex-row flex-wrap gap-1.5">
          {(["general", "projects", "models"] as const).map((key) => (
            <Button
              key={key}
              size="compact"
              tone={tab === key ? "primary" : "secondary"}
              label={`${fields[key].tabLabel}${
                textFor(key) !== fields[key].saved
                  ? " ●"
                  : fields[key].saved.length > 0
                    ? ` (${fields[key].saved.length})`
                    : ""
              }`}
              onPress={() => setTab(key)}
            />
          ))}
        </View>
        <AppTextInput
          key={tab}
          multiline
          numberOfLines={4}
          maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
          value={text}
          onChangeText={setText}
          placeholder={field.placeholder}
          className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
        />
        <View className="flex-row items-center justify-between">
          <Text className="text-2xs text-foreground-muted">
            {`${text.length} / ${MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}`}
          </Text>
          <View className="flex-row items-center gap-2">
            {dirty ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Revert`}
                onPress={() => setText(field.saved)}
              />
            ) : null}
            <Button
              size="compact"
              tone="primary"
              label={gt`Save`}
              disabled={!dirty || props.disabled}
              onPress={() => props.save(field.patch(text))}
            />
          </View>
        </View>
      </View>
    </SettingsSection>
  );
}

function formatErrorMessage(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

export function SettingsMagicComposerRouteScreen() {
  const gt = useGT();
  return (
    <SettingsScreen title={gt`Magic Composer`}>
      <ScrollView contentContainerClassName="gap-4 pb-8">
        <MagicComposerEditor />
      </ScrollView>
    </SettingsScreen>
  );
}

function MagicComposerEditor() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const destinationLabel = useDestinationLabel();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const machines = useAtomValue(magicComposerSync.machinesAtom);
  const shownMachineId = useAtomValue(magicComposerSync.shownMachineAtom);
  const machineNames = useSavedEnvironmentLabels();
  const machineName = (id: EnvironmentId) => machineNames.get(id) ?? id;
  const writeSettings = useSettingsWriter();
  const projects = useProjects();
  const threadShells = useThreadShells();

  const targets = resolveMobileSettingsTargets(availableTargets, null);
  const reference =
    targets.find((target) => target.environment.environmentId === shownMachineId) ??
    targets[0] ??
    null;
  const shownId = reference?.environment.environmentId ?? null;
  const canWriteSettings = machines.some((machine) => machine.environmentId === shownId);
  const managedReason = reference
    ? managedSettingReason([reference], ["magicComposer"], m)
    : undefined;
  const machineIds =
    machines.length > 0
      ? machines.map((machine) => machine.environmentId)
      : shownId === null
        ? []
        : [shownId];
  const olderMachines = machines
    .filter((machine) => !machine.synced)
    .map((machine) => machineName(machine.environmentId))
    .join(", ");

  const mc: MagicComposerSettings =
    reference?.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer;
  const machinesWithoutKey = targets.flatMap(({ environment: { environmentId: id }, settings }) =>
    machineIds.includes(id) && !hasDecisionEngineKey(settings.decisionEngine) ? [id] : [],
  );
  const isDrawn = mc.flow !== undefined;
  const agentModelMissing =
    !isDrawn && (mc.pipeline?.includes("agent") ?? false) && mc.agentModelSelection == null;

  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const [pickedProjectKey, setPickedProjectKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [previewMode, setPreviewMode] = useState<"new" | "existing">("new");
  const [pickedThreadId, setPickedThreadId] = useState<ThreadId | null>(null);
  const [threadSheetOpen, setThreadSheetOpen] = useState(false);

  const [testPrompt, setTestPrompt] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<MagicComposerAssessResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [backtestBusy, setBacktestBusy] = useState(false);
  const [backtestResult, setBacktestResult] = useState<MagicComposerBacktestResult | null>(null);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<"all" | "shadow" | "active">("all");
  const [history, setHistory] = useState<Awaited<
    ReturnType<typeof loadMagicComposerHistory>
  > | null>(null);

  const { projects: testProjects, project } = magicComposerTestProjects({
    machines: machineIds.map((id) => ({ environmentId: id, label: machineName(id) })),
    projects,
    systemProjectIds: mc.systemProjectIds,
    pickedKey: pickedProjectKey,
  });
  const environmentId = project?.environmentId ?? null;

  const canAssess = useAtomValue(magicComposerEnvironment.assess.permissionAtom(environmentId));
  const canBacktest = useAtomValue(magicComposerEnvironment.backtest.permissionAtom(environmentId));
  const runAssess = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });
  const runBacktest = useAtomCommand(magicComposerEnvironment.backtest, { reportFailure: false });
  const runHistory = useAtomCommand(magicComposerEnvironment.history, { reportFailure: false });

  const saveMcPatch = async (patch: MagicComposerSettingsPatch) => {
    if (!canWriteSettings || saving) return;
    setSaving(true);
    await writeSettings(
      targets,
      magicComposerSync.saveTargets(appAtomRegistry, shownId).map((target) => ({
        environmentId: target,
        patch: { magicComposer: patch },
      })),
    ).finally(() => setSaving(false));
  };

  const runTryIt = async () => {
    if (project === undefined || !canPreview || testBusy) return;
    setTestBusy(true);
    setTestError(null);
    await runAssess({
      environmentId: project.environmentId,
      input: {
        text: testPrompt,
        target:
          previewMode === "existing" && previewThread !== undefined
            ? { kind: "existing", threadId: previewThread.id }
            : { kind: "new", projectId: project.id },
        dryRun: true,
        rewrites: true,
      },
    })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setTestResult(outcome.value);
        } else {
          setTestResult(null);
          setTestError(formatErrorMessage(outcome.cause));
        }
      })
      .finally(() => setTestBusy(false));
  };

  const previewThreads = filterSearchableThreads(threadShells).filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.projectId === project?.id &&
      thread.settledOverride !== "settled",
  );
  const previewThread =
    previewThreads.find((thread) => thread.id === pickedThreadId) ?? previewThreads[0];
  const canPreview =
    canAssess &&
    testPrompt.trim().length > 0 &&
    (previewMode === "new" || previewThread !== undefined);
  const canRunBacktest = project !== undefined && canWriteSettings && canBacktest;
  const runRecentBacktest = () => {
    if (!canRunBacktest || backtestBusy) return;
    setBacktestBusy(true);
    setBacktestError(null);
    void runBacktest({
      environmentId: project.environmentId,
      input: { projectId: project.id, limit: 3 },
    })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setBacktestResult(outcome.value);
        } else {
          setBacktestResult(null);
          setBacktestError(formatErrorMessage(outcome.cause));
        }
      })
      .finally(() => setBacktestBusy(false));
  };
  const loadHistory = () => {
    if (historyBusy) return;
    setHistoryBusy(true);
    void loadMagicComposerHistory(
      machines.map((machine) => machine.environmentId),
      runHistory,
    )
      .then(setHistory)
      .finally(() => setHistoryBusy(false));
  };

  return (
    <>
      <View className="gap-1 px-4">
        <Text textRole="footnote" className="text-foreground-muted">
          {managedReason ?? <T>These are your settings, the same on every environment.</T>}
        </Text>
        {olderMachines ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`Until you update ${{ environments: olderMachines }}, a change made here arrives there only while connected.`}
          </Text>
        ) : null}
      </View>

      <SettingsSection title={gt`Readiness`}>
        {machineIds.length > 0 && machinesWithoutKey.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground">{gt`Decision Engine ready`}</Text>
        ) : null}
        {machinesWithoutKey.map((machineId) => (
          <ListRow
            key={machineId}
            label={
              machineIds.length > 1
                ? gt`Decision Engine key missing on ${{ environment: machineName(machineId) }}`
                : gt`Decision Engine key missing`
            }
            detail={gt`Set key`}
            onPress={() =>
              (navigation as { navigate: (name: string) => void }).navigate(
                "SettingsDecisionEngine",
              )
            }
          />
        ))}
        {isDrawn ? null : (
          <Text className="px-4 pb-3 text-xs text-foreground-muted">
            {gt`${{ count: mc.modelRotation.length }} models`}
          </Text>
        )}
        {agentModelMissing ? (
          <Text className="px-4 pb-3 text-xs text-warning-foreground">
            {gt`Choose a fast agent model for Agent stages to run`}
          </Text>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={gt`When it runs`}
        footer={gt`Checks a message for separate topics before it goes to an existing thread. Shadow mode evaluates sends in the background without blocking or routing them.`}
      >
        <SettingsSwitchRow
          label={gt`Pre-send split check`}
          value={mc.enabled}
          disabled={!canWriteSettings || saving}
          onValueChange={(enabled) => void saveMcPatch({ enabled })}
        />
        <SettingsSwitchRow
          label={gt`New-thread live fill`}
          value={mc.newThreadEnabled}
          disabled={!canWriteSettings || saving}
          onValueChange={(newThreadEnabled) => void saveMcPatch({ newThreadEnabled })}
        />
        <SettingsSwitchRow
          label={gt`Shadow mode`}
          value={mc.shadowMode === true}
          disabled={!canWriteSettings || saving}
          onValueChange={(shadowMode) => void saveMcPatch({ shadowMode })}
        />
      </SettingsSection>

      <MagicComposerRoutingSections
        environmentId={shownId}
        mc={mc}
        disabled={!canWriteSettings || saving}
        save={(patch) => void saveMcPatch(patch)}
        guidance={
          <GuidanceSection
            mc={mc}
            disabled={!canWriteSettings || saving}
            save={(patch) => void saveMcPatch(patch)}
          />
        }
      />

      <SettingsSection title={gt`Try it`}>
        <View className="gap-2.5 px-4 py-3">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Button
              size="compact"
              tone={previewMode === "new" ? "primary" : "secondary"}
              label={gt`New thread`}
              onPress={() => {
                setPreviewMode("new");
                setTestResult(null);
              }}
            />
            <Button
              size="compact"
              tone={previewMode === "existing" ? "primary" : "secondary"}
              label={gt`Existing thread`}
              onPress={() => {
                setPreviewMode("existing");
                setTestResult(null);
              }}
            />
          </View>
          <ListRow
            label={gt`Written in`}
            detail={project?.label ?? gt`No projects`}
            disabled={project === undefined}
            onPress={() => setProjectSheetOpen(true)}
          />
          {previewMode === "existing" ? (
            <ListRow
              label={gt`Thread`}
              detail={previewThread?.title ?? gt`No open threads`}
              disabled={previewThreads.length === 0}
              onPress={() => setThreadSheetOpen(true)}
            />
          ) : null}
          <AppTextInput
            multiline
            numberOfLines={3}
            textAlignVertical="top"
            value={testPrompt}
            onChangeText={setTestPrompt}
            placeholder={gt`Paste a multi-topic prompt to preview how Magic Composer evaluates it…`}
            className="min-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
          />
          <View className="flex-row items-center justify-between gap-2">
            <Text className="flex-1 text-2xs text-foreground-muted">
              {gt`This preview never creates a thread or sends a message.`}
            </Text>
            <Button
              size="compact"
              tone="primary"
              label={testBusy ? gt`Checking…` : gt`Preview`}
              disabled={testBusy || environmentId === null || !canPreview}
              onPress={() => void runTryIt()}
            />
          </View>
          {testError ? <Text className="text-xs text-destructive">{testError}</Text> : null}
          {testResult ? (
            <View className="gap-1.5 rounded-xl border border-border-subtle bg-screen px-3 py-2.5">
              <Text className="text-xs font-t3-medium text-foreground">
                {testResult.tasks !== undefined && testResult.tasks.length > 0
                  ? gt`Would route ${{ count: testResult.tasks.length }} tasks`
                  : gt`Would send as-is`}
              </Text>
              <Text className="text-2xs text-foreground-muted">
                {testResult.disposition ?? testResult.outcome}
                {testResult.reason ? ` · ${magicComposerReason(testResult.reason, m)}` : ""}
                {shortRulesRevision(testResult.rulesRevision)
                  ? ` · ${shortRulesRevision(testResult.rulesRevision)}`
                  : ""}
                {testResult.confidence !== undefined
                  ? ` · ${Math.round(testResult.confidence * 100)}%`
                  : testResult.reason === "not_configured"
                    ? ` · ${gt`Set a Decision Engine key in Settings → Decision Engine.`}`
                    : ""}
                {formatLatencyMs(testResult.latencyMs)}
                {testResult.engine ? ` · ${testResult.engine}` : ""}
              </Text>
              <DecisionTraceLines decisions={testResult.decisions} />
              {testResult.text !== undefined ? (
                <Text className="text-xs text-foreground">{testResult.text}</Text>
              ) : null}
              {(testResult.tasks ?? []).map((task) => (
                <Text key={task.id} className="text-xs text-foreground-muted">
                  {`• ${task.title} → ${destinationLabel(task.destination)}`}
                  {task.dependsOn !== undefined && task.dependsOn.length > 0
                    ? ` · ${gt`Depends on ${{ ids: task.dependsOn.join(", ") }}`}`
                    : ""}
                  {task.workspaceStrategy !== undefined ? ` · ${task.workspaceStrategy.type}` : ""}
                </Text>
              ))}
            </View>
          ) : null}
          <View className="gap-1.5 border-t border-border-subtle pt-2.5">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="flex-1 text-2xs text-foreground-muted">
                {gt`Up to 3 recent prompts, at most 2 checks each.`}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={backtestBusy ? gt`Checking…` : gt`Backtest recent threads`}
                disabled={!canRunBacktest || backtestBusy}
                onPress={runRecentBacktest}
              />
            </View>
            {backtestError ? (
              <Text className="text-xs text-destructive">{backtestError}</Text>
            ) : null}
            {backtestResult ? (
              <Text className="text-2xs text-foreground-muted">
                {gt`Matched ${{ matched: backtestResult.matched }} of ${{ count: backtestResult.answered }} answered threads`}
                {` · ${gt`${{ count: backtestResult.replayed }} reviewed`}`}
              </Text>
            ) : null}
          </View>
        </View>
      </SettingsSection>

      <SettingsSection title={gt`Routing history`}>
        <View className="gap-2.5 px-4 py-3">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="flex-1 text-2xs text-foreground-muted">
              {gt`Redacted routing and Shadow Mode traces from your environments.`}
            </Text>
            <Button
              size="compact"
              tone="secondary"
              label={historyBusy ? gt`Loading…` : history !== null ? gt`Refresh` : gt`Load`}
              disabled={historyBusy || machines.length === 0}
              onPress={loadHistory}
            />
          </View>
          {history?.failures.map(({ environmentId: machineId, cause }) => (
            <Text key={machineId} className="text-xs text-destructive">
              {`${machineName(machineId)}: ${formatErrorMessage(cause)}`}
            </Text>
          ))}
          {(() => {
            if (!history) return null;
            const summary = summarizeMagicComposerShadow(
              history.decisions.map(({ entry }) => entry),
            );
            const hasActive = history.decisions.some(({ entry }) => entry.shadow === undefined);
            const visibleDecisions = history.decisions.filter(({ entry }) =>
              historyFilter === "shadow"
                ? entry.shadow !== undefined
                : historyFilter === "active"
                  ? entry.shadow === undefined
                  : true,
            );
            const projectTitle = (machineId: EnvironmentId, projectId: string) =>
              projects.find(
                (candidate) => candidate.environmentId === machineId && candidate.id === projectId,
              )?.title ?? projectId;
            const threadTitle = (machineId: EnvironmentId, threadId: string) =>
              threadShells.find(
                (candidate) => candidate.environmentId === machineId && candidate.id === threadId,
              )?.title;
            return (
              <>
                {summary.total > 0 ? (
                  <View className="gap-2 rounded-xl border border-border-subtle bg-screen px-3 py-2.5">
                    <Text className="text-xs font-t3-medium text-foreground">
                      {summary.agreementRate === null
                        ? gt`Shadow mode · ${{ count: summary.total }} checks`
                        : gt`Shadow agreement: ${{ percent: Math.round(summary.agreementRate * 100) }}% (${{ agreed: summary.agreed }}/${{ answered: summary.agreed + summary.diverged }})`}
                    </Text>
                    <Text className="text-2xs text-foreground-muted">
                      {gt`${{ diverged: summary.diverged }} would reroute`}
                      {summary.errors > 0
                        ? ` · ${gt`${{ errors: summary.errors }} no decision`}`
                        : ""}
                      {summary.multiTaskCount > 0
                        ? ` · ${gt`${{ count: summary.multiTaskCount }} split`}`
                        : ""}
                      {summary.medianLatencyMs !== null
                        ? ` · ${gt`Median ${{ ms: summary.medianLatencyMs }} ms`}`
                        : ""}
                    </Text>
                    {hasActive ? (
                      <View className="flex-row flex-wrap gap-1.5">
                        {(["all", "shadow", "active"] as const).map((mode) => (
                          <Button
                            key={mode}
                            size="compact"
                            tone={historyFilter === mode ? "primary" : "secondary"}
                            label={
                              mode === "all" ? gt`All` : mode === "shadow" ? gt`Shadow` : gt`Active`
                            }
                            onPress={() => setHistoryFilter(mode)}
                          />
                        ))}
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {visibleDecisions.length === 0 ? (
                  <Text className="text-2xs text-foreground-muted">
                    {gt`No routing history yet.`}
                  </Text>
                ) : null}
                {visibleDecisions.map(({ environmentId: machineId, entry }) => {
                  const shadow = entry.shadow;
                  const actualLabel =
                    shadow === undefined
                      ? null
                      : entry.targetKind === "existing"
                        ? gt`${{ thread: (shadow.actualThreadId ? threadTitle(machineId, shadow.actualThreadId) : undefined) ?? gt`This thread` }} (${{ project: projectTitle(machineId, shadow.actualProjectId) }})`
                        : gt`New thread in ${{ project: projectTitle(machineId, shadow.actualProjectId) }}`;
                  return (
                    <View
                      key={`${machineId}:${entry.id}`}
                      className="gap-1 rounded-xl border border-border-subtle bg-screen px-3 py-2.5"
                    >
                      <View className="flex-row flex-wrap items-center justify-between gap-1">
                        <Text className="text-xs font-t3-medium text-foreground">
                          {`${entry.recordedAt} · ${entry.targetKind}`}
                          {entry.source ? ` · ${entry.source}` : ""}
                          {machineIds.length > 1 ? ` · ${machineName(machineId)}` : ""}
                        </Text>
                        {shadow !== undefined ? (
                          <Text
                            className={
                              shadow.agreement === "agree"
                                ? "text-2xs font-t3-medium text-success-foreground"
                                : shadow.agreement === "diverge"
                                  ? "text-2xs font-t3-medium text-warning-foreground"
                                  : "text-2xs font-t3-medium text-destructive"
                            }
                          >
                            {shadow.agreement === "agree"
                              ? gt`Shadow · Matched`
                              : shadow.agreement === "diverge"
                                ? gt`Shadow · Would reroute`
                                : gt`Shadow · No decision`}
                          </Text>
                        ) : null}
                      </View>
                      {actualLabel !== null ? (
                        <Text className="text-2xs text-foreground-muted">
                          {gt`Sent to: ${{ destination: actualLabel }}`}
                        </Text>
                      ) : null}
                      <Text className="text-2xs text-foreground-muted">
                        {entry.disposition ?? entry.outcome}
                        {entry.reason ? ` · ${magicComposerReason(entry.reason, m)}` : ""}
                        {formatLatencyMs(entry.latencyMs)}
                        {shortRulesRevision(entry.rulesRevision)
                          ? ` · ${shortRulesRevision(entry.rulesRevision)}`
                          : ""}
                      </Text>
                      <DecisionTraceLines decisions={entry.decisions} />
                      {entry.tasks.map((task) => {
                        const dest =
                          task.destination._tag === "new"
                            ? gt`New thread in ${{ project: projectTitle(machineId, task.destination.projectId) }}`
                            : destinationLabel(task.destination);
                        return (
                          <Text key={task.id} className="text-xs text-foreground-muted">
                            {`• ${dest}`}
                            {task.modelSelection ? ` · ${task.modelSelection.model}` : ""}
                            {task.dependsOn !== undefined && task.dependsOn.length > 0
                              ? ` · ${gt`Depends on ${{ ids: task.dependsOn.join(", ") }}`}`
                              : ""}
                            {task.workspaceStrategy !== undefined
                              ? ` · ${task.workspaceStrategy.type}`
                              : ""}
                          </Text>
                        );
                      })}
                    </View>
                  );
                })}
              </>
            );
          })()}
        </View>
      </SettingsSection>

      {threadSheetOpen ? (
        <Sheet title={gt`Thread`} onClose={() => setThreadSheetOpen(false)}>
          {previewThreads.map((thread) => (
            <ListChoiceRow
              key={thread.id}
              label={thread.title}
              selected={previewThread?.id === thread.id}
              onPress={() => {
                setPickedThreadId(thread.id);
                setTestResult(null);
                setThreadSheetOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {projectSheetOpen ? (
        <Sheet title={gt`Written in`} onClose={() => setProjectSheetOpen(false)}>
          {testProjects.map((candidate) => (
            <ListChoiceRow
              key={candidate.key}
              label={candidate.label}
              selected={candidate.key === project?.key}
              onPress={() => {
                setPickedProjectKey(candidate.key);
                setTestResult(null);
                setBacktestResult(null);
                setProjectSheetOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
    </>
  );
}
