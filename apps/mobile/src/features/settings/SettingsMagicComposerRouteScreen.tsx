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
  isSecretReference,
  type ProjectId,
  type SettingsSecretValue,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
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
import { useProjects, useThreadShells } from "../../state/entities";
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
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const displayTargets = resolveMobileSettingsTargets(selectedTargets, null);
  const reference = displayTargets[0] ?? null;

  return (
    <SettingsScreen title={gt`Magic Composer`} menus={[environmentMenu]}>
      <ScrollView contentContainerClassName="gap-4 pb-8">
        {displayTargets.length > 1 ? (
          // Project and model IDs belong to one server, so editing several would clobber them.
          <SettingsSection title={gt`Magic Composer`}>
            <Text className="px-4 py-3 text-sm text-foreground">
              {gt`Select one environment from the environment picker at the top right to edit Magic Composer settings.`}
            </Text>
          </SettingsSection>
        ) : (
          <MagicComposerEnvironmentEditor
            key={reference?.environment.environmentId ?? "none"}
            target={reference}
          />
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function MagicComposerEnvironmentEditor(props: {
  readonly target: ReturnType<typeof resolveMobileSettingsTargets>[number] | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const destinationLabel = useDestinationLabel();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const projects = useProjects();
  const threadShells = useThreadShells();

  const reference = props.target;
  const environmentId: EnvironmentId | null = reference?.environment.environmentId ?? null;
  const canWriteSettings = environmentId !== null && writableEnvironments.has(environmentId);

  const mc: MagicComposerSettings =
    reference?.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer;
  const decisionEngine =
    reference?.settings.decisionEngine ?? DEFAULT_SERVER_SETTINGS.decisionEngine;
  const hasKey = (key: SettingsSecretValue) => isSecretReference(key) || key !== "";
  // Jev falls back to Gemini, so either key answers.
  const engineReady =
    hasKey(decisionEngine.geminiKey) ||
    (decisionEngine.engine === "jev" && hasKey(decisionEngine.jevKey));
  const agentModelMissing =
    (mc.pipeline?.includes("agent") ?? false) && mc.agentModelSelection == null;

  const [backtestProjectSheetOpen, setBacktestProjectSheetOpen] = useState(false);
  const [backtestProjectId, setBacktestProjectId] = useState<ProjectId | null>(null);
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
    if (!canWriteSettings || reference === null || saving) return;
    setSaving(true);
    await writeSettings(
      [reference],
      [{ environmentId: reference.environment.environmentId, patch: { magicComposer: patch } }],
    ).finally(() => setSaving(false));
  };

  const runTryIt = async () => {
    if (!environmentId || !canPreview || testBusy) return;
    setTestBusy(true);
    setTestError(null);
    await runAssess({
      environmentId,
      input: {
        text: testPrompt,
        target:
          previewMode === "existing" && previewThread !== undefined
            ? { kind: "existing", threadId: previewThread.id }
            : {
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

  const environmentProjects = projects.filter((project) => project.environmentId === environmentId);
  // Written from a working project, so system projects show up as places to send work.
  const tryItProjectId = (
    environmentProjects.find((project) => !mc.systemProjectIds.includes(project.id)) ??
    environmentProjects[0]
  )?.id;
  const previewThreads = filterSearchableThreads(threadShells).filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.projectId === tryItProjectId &&
      thread.settledOverride !== "settled",
  );
  const previewThread =
    previewThreads.find((thread) => thread.id === pickedThreadId) ?? previewThreads[0];
  const canPreview =
    canAssess &&
    testPrompt.trim().length > 0 &&
    (previewMode === "new" || previewThread !== undefined);
  const backtestProject = environmentProjects.find((project) => project.id === backtestProjectId);
  const canRunBacktest =
    environmentId !== null && backtestProject !== undefined && canWriteSettings && canBacktest;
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
    <>
      <SettingsSection title={gt`Readiness`}>
        {engineReady ? (
          <Text className="px-4 py-3 text-sm text-foreground">{gt`Decision Engine ready`}</Text>
        ) : (
          <ListRow
            label={gt`Decision Engine key missing`}
            detail={gt`Set key`}
            onPress={() =>
              (navigation as { navigate: (name: string) => void }).navigate(
                "SettingsDecisionEngine",
              )
            }
          />
        )}
        <Text className="px-4 pb-3 text-xs text-foreground-muted">
          {gt`${{ count: mc.modelRotation.length }} models`}
        </Text>
        {agentModelMissing ? (
          <Text className="px-4 pb-3 text-xs text-warning-foreground">
            {gt`Choose a fast agent model for Agent stages to run`}
          </Text>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={gt`When it runs`}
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
      </SettingsSection>

      <MagicComposerRoutingSections
        environmentId={environmentId}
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
                  {task.workspaceStrategy !== undefined ? ` · ${task.workspaceStrategy.type}` : ""}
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
                  {task.workspaceStrategy !== undefined ? ` · ${task.workspaceStrategy.type}` : ""}
                </Text>
              ))}
            </View>
          ))}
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
      {backtestProjectSheetOpen ? (
        <Sheet title={gt`Backtest project`} onClose={() => setBacktestProjectSheetOpen(false)}>
          {environmentProjects.map((project) => (
            <ListChoiceRow
              key={project.id}
              label={project.title}
              selected={backtestProjectId === project.id}
              onPress={() => {
                setBacktestProjectId(project.id);
                setBacktestProjectSheetOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
    </>
  );
}
