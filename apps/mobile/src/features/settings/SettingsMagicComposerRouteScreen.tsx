import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerAssessResult,
  type MagicComposerBacktestResult,
  type MagicComposerDecisionTrace,
  type MagicComposerDestination,
  type MagicComposerHistoryEntry,
  type MagicComposerSettings,
  type MagicComposerSettingsPatch,
  type ProjectId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { useProjects } from "../../state/entities";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { MagicComposerRoutingSections } from "./MagicComposerRoutingSections";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

const CONFIDENCE_PERCENT_OPTIONS = [
  0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100,
] as const;

function formatLatencyMs(latencyMs: number): string {
  return ` · ${Math.round(latencyMs)} ms`;
}

function shortRulesRevision(rulesRevision: string | undefined): string | undefined {
  if (rulesRevision === undefined || rulesRevision.length === 0) return undefined;
  return rulesRevision.length <= 8 ? rulesRevision : rulesRevision.slice(0, 8);
}

function destinationLabel(destination: MagicComposerDestination): string {
  if (destination._tag === "thread") return destination.title;
  return destination._tag;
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

function formatErrorMessage(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

export function SettingsMagicComposerRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const projects = useProjects();

  const displayTargets = resolveMobileSettingsTargets(selectedTargets, null);
  const reference = displayTargets[0] ?? null;
  const environmentId: EnvironmentId | null = reference?.environment.environmentId ?? null;
  const canWriteSettings =
    displayTargets.length > 0 &&
    displayTargets.every((target) => writableEnvironments.has(target.environment.environmentId));

  const mc: MagicComposerSettings =
    reference?.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer;

  const [confidenceSheetOpen, setConfidenceSheetOpen] = useState(false);
  const [backtestProjectSheetOpen, setBacktestProjectSheetOpen] = useState(false);
  const [backtestProjectSelection, setBacktestProjectSelection] = useState<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState(mc.instructions);
  const [prevInstructions, setPrevInstructions] = useState(mc.instructions);
  if (prevInstructions !== mc.instructions) {
    setPrevInstructions(mc.instructions);
    setInstructionsDraft(mc.instructions);
  }
  const [projectInstructionsDraft, setProjectInstructionsDraft] = useState(mc.projectInstructions);
  const [prevProjectInstructions, setPrevProjectInstructions] = useState(mc.projectInstructions);
  if (prevProjectInstructions !== mc.projectInstructions) {
    setPrevProjectInstructions(mc.projectInstructions);
    setProjectInstructionsDraft(mc.projectInstructions);
  }
  const [modelInstructionsDraft, setModelInstructionsDraft] = useState(mc.modelInstructions);
  const [prevModelInstructions, setPrevModelInstructions] = useState(mc.modelInstructions);
  if (prevModelInstructions !== mc.modelInstructions) {
    setPrevModelInstructions(mc.modelInstructions);
    setModelInstructionsDraft(mc.modelInstructions);
  }

  const [testPrompt, setTestPrompt] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<MagicComposerAssessResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [backtestBusy, setBacktestBusy] = useState(false);
  const [backtestResult, setBacktestResult] = useState<MagicComposerBacktestResult | null>(null);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<ReadonlyArray<MagicComposerHistoryEntry>>(
    [],
  );
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);

  const canAssess = useAtomValue(magicComposerEnvironment.assess.permissionAtom(environmentId));
  const canBacktest = useAtomValue(magicComposerEnvironment.backtest.permissionAtom(environmentId));
  const canHistory = useAtomValue(magicComposerEnvironment.history.permissionAtom(environmentId));
  const runAssess = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });
  const runBacktest = useAtomCommand(magicComposerEnvironment.backtest, { reportFailure: false });
  const runHistory = useAtomCommand(magicComposerEnvironment.history, { reportFailure: false });

  const saveMcPatch = async (patch: MagicComposerSettingsPatch) => {
    if (!canWriteSettings || displayTargets.length === 0 || saving) return;
    setSaving(true);
    await writeSettings(
      displayTargets,
      displayTargets.map((target) => ({
        environmentId: target.environment.environmentId,
        patch: { magicComposer: patch },
      })),
    ).finally(() => setSaving(false));
  };

  const runTryIt = async () => {
    if (!environmentId || testPrompt.trim().length === 0 || testBusy || !canAssess) return;
    setTestBusy(true);
    setTestError(null);
    await runAssess({
      environmentId,
      input: {
        text: testPrompt,
        target: {
          kind: "new",
          ...(tryItProjectId !== undefined ? { projectId: tryItProjectId } : {}),
        },
        dryRun: true,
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

  const instructionsDirty = instructionsDraft !== mc.instructions;
  const projectInstructionsDirty = projectInstructionsDraft !== mc.projectInstructions;
  const modelInstructionsDirty = modelInstructionsDraft !== mc.modelInstructions;
  const environmentProjects = projects.filter((project) => project.environmentId === environmentId);
  // Written from a working project, so system projects show up as places to send work.
  const tryItProjectId = (
    environmentProjects.find((project) => !mc.systemProjectIds.includes(project.id)) ??
    environmentProjects[0]
  )?.id;
  const backtestProject =
    backtestProjectSelection?.environmentId === environmentId
      ? environmentProjects.find((project) => project.id === backtestProjectSelection.projectId)
      : undefined;
  const canRunBacktest =
    displayTargets.length === 1 &&
    environmentId !== null &&
    backtestProject !== undefined &&
    canWriteSettings &&
    canBacktest;
  const runRecentBacktest = () => {
    if (!canRunBacktest || !environmentId || !backtestProject || backtestBusy) return;
    setBacktestBusy(true);
    setBacktestError(null);
    void runBacktest({ environmentId, input: { projectId: backtestProject.id, limit: 3 } })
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
    if (!environmentId || historyBusy || !canHistory) return;
    setHistoryBusy(true);
    setHistoryError(null);
    void runHistory({ environmentId, input: {} })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setHistoryEntries(outcome.value.entries);
          setHistoryLoaded(true);
        } else {
          setHistoryError(formatErrorMessage(outcome.cause));
        }
      })
      .finally(() => setHistoryBusy(false));
  };

  return (
    <SettingsScreen title={gt`Magic Composer`} menus={[environmentMenu]}>
      <ScrollView contentContainerClassName="gap-4 pb-8">
        <SettingsSection
          title={gt`Magic Composer`}
          footer={gt`Checks a message for separate topics before it goes to an existing thread. On a new draft it can suggest a project and a model.`}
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
          <ListRow
            label={gt`Run on its own above`}
            detail={`${Math.round(mc.autoConfidence * 100)}%`}
            disabled={!canWriteSettings || saving}
            onPress={() => setConfidenceSheetOpen(true)}
          />
        </SettingsSection>

        <SettingsSection title={gt`Routing instructions`}>
          <View className="gap-2 px-4 py-3">
            <AppTextInput
              multiline
              numberOfLines={4}
              maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
              value={instructionsDraft}
              onChangeText={setInstructionsDraft}
              placeholder={gt`Optional guidance for the Decision Engine…`}
              className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <View className="flex-row items-center justify-between">
              <Text className="text-2xs text-foreground-muted">
                {`${instructionsDraft.length} / ${MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}`}
              </Text>
              <View className="flex-row items-center gap-2">
                {instructionsDirty ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Revert`}
                    onPress={() => setInstructionsDraft(mc.instructions)}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="primary"
                  label={gt`Save`}
                  disabled={!instructionsDirty || !canWriteSettings || saving}
                  onPress={() => void saveMcPatch({ instructions: instructionsDraft })}
                />
              </View>
            </View>
          </View>
        </SettingsSection>

        <SettingsSection title={gt`Project instructions`}>
          <View className="gap-2 px-4 py-3">
            <AppTextInput
              multiline
              numberOfLines={4}
              maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
              value={projectInstructionsDraft}
              onChangeText={setProjectInstructionsDraft}
              placeholder={gt`Which project owns which kind of work…`}
              className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <View className="flex-row items-center justify-between">
              <Text className="text-2xs text-foreground-muted">
                {`${projectInstructionsDraft.length} / ${MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}`}
              </Text>
              <View className="flex-row items-center gap-2">
                {projectInstructionsDirty ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Revert`}
                    onPress={() => setProjectInstructionsDraft(mc.projectInstructions)}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="primary"
                  label={gt`Save`}
                  disabled={!projectInstructionsDirty || !canWriteSettings || saving}
                  onPress={() =>
                    void saveMcPatch({ projectInstructions: projectInstructionsDraft })
                  }
                />
              </View>
            </View>
          </View>
        </SettingsSection>

        <SettingsSection title={gt`Model instructions`}>
          <View className="gap-2 px-4 py-3">
            <AppTextInput
              multiline
              numberOfLines={4}
              maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
              value={modelInstructionsDraft}
              onChangeText={setModelInstructionsDraft}
              placeholder={gt`How to pick a model and effort for a new thread…`}
              className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <View className="flex-row items-center justify-between">
              <Text className="text-2xs text-foreground-muted">
                {`${modelInstructionsDraft.length} / ${MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}`}
              </Text>
              <View className="flex-row items-center gap-2">
                {modelInstructionsDirty ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Revert`}
                    onPress={() => setModelInstructionsDraft(mc.modelInstructions)}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="primary"
                  label={gt`Save`}
                  disabled={!modelInstructionsDirty || !canWriteSettings || saving}
                  onPress={() => void saveMcPatch({ modelInstructions: modelInstructionsDraft })}
                />
              </View>
            </View>
          </View>
        </SettingsSection>

        <MagicComposerRoutingSections
          environmentId={environmentId}
          mc={mc}
          disabled={!canWriteSettings || saving}
          save={(patch) => void saveMcPatch(patch)}
        />

        <SettingsSection title={gt`Try it`}>
          <View className="gap-2.5 px-4 py-3">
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
                disabled={
                  testBusy || testPrompt.trim().length === 0 || environmentId === null || !canAssess
                }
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
                  {testResult.reason ? ` · ${testResult.reason}` : ""}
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
                {(testResult.tasks ?? []).map((task) => (
                  <Text key={task.id} className="text-xs text-foreground-muted">
                    {`• ${task.title} → ${destinationLabel(task.destination)}`}
                    {task.dependsOn !== undefined && task.dependsOn.length > 0
                      ? ` · ${gt`Depends on ${{ ids: task.dependsOn.join(", ") }}`}`
                      : ""}
                    {task.workspaceStrategy !== undefined
                      ? ` · ${task.workspaceStrategy.type}`
                      : ""}
                  </Text>
                ))}
              </View>
            ) : null}
            <View className="gap-1.5 border-t border-border-subtle pt-2.5">
              <ListRow
                label={gt`Backtest project`}
                detail={backtestProject?.title ?? gt`Choose a project`}
                disabled={
                  !canWriteSettings || environmentId === null || environmentProjects.length === 0
                }
                onPress={() => setBacktestProjectSheetOpen(true)}
              />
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
                {gt`Redacted routing traces from this environment.`}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={historyBusy ? gt`Loading…` : historyLoaded ? gt`Refresh` : gt`Load`}
                disabled={historyBusy || environmentId === null || !canHistory}
                onPress={loadHistory}
              />
            </View>
            {historyError ? <Text className="text-xs text-destructive">{historyError}</Text> : null}
            {historyLoaded && historyEntries.length === 0 ? (
              <Text className="text-2xs text-foreground-muted">{gt`No routing history yet.`}</Text>
            ) : null}
            {historyEntries.map((entry) => (
              <View
                key={entry.id}
                className="gap-1 rounded-xl border border-border-subtle bg-screen px-3 py-2.5"
              >
                <Text className="text-xs font-t3-medium text-foreground">
                  {`${entry.recordedAt} · ${entry.targetKind}`}
                  {entry.source ? ` · ${entry.source}` : ""}
                </Text>
                <Text className="text-2xs text-foreground-muted">
                  {entry.disposition ?? entry.outcome}
                  {entry.reason ? ` · ${entry.reason}` : ""}
                  {formatLatencyMs(entry.latencyMs)}
                  {shortRulesRevision(entry.rulesRevision)
                    ? ` · ${shortRulesRevision(entry.rulesRevision)}`
                    : ""}
                </Text>
                <DecisionTraceLines decisions={entry.decisions} />
                {entry.tasks.map((task) => (
                  <Text key={task.id} className="text-xs text-foreground-muted">
                    {`• ${destinationLabel(task.destination)}`}
                    {task.modelSelection ? ` · ${task.modelSelection.model}` : ""}
                    {task.dependsOn !== undefined && task.dependsOn.length > 0
                      ? ` · ${gt`Depends on ${{ ids: task.dependsOn.join(", ") }}`}`
                      : ""}
                    {task.workspaceStrategy !== undefined
                      ? ` · ${task.workspaceStrategy.type}`
                      : ""}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </SettingsSection>
      </ScrollView>

      {confidenceSheetOpen ? (
        <Sheet title={gt`Run on its own above`} onClose={() => setConfidenceSheetOpen(false)}>
          {CONFIDENCE_PERCENT_OPTIONS.map((pct) => (
            <ListChoiceRow
              key={pct}
              label={`${pct}%`}
              selected={Math.round(mc.autoConfidence * 100) === pct}
              onPress={() => {
                void saveMcPatch({ autoConfidence: pct / 100 });
                setConfidenceSheetOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {backtestProjectSheetOpen ? (
        <Sheet title={gt`Backtest project`} onClose={() => setBacktestProjectSheetOpen(false)}>
          {environmentProjects.map((project) => (
            <ListChoiceRow
              key={project.id}
              label={project.title}
              selected={
                backtestProjectSelection?.environmentId === environmentId &&
                backtestProjectSelection.projectId === project.id
              }
              onPress={() => {
                if (environmentId !== null) {
                  setBacktestProjectSelection({ environmentId, projectId: project.id });
                }
                setBacktestProjectSheetOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
    </SettingsScreen>
  );
}
