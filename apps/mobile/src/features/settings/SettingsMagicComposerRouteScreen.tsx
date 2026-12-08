import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { resolveTopGitTitle } from "@t3tools/client-runtime/state/top-git";
import {
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  TOP_GIT_MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  type EnvironmentId,
  type ThreadId,
  type TopGitDryRunIntakeResult,
  type TopGitIntakeHistoryAction,
  type TopGitIntakeHistoryEntry,
  type TopGitIntakeHistoryStatusSummary,
  type TopGitMagicComposerSettings,
  type TopGitMagicComposerSplitMode,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView as HorizontalScrollView, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { useEnvironmentsWithScope } from "../../state/session";
import { topGitEnvironment, useTopGitTitleMode } from "../../state/topGit";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

const HISTORY_ACTION_FILTERS: ReadonlyArray<TopGitIntakeHistoryAction | "all"> = [
  "all",
  "split",
  "awaiting-confirm",
  "created",
  "attached",
  "chat-only",
  "kept-in-thread",
  "dismissed",
  "deferred",
];

const CONFIDENCE_PERCENT_OPTIONS = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100] as const;

function formatPercent(value: number | undefined): string {
  return value === undefined ? "" : `${Math.round(value * 100)}%`;
}

function formatLatencyMs(latencyMs: number | undefined): string {
  return latencyMs === undefined ? "" : ` · ${Math.round(latencyMs)} ms`;
}

function formatErrorMessage(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

function useMobileMagicComposerLabels() {
  const gt = useGT();
  const actionLabel = (action: TopGitIntakeHistoryAction) => {
    switch (action) {
      case "split":
        return gt`Split topics`;
      case "awaiting-confirm":
        return gt`Quick confirm`;
      case "created":
        return gt`New task`;
      case "attached":
        return gt`Attached`;
      case "chat-only":
        return gt`Chat only`;
      case "kept-in-thread":
        return gt`Kept in thread`;
      case "dismissed":
        return gt`Skipped`;
      case "deferred":
        return gt`Pending retry`;
      case "ignored":
        return gt`Ignored`;
    }
  };
  const questionLabel = (id: string, fallback: string) => {
    if (id === "routing") return gt`Route to new task, existing task, or chat only?`;
    if (id === "kind") return gt`Technical auto-verify or owner decision?`;
    if (id === "split") return gt`Split into independent threads and tasks?`;
    return fallback;
  };
  const answerLabel = (answer: string | null) => {
    if (answer === null) return "...";
    if (answer === "new_task") return gt`New task`;
    if (answer === "chat_only") return gt`Chat only`;
    if (answer === "technical") return gt`Technical`;
    if (answer === "product-decision") return gt`Owner decision`;
    if (answer === "multi_topic_split") return gt`Split topics`;
    if (answer === "single_topic") return gt`Single topic`;
    if (answer.startsWith("attach:")) {
      return `${gt`Attach task`} ${answer.slice("attach:".length)}`;
    }
    return answer;
  };
  const splitModeLabel = (mode: TopGitMagicComposerSplitMode) => {
    if (mode === "auto") return gt`Auto-split high confidence`;
    if (mode === "confirm") return gt`Always ask to confirm`;
    return gt`Off (never split)`;
  };
  return { actionLabel, questionLabel, answerLabel, splitModeLabel };
}

function StatusRow({ status }: { readonly status: TopGitIntakeHistoryStatusSummary | null }) {
  const gt = useGT();
  if (status === null) return null;

  const engines: string[] = [];
  if (status.hasJevKey) engines.push("Jev");
  if (status.hasGeminiKey) engines.push("Gemini");

  let message: string;
  if (!status.topGitConfigured) {
    message = gt`Top Git repository path is not configured on this server.`;
  } else if (engines.length === 0) {
    message = gt`No Decision Engine key is configured (TOP_GIT_JEV_KEY or TOP_GIT_GEMINI_KEY).`;
  } else if (!status.enabled) {
    message = gt`Paused. Turn Magic Composer on to triage new messages via ${{ engines: engines.join(" → ") }}.`;
  } else {
    message = gt`Active via ${{ engines: engines.join(" → ") }}.`;
  }

  return (
    <View className="gap-1.5 px-4 py-3">
      <Text className="text-xs text-foreground">{message}</Text>
      <Text className="text-2xs text-foreground-muted">
        {gt`${{ count: status.totalCount }} recorded`}
        {status.awaitingConfirmCount > 0
          ? ` · ${gt`${{ count: status.awaitingConfirmCount }} awaiting confirm`}`
          : ""}
        {status.pendingRetryCount > 0
          ? ` · ${gt`${{ count: status.pendingRetryCount }} pending retry`}`
          : ""}
      </Text>
    </View>
  );
}

function MobileHistoryAndStatus({
  environmentId,
  onJumpToThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly onJumpToThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const { actionLabel, questionLabel, answerLabel } = useMobileMagicComposerLabels();
  const { mode: titleMode } = useTopGitTitleMode();
  const searchRef = useRef<TextInputInstance | null>(null);
  const [actionFilter, setActionFilter] = useState<TopGitIntakeHistoryAction | "all">("all");
  const [historyQuery, setHistoryQuery] = useState("");
  const [expanded, setExpanded] = useState<TopGitIntakeHistoryEntry | null>(null);
  const [clearing, setClearing] = useState(false);

  const historyAtom = topGitEnvironment.intakeHistory({
    environmentId,
    input: {
      ...(actionFilter !== "all" ? { action: actionFilter } : {}),
      ...(historyQuery.trim().length > 0 ? { query: historyQuery.trim() } : {}),
      limit: 100,
    },
  });
  const historyResult = useAtomValue(historyAtom);
  const refreshHistory = useAtomRefresh(historyAtom);
  const historyData = AsyncResult.getOrElse(historyResult, () => null);
  const status = historyData?.status ?? null;
  const entries = historyData?.entries ?? [];

  const canClear = useAtomValue(topGitEnvironment.clearIntakeHistory.permissionAtom(environmentId));
  const clearCommand = useAtomCommand(topGitEnvironment.clearIntakeHistory, {
    reportFailure: true,
  });

  const handleClearHistory = () => {
    if (!canClear || clearing) return;
    Dialog.alert(
      gt`Clear Magic Composer history?`,
      gt`Past routing records will be removed from history without re-triggering old messages.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Clear`,
          style: "destructive",
          onPress: () => {
            setClearing(true);
            void clearCommand({ environmentId, input: {} })
              .then((outcome) => {
                if (outcome._tag === "Success") {
                  refreshHistory();
                }
              })
              .finally(() => setClearing(false));
          },
        },
      ],
    );
  };

  return (
    <>
      <SettingsSection title={gt`Status`}>
        <StatusRow status={status} />
      </SettingsSection>

      <SettingsSection title={gt`Routing history`}>
        <View className="gap-2.5 px-4 py-3">
          <SearchField
            inputRef={searchRef}
            value={historyQuery}
            onChangeText={setHistoryQuery}
            placeholder={gt`Search prompts or decision IDs`}
            accessibilityLabel={gt`Search Magic Composer history`}
            clearAccessibilityLabel={gt`Clear search`}
          />
          <HorizontalScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-1.5"
          >
            {HISTORY_ACTION_FILTERS.map((filter) => (
              <Chip
                key={filter}
                size="small"
                selected={actionFilter === filter}
                label={filter === "all" ? gt`All` : actionLabel(filter)}
                onPress={() => setActionFilter(filter)}
              />
            ))}
          </HorizontalScrollView>
          <View className="flex-row items-center gap-2">
            <Chip
              size="small"
              label={gt`Refresh`}
              disabled={historyResult.waiting}
              onPress={() => refreshHistory()}
            />
            <Chip
              size="small"
              label={gt`Clear`}
              disabled={clearing || !canClear || (status?.totalCount ?? 0) === 0}
              onPress={handleClearHistory}
            />
          </View>
        </View>

        {historyResult._tag === "Failure" ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-destructive">
              {formatErrorMessage(historyResult.cause)}
            </Text>
          </View>
        ) : historyResult.waiting && historyData === null ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">{gt`Loading routing history…`}</Text>
          </View>
        ) : entries.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {historyQuery.trim().length > 0 || actionFilter !== "all"
                ? gt`No routing entries match your filter.`
                : gt`No Magic Composer routing decisions recorded yet.`}
            </Text>
          </View>
        ) : (
          entries.map((entry) => (
            <ListRow
              key={entry.sourceEventId}
              label={
                entry.promptText ||
                entry.topics[0]?.title ||
                entry.decisionId ||
                entry.sourceEventId
              }
              description={`${actionLabel(entry.action)}${
                entry.confidence !== undefined ? ` · ${formatPercent(entry.confidence)}` : ""
              }${entry.projectLabel ? ` · ${entry.projectLabel}` : ""}${
                entry.engine ? ` · ${entry.engine}` : ""
              }`}
              detail={new Date(entry.updatedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
              onPress={() => setExpanded(entry)}
            />
          ))
        )}
      </SettingsSection>

      {expanded !== null ? (
        <Sheet
          title={`${actionLabel(expanded.action)} · ${new Date(expanded.updatedAt).toLocaleString()}`}
          onClose={() => setExpanded(null)}
        >
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-4 pt-3 pb-8"
          >
            {expanded.promptText ? (
              <View className="rounded-xl border border-border-subtle bg-screen p-3">
                <Text className="text-xs text-foreground">{expanded.promptText}</Text>
              </View>
            ) : null}

            <View className="gap-1.5">
              {expanded.projectLabel ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Project`}: {expanded.projectLabel}
                </Text>
              ) : null}
              {expanded.engine ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Decision Engine`}: {expanded.engine}
                  {expanded.model ? ` (${expanded.model})` : ""}
                  {formatLatencyMs(expanded.latencyMs)}
                </Text>
              ) : null}
              {expanded.confidence !== undefined ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Confidence`}: {formatPercent(expanded.confidence)}
                </Text>
              ) : null}
              {expanded.decisionId ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Decision ID`}: {expanded.decisionId}
                </Text>
              ) : null}
              {expanded.attachedTaskId ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Attached task`}: {expanded.attachedTaskId}
                </Text>
              ) : null}
              {expanded.lastError ? (
                <Text className="text-xs text-destructive">
                  {gt`Last error`}: {expanded.lastError}
                </Text>
              ) : null}
            </View>

            {expanded.questions.length > 0 ? (
              <View className="gap-1.5 border-t border-border-subtle pt-3">
                <Text className="text-xs font-t3-semibold text-foreground">
                  {gt`Decision checks`}
                </Text>
                {expanded.questions.map((item) => (
                  <View key={item.id} className="flex-row items-center justify-between gap-2">
                    <Text
                      className="min-w-0 flex-1 text-2xs text-foreground-muted"
                      numberOfLines={1}
                    >
                      {questionLabel(item.id, item.question)}
                    </Text>
                    <Text className="text-2xs font-t3-medium text-foreground">
                      {answerLabel(item.answer)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            {expanded.topics.length > 0 ? (
              <View className="gap-2 border-t border-border-subtle pt-3">
                <Text className="text-xs font-t3-semibold text-foreground">{gt`Split topics`}</Text>
                {expanded.topics.map((topic) => (
                  <View key={topic.id} className="flex-row items-center justify-between gap-2">
                    <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={2}>
                      {resolveTopGitTitle(topic, titleMode)}
                    </Text>
                    {topic.targetThreadId ? (
                      <Chip
                        size="small"
                        label={gt`Open thread`}
                        onPress={() => {
                          setExpanded(null);
                          onJumpToThread(topic.targetThreadId!);
                        }}
                      />
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}

            {expanded.sourceThreadId !== null || expanded.createdThreadIds.length > 0 ? (
              <View className="flex-row flex-wrap gap-2 border-t border-border-subtle pt-3">
                {expanded.sourceThreadId ? (
                  <Chip
                    size="small"
                    label={gt`Source thread`}
                    onPress={() => {
                      setExpanded(null);
                      onJumpToThread(expanded.sourceThreadId!);
                    }}
                  />
                ) : null}
                {expanded.createdThreadIds.map((threadId, index) => (
                  <Chip
                    key={threadId}
                    size="small"
                    selected
                    label={
                      expanded.createdThreadIds.length === 1
                        ? gt`Open split thread`
                        : gt`Split thread ${{ number: index + 1 }}`
                    }
                    onPress={() => {
                      setExpanded(null);
                      onJumpToThread(threadId);
                    }}
                  />
                ))}
              </View>
            ) : null}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

export function SettingsMagicComposerRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const openThread = useOpenThread();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const { actionLabel, questionLabel, answerLabel, splitModeLabel } =
    useMobileMagicComposerLabels();
  const { mode: titleMode } = useTopGitTitleMode();

  const displayTargets = resolveMobileSettingsTargets(selectedTargets, null);
  const reference = displayTargets[0] ?? null;
  const environmentId: EnvironmentId | null = reference?.environment.environmentId ?? null;
  const canWriteSettings =
    displayTargets.length > 0 &&
    displayTargets.every((target) => writableEnvironments.has(target.environment.environmentId));

  const topGitSettings = reference?.settings.topGit ?? DEFAULT_SERVER_SETTINGS.topGit;
  const magicComposer = topGitSettings.magicComposer;

  const [panel, setPanel] = useState<
    "splitMode" | "minConfidence" | "autoSplitConfidence" | "instructions" | null
  >(null);
  const [instructionsDraft, setInstructionsDraft] = useState(magicComposer.instructions);
  const [saving, setSaving] = useState(false);

  const [testPrompt, setTestPrompt] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<TopGitDryRunIntakeResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const canDryRun = useAtomValue(topGitEnvironment.dryRunIntake.permissionAtom(environmentId));
  const dryRunCommand = useAtomCommand(topGitEnvironment.dryRunIntake, { reportFailure: false });

  const saveTopGitPatch = async (patch: {
    readonly personalView?: boolean;
    readonly magicComposer?: Partial<TopGitMagicComposerSettings>;
  }) => {
    if (!canWriteSettings || displayTargets.length === 0 || saving) return;
    setSaving(true);
    try {
      await writeSettings(
        displayTargets,
        displayTargets.map((target) => ({
          environmentId: target.environment.environmentId,
          patch: { topGit: patch },
        })),
      );
    } finally {
      setSaving(false);
    }
  };

  const runDryRun = async () => {
    const trimmed = testPrompt.trim();
    if (!environmentId || trimmed.length === 0 || testBusy || !canDryRun) return;
    setTestBusy(true);
    setTestError(null);
    try {
      const outcome = await dryRunCommand({ environmentId, input: { text: trimmed } });
      if (outcome._tag === "Success") {
        setTestResult(outcome.value);
      } else {
        setTestResult(null);
        setTestError(formatErrorMessage(outcome.cause));
      }
    } finally {
      setTestBusy(false);
    }
  };

  const jumpToThread = (threadId: ThreadId) => {
    if (!environmentId) return;
    openThread({ environmentId: String(environmentId), threadId: String(threadId) });
  };

  const minPercent = Math.round(magicComposer.minConfidence * 100);
  const autoSplitPercent = Math.round(magicComposer.autoSplitConfidence * 100);

  return (
    <SettingsScreen title={gt`Magic Composer`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        <SettingsSection
          title={gt`Routing`}
          footer={gt`Magic Composer triages sent messages to track Top Git tasks and split independent topics into dedicated threads.`}
        >
          <SettingsSwitchRow
            label={gt`Enable Magic Composer`}
            value={magicComposer.enabled}
            disabled={!canWriteSettings || saving}
            onValueChange={(enabled) => void saveTopGitPatch({ magicComposer: { enabled } })}
          />
          <ListRow
            label={gt`Multi-topic splitting`}
            detail={splitModeLabel(magicComposer.splitMode)}
            disabled={!canWriteSettings || saving}
            onPress={() => setPanel("splitMode")}
          />
          <ListRow
            label={gt`Minimum confidence`}
            detail={`${minPercent}%`}
            disabled={!canWriteSettings || saving}
            onPress={() => setPanel("minConfidence")}
          />
          {magicComposer.splitMode === "auto" ? (
            <ListRow
              label={gt`Auto-split confidence`}
              detail={`${autoSplitPercent}%`}
              disabled={!canWriteSettings || saving}
              onPress={() => setPanel("autoSplitConfidence")}
            />
          ) : null}
          <SettingsSwitchRow
            label={gt`Isolate split threads in worktrees`}
            value={magicComposer.splitWorktrees}
            disabled={!canWriteSettings || saving}
            onValueChange={(splitWorktrees) =>
              void saveTopGitPatch({ magicComposer: { splitWorktrees } })
            }
          />
          <ListRow
            label={gt`Routing instructions`}
            detail={magicComposer.instructions.trim() ? gt`Set` : gt`None`}
            description={magicComposer.instructions.trim() || undefined}
            disabled={!canWriteSettings || saving}
            onPress={() => {
              setInstructionsDraft(magicComposer.instructions);
              setPanel("instructions");
            }}
          />
        </SettingsSection>

        <SettingsSection
          title={gt`Top Git`}
          footer={gt`Use Top Git as your default Pull Requests view and keep git actions local-first on this server.`}
        >
          <SettingsSwitchRow
            label={gt`Top Git personal view`}
            value={topGitSettings.personalView}
            disabled={!canWriteSettings || saving}
            onValueChange={(personalView) => void saveTopGitPatch({ personalView })}
          />
        </SettingsSection>

        <SettingsSection title={gt`Test routing`}>
          <View className="gap-3 px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {gt`Evaluate a sample prompt with your current rules without creating tasks or threads.`}
            </Text>
            <AppTextInput
              multiline
              numberOfLines={3}
              textAlignVertical="top"
              placeholder={gt`Try a single request or multi-topic prompt…`}
              value={testPrompt}
              onChangeText={setTestPrompt}
              className="min-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <View className="flex-row justify-end">
              <Button
                label={testBusy ? gt`Routing…` : gt`Test route`}
                disabled={
                  testBusy || testPrompt.trim().length === 0 || environmentId === null || !canDryRun
                }
                onPress={() => void runDryRun()}
              />
            </View>
            {testError ? <Text className="text-xs text-destructive">{testError}</Text> : null}
            {testResult ? (
              <View className="gap-2 rounded-xl border border-border-subtle bg-screen p-3">
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <Text className="text-xs font-t3-semibold text-foreground">
                    {actionLabel(testResult.predictedAction)} · {answerLabel(testResult.kind)} (
                    {formatPercent(testResult.confidence)})
                  </Text>
                  <Text className="text-2xs text-foreground-muted">
                    {testResult.engine}
                    {formatLatencyMs(testResult.latencyMs)}
                  </Text>
                </View>
                {testResult.questions.map((item) => (
                  <View key={item.id} className="flex-row items-center justify-between gap-2">
                    <Text
                      className="min-w-0 flex-1 text-2xs text-foreground-muted"
                      numberOfLines={1}
                    >
                      {questionLabel(item.id, item.question)}
                    </Text>
                    <Text className="text-2xs font-t3-medium text-foreground">
                      {answerLabel(item.answer)}
                    </Text>
                  </View>
                ))}
                {testResult.topics.length >= 2 ? (
                  <View className="gap-1 border-t border-border-subtle pt-1.5">
                    {testResult.topics.map((topic) => (
                      <View key={topic.id} className="flex-row items-center justify-between gap-2">
                        <Text
                          className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                          numberOfLines={1}
                        >
                          {resolveTopGitTitle(topic, titleMode)}
                        </Text>
                        <Text className="text-2xs text-foreground-muted">
                          {topic.targetAction === "new-thread"
                            ? gt`New thread`
                            : topic.targetAction === "attach-task"
                              ? gt`Attach task`
                              : gt`This thread`}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        </SettingsSection>

        {environmentId !== null ? (
          <MobileHistoryAndStatus environmentId={environmentId} onJumpToThread={jumpToThread} />
        ) : (
          <SettingsSection title={gt`Routing history`}>
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {gt`Connect to an environment to inspect Magic Composer routing history.`}
              </Text>
            </View>
          </SettingsSection>
        )}
      </ScrollView>

      {panel !== null ? (
        <Sheet
          title={
            panel === "splitMode"
              ? gt`Multi-topic splitting`
              : panel === "minConfidence"
                ? gt`Minimum confidence`
                : panel === "autoSplitConfidence"
                  ? gt`Auto-split confidence`
                  : gt`Routing instructions`
          }
          onClose={() => setPanel(null)}
        >
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-2 px-4 pt-3 pb-8"
            keyboardShouldPersistTaps="handled"
          >
            {panel === "splitMode" ? (
              <SettingsSection>
                {(["auto", "confirm", "off"] as const).map((mode) => (
                  <ListChoiceRow
                    key={mode}
                    selected={magicComposer.splitMode === mode}
                    label={splitModeLabel(mode)}
                    onPress={() => {
                      setPanel(null);
                      void saveTopGitPatch({ magicComposer: { splitMode: mode } });
                    }}
                  />
                ))}
              </SettingsSection>
            ) : panel === "minConfidence" ? (
              <SettingsSection>
                {CONFIDENCE_PERCENT_OPTIONS.filter((pct) => pct <= 95).map((pct) => (
                  <ListChoiceRow
                    key={pct}
                    selected={minPercent === pct}
                    label={`${pct}%`}
                    onPress={() => {
                      const next = pct / 100;
                      setPanel(null);
                      void saveTopGitPatch({
                        magicComposer: {
                          minConfidence: next,
                          ...(magicComposer.autoSplitConfidence < next
                            ? { autoSplitConfidence: next }
                            : {}),
                        },
                      });
                    }}
                  />
                ))}
              </SettingsSection>
            ) : panel === "autoSplitConfidence" ? (
              <SettingsSection>
                {CONFIDENCE_PERCENT_OPTIONS.filter((pct) => pct >= minPercent).map((pct) => (
                  <ListChoiceRow
                    key={pct}
                    selected={autoSplitPercent === pct}
                    label={`${pct}%`}
                    onPress={() => {
                      setPanel(null);
                      void saveTopGitPatch({ magicComposer: { autoSplitConfidence: pct / 100 } });
                    }}
                  />
                ))}
              </SettingsSection>
            ) : (
              <View className="gap-3">
                <AppTextInput
                  multiline
                  numberOfLines={5}
                  maxLength={TOP_GIT_MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
                  textAlignVertical="top"
                  placeholder={gt`Optional guidance for the Decision Engine…`}
                  value={instructionsDraft}
                  onChangeText={setInstructionsDraft}
                  className="min-h-32 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
                <Button
                  label={gt`Save instructions`}
                  disabled={saving}
                  onPress={() => {
                    setPanel(null);
                    void saveTopGitPatch({ magicComposer: { instructions: instructionsDraft } });
                  }}
                />
              </View>
            )}
          </ScrollView>
        </Sheet>
      ) : null}
    </SettingsScreen>
  );
}
