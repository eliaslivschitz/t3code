import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { resolveTopGitTitle } from "@t3tools/client-runtime/state/top-git";
import {
  DEFAULT_TOP_GIT_MAGIC_COMPOSER_SETTINGS,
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
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  SplitIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useQuietThreadShell } from "../../state/entities";
import { topGitEnvironment, useTopGitTitleMode } from "../../state/topGit";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };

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

function useMagicComposerLabels() {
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

function HistoryThreadLink({
  environmentId,
  threadId,
  fallbackLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly fallbackLabel?: string;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useQuietThreadShell(ref)?.title.trim();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="inline-flex max-w-60 items-center gap-1 truncate rounded-md border border-border px-1.5 py-0.5 text-2xs text-foreground hover:bg-accent/50"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="truncate">{title || fallbackLabel || gt`Open thread`}</span>
      <ExternalLinkIcon className="size-2.5 shrink-0 text-muted-foreground" />
    </Link>
  );
}

function StatusSummaryRow({
  status,
}: {
  readonly status: TopGitIntakeHistoryStatusSummary | null;
}) {
  const gt = useGT();
  if (status === null) return null;

  let tone: "ok" | "idle" | "bad" = "ok";
  let text: string;
  const engines: string[] = [];
  if (status.hasJevKey) engines.push("Jev");
  if (status.hasGeminiKey) engines.push("Gemini");

  if (!status.topGitConfigured) {
    tone = "bad";
    text = gt`Top Git repository path is not configured on this server.`;
  } else if (engines.length === 0) {
    tone = "bad";
    text = gt`No Decision Engine key is configured (TOP_GIT_JEV_KEY or TOP_GIT_GEMINI_KEY).`;
  } else if (!status.enabled) {
    tone = "idle";
    text = gt`Paused. Turn Magic Composer on to triage new messages via ${{ engines: engines.join(" → ") }}.`;
  } else {
    tone = "ok";
    text = gt`Active via ${{ engines: engines.join(" → ") }}.`;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
      <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <span
          className={
            tone === "ok"
              ? "size-2 shrink-0 rounded-full bg-success"
              : tone === "bad"
                ? "size-2 shrink-0 rounded-full bg-destructive"
                : "size-2 shrink-0 rounded-full bg-muted-foreground"
          }
        />
        <span>{text}</span>
      </div>
      <div className="flex items-center gap-2 text-2xs text-muted-foreground tabular-nums">
        <span>{gt`${{ count: status.totalCount }} recorded`}</span>
        {status.awaitingConfirmCount > 0 ? (
          <span className="rounded-full border border-border px-1.5 py-0.5 text-foreground">
            {gt`${{ count: status.awaitingConfirmCount }} awaiting confirm`}
          </span>
        ) : null}
        {status.pendingRetryCount > 0 ? (
          <span className="rounded-full border border-destructive/40 px-1.5 py-0.5 text-destructive">
            {gt`${{ count: status.pendingRetryCount }} pending retry`}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function MagicComposerInstructionsField({
  value,
  onSave,
}: {
  readonly value: string;
  readonly onSave: (next: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(value);
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    setDraft(value);
  }
  const dirty = draft !== value;

  return (
    <div className="space-y-2 px-4 pb-3">
      <Textarea
        aria-label={gt`Routing instructions`}
        rows={4}
        maxLength={TOP_GIT_MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
        placeholder={gt`Optional guidance for the Decision Engine, e.g. "Keep quick questions in the same thread. Split independent features or bug fixes into separate threads."`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs text-muted-foreground tabular-nums">
          {draft.length.toLocaleString()} /{" "}
          {TOP_GIT_MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS.toLocaleString()}
        </span>
        <div className="flex items-center gap-1.5">
          {dirty ? (
            <Button size="xs" variant="ghost" onClick={() => setDraft(value)}>
              <T>Revert</T>
            </Button>
          ) : null}
          <Button size="xs" disabled={!dirty} onClick={() => onSave(draft)}>
            <T>Save instructions</T>
          </Button>
        </div>
      </div>
    </div>
  );
}

function DryRunTestSection({ environmentId }: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const { actionLabel, questionLabel, answerLabel } = useMagicComposerLabels();
  const { mode: titleMode } = useTopGitTitleMode();
  const canDryRun = useAtomValue(topGitEnvironment.dryRunIntake.permissionAtom(environmentId));
  const dryRunCommand = useAtomCommand(topGitEnvironment.dryRunIntake, { reportFailure: false });
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TopGitDryRunIntakeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runDryRun = async () => {
    const trimmed = prompt.trim();
    if (!environmentId || trimmed.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await dryRunCommand({
        environmentId,
        input: { text: trimmed },
      });
      if (outcome._tag === "Success") {
        setResult(outcome.value);
      } else {
        setResult(null);
        setError(formatErrorMessage(outcome.cause));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection id="magic-composer-test" title={gt`Test routing`}>
      <div className="space-y-3 px-4 py-3">
        <p className="text-xs text-muted-foreground">
          <T>
            Run a sample prompt through your current Magic Composer rules without creating tasks or
            threads.
          </T>
        </p>
        <div className="space-y-2">
          <Textarea
            aria-label={gt`Sample prompt to test`}
            rows={3}
            placeholder={gt`Try a single request or a multi-topic prompt, e.g. "Fix the sidebar scroll jump. Also add keyboard navigation to settings."`}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey) &&
                !busy &&
                prompt.trim().length > 0 &&
                environmentId !== null &&
                canDryRun
              ) {
                event.preventDefault();
                void runDryRun();
              }
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              disabled={busy || prompt.trim().length === 0 || environmentId === null || !canDryRun}
              onClick={() => void runDryRun()}
            >
              <SplitIcon className="size-3.5" />
              {busy ? gt`Routing…` : gt`Test route`}
            </Button>
          </div>
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        {result ? (
          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full border border-border bg-card px-2 py-0.5 font-medium text-foreground">
                  {actionLabel(result.predictedAction)}
                </span>
                <span className="rounded-full border border-border px-2 py-0.5 text-2xs text-muted-foreground">
                  {answerLabel(result.kind)}
                </span>
                <span className="font-mono text-2xs text-muted-foreground">
                  {formatPercent(result.confidence)}
                </span>
              </div>
              <span className="font-mono text-2xs text-muted-foreground">
                {result.engine} ({result.model}){formatLatencyMs(result.latencyMs)}
              </span>
            </div>
            {result.attachedTaskId ? (
              <p className="text-2xs text-muted-foreground">
                {gt`Target task`}: <span className="font-mono">{result.attachedTaskId}</span>
              </p>
            ) : null}
            {result.questions.length > 0 ? (
              <div className="space-y-1 border-t border-border/60 pt-2">
                {result.questions.map((item) => (
                  <div key={item.id} className="flex items-baseline justify-between gap-2 text-2xs">
                    <span className="min-w-0 truncate text-muted-foreground">
                      {questionLabel(item.id, item.question)}
                    </span>
                    <span className="shrink-0 font-mono text-foreground">
                      {answerLabel(item.answer)}
                      {item.confidence !== undefined ? ` (${formatPercent(item.confidence)})` : ""}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            {result.topics.length >= 2 ? (
              <div className="space-y-1 border-t border-border/60 pt-2">
                {result.topics.map((topic) => (
                  <div key={topic.id} className="flex items-center justify-between gap-2 text-2xs">
                    <span className="min-w-0 truncate font-medium text-foreground">
                      {resolveTopGitTitle(topic, titleMode)}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {topic.targetAction === "new-thread"
                        ? gt`New thread`
                        : topic.targetAction === "attach-task"
                          ? gt`Attach task`
                          : gt`This thread`}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function HistoryEntryDetailsDialog({
  environmentId,
  entry,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: TopGitIntakeHistoryEntry;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { actionLabel, questionLabel, answerLabel } = useMagicComposerLabels();
  const { mode: titleMode } = useTopGitTitleMode();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {actionLabel(entry.action)} · {new Date(entry.updatedAt).toLocaleString()}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4 text-sm">
            {entry.promptText ? (
              <div className="rounded-md border border-border bg-muted/30 p-3 text-xs whitespace-pre-wrap break-words text-foreground">
                {entry.promptText}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T>Recorded before prompt snapshots were kept in Magic Composer history.</T>
              </p>
            )}

            <dl className="divide-y divide-border text-xs">
              <div className="flex items-baseline justify-between gap-4 py-1.5">
                <dt className="text-muted-foreground">{gt`Action`}</dt>
                <dd className="font-medium text-foreground">{actionLabel(entry.action)}</dd>
              </div>
              {entry.projectLabel ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Project`}</dt>
                  <dd className="text-foreground">{entry.projectLabel}</dd>
                </div>
              ) : null}
              {entry.confidence !== undefined ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Confidence`}</dt>
                  <dd className="font-mono text-foreground">{formatPercent(entry.confidence)}</dd>
                </div>
              ) : null}
              {entry.engine ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Decision Engine`}</dt>
                  <dd className="font-mono text-foreground">
                    {entry.engine}
                    {entry.model ? ` (${entry.model})` : ""}
                    {formatLatencyMs(entry.latencyMs)}
                  </dd>
                </div>
              ) : null}
              {entry.decisionId ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Decision ID`}</dt>
                  <dd className="font-mono text-foreground">{entry.decisionId}</dd>
                </div>
              ) : null}
              {entry.sourceThreadId ? (
                <div className="flex items-center justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Source thread`}</dt>
                  <dd>
                    <HistoryThreadLink
                      environmentId={environmentId}
                      threadId={entry.sourceThreadId}
                    />
                  </dd>
                </div>
              ) : null}
              {entry.attachedTaskId ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Attached task`}</dt>
                  <dd className="font-mono text-foreground">{entry.attachedTaskId}</dd>
                </div>
              ) : null}
              {entry.createdTaskIds.length > 0 ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Tasks`}</dt>
                  <dd className="font-mono text-end text-foreground">
                    {entry.createdTaskIds.join(", ")}
                  </dd>
                </div>
              ) : null}
              {entry.lastError ? (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">{gt`Last error`}</dt>
                  <dd className="text-end text-destructive">{entry.lastError}</dd>
                </div>
              ) : null}
            </dl>

            {entry.questions.length > 0 ? (
              <section className="space-y-1.5">
                <h3 className="text-xs font-medium text-foreground">{gt`Decision checks`}</h3>
                <div className="space-y-1 rounded-md border border-border p-2.5 text-xs">
                  {entry.questions.map((item) => (
                    <div key={item.id} className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate text-muted-foreground">
                        {questionLabel(item.id, item.question)}
                      </span>
                      <span className="shrink-0 font-mono text-foreground">
                        {answerLabel(item.answer)}
                        {item.confidence !== undefined
                          ? ` (${formatPercent(item.confidence)})`
                          : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {entry.topics.length > 0 ? (
              <section className="space-y-1.5">
                <h3 className="text-xs font-medium text-foreground">{gt`Split topics`}</h3>
                <div className="space-y-1.5 rounded-md border border-border p-2.5 text-xs">
                  {entry.topics.map((topic) => (
                    <div key={topic.id} className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground">
                          {resolveTopGitTitle(topic, titleMode)}
                        </div>
                        <div className="text-2xs text-muted-foreground">
                          {topic.targetAction === "new-thread"
                            ? gt`New thread`
                            : topic.targetAction === "attach-task"
                              ? gt`Attach task`
                              : gt`This thread`}
                          {` · ${answerLabel(topic.kind)}`}
                        </div>
                      </div>
                      {topic.targetThreadId ? (
                        <HistoryThreadLink
                          environmentId={environmentId}
                          threadId={topic.targetThreadId}
                          fallbackLabel={gt`Open thread`}
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : entry.createdThreadIds.length > 0 ? (
              <section className="space-y-1.5">
                <h3 className="text-xs font-medium text-foreground">{gt`Created threads`}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {entry.createdThreadIds.map((threadId) => (
                    <HistoryThreadLink
                      key={threadId}
                      environmentId={environmentId}
                      threadId={threadId}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function MagicComposerHistorySection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { actionLabel } = useMagicComposerLabels();
  const [actionFilter, setActionFilter] = useState<TopGitIntakeHistoryAction | "all">("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<TopGitIntakeHistoryEntry | null>(null);
  const [clearing, setClearing] = useState(false);

  const historyAtom = topGitEnvironment.intakeHistory({
    environmentId,
    input: {
      ...(actionFilter !== "all" ? { action: actionFilter } : {}),
      ...(query.trim().length > 0 ? { query: query.trim() } : {}),
      limit: 100,
    },
  });
  const historyResult = useAtomValue(historyAtom);
  const refreshHistory = useAtomRefresh(historyAtom);
  const canClear = useAtomValue(topGitEnvironment.clearIntakeHistory.permissionAtom(environmentId));
  const clearCommand = useAtomCommand(topGitEnvironment.clearIntakeHistory, {
    reportFailure: true,
  });

  const data = AsyncResult.getOrElse(historyResult, () => null);
  const entries = data?.entries ?? [];

  const handleClear = async () => {
    if (clearing || !canClear) return;
    setClearing(true);
    try {
      const outcome = await clearCommand({ environmentId, input: {} });
      if (outcome._tag === "Success") {
        refreshHistory();
      }
    } finally {
      setClearing(false);
    }
  };

  return (
    <>
      <SettingsSection id="magic-composer-history" title={gt`Routing history`}>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Input
            aria-label={gt`Search Magic Composer history`}
            placeholder={gt`Search prompts, topics, or decision IDs…`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-48 flex-1"
          />
          <Select
            value={actionFilter}
            onValueChange={(value) => {
              if (value) setActionFilter(value as TopGitIntakeHistoryAction | "all");
            }}
          >
            <SelectTrigger aria-label={gt`Filter by action`} size="sm">
              <SelectValue>
                {actionFilter === "all" ? gt`All actions` : actionLabel(actionFilter)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {HISTORY_ACTION_FILTERS.map((filter) => (
                <SelectItem key={filter} value={filter}>
                  {filter === "all" ? gt`All actions` : actionLabel(filter)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={historyResult.waiting}
            onClick={() => refreshHistory()}
          >
            <RefreshCwIcon className="size-3.5" />
            <T>Refresh</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={clearing || !canClear || (data?.status.totalCount ?? 0) === 0}
            onClick={() => void handleClear()}
          >
            <Trash2Icon className="size-3.5" />
            <T>Clear</T>
          </Button>
        </div>

        {historyResult._tag === "Failure" ? (
          <p className="px-4 py-3 text-xs text-destructive">
            {formatErrorMessage(historyResult.cause)}
          </p>
        ) : historyResult.waiting && data === null ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            <T>Loading routing history…</T>
          </p>
        ) : entries.length === 0 ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            {query.trim().length > 0 || actionFilter !== "all"
              ? gt`No routing entries match your filter.`
              : gt`No Magic Composer routing decisions recorded yet.`}
          </p>
        ) : (
          <div className="divide-y divide-border">
            {entries.map((entry) => (
              <button
                key={entry.sourceEventId}
                type="button"
                className="flex w-full items-start gap-3 px-4 py-3 text-start text-xs hover:bg-muted/40 focus-visible:outline-ring"
                onClick={() => setExpanded(entry)}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-border bg-card px-2 py-0.5 text-2xs font-medium text-foreground">
                      {actionLabel(entry.action)}
                    </span>
                    {entry.confidence !== undefined ? (
                      <span className="font-mono text-2xs text-muted-foreground">
                        {formatPercent(entry.confidence)}
                      </span>
                    ) : null}
                    {entry.projectLabel ? (
                      <span className="truncate text-2xs text-muted-foreground">
                        · {entry.projectLabel}
                      </span>
                    ) : null}
                    {entry.engine ? (
                      <span className="font-mono text-2xs text-muted-foreground">
                        · {entry.engine}
                        {formatLatencyMs(entry.latencyMs)}
                      </span>
                    ) : null}
                    <span className="ms-auto text-2xs text-muted-foreground tabular-nums">
                      {new Date(entry.updatedAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-xs text-foreground">
                    {entry.promptText ||
                      entry.topics[0]?.title ||
                      entry.decisionId ||
                      entry.sourceEventId}
                  </p>
                  {entry.lastError ? (
                    <p className="truncate text-2xs text-destructive">{entry.lastError}</p>
                  ) : null}
                  {entry.sourceThreadId !== null || entry.createdThreadIds.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {entry.sourceThreadId ? (
                        <HistoryThreadLink
                          environmentId={environmentId}
                          threadId={entry.sourceThreadId}
                          fallbackLabel={gt`Source thread`}
                        />
                      ) : null}
                      {entry.createdThreadIds.map((threadId) => (
                        <HistoryThreadLink
                          key={threadId}
                          environmentId={environmentId}
                          threadId={threadId}
                          fallbackLabel={gt`Split thread`}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
                <ChevronRightIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
              </button>
            ))}
          </div>
        )}
      </SettingsSection>
      {expanded ? (
        <HistoryEntryDetailsDialog
          environmentId={environmentId}
          entry={expanded}
          onClose={() => setExpanded(null)}
        />
      ) : null}
    </>
  );
}

function ConnectedStatusSummaryRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const statusHistoryResult = useAtomValue(
    topGitEnvironment.intakeHistory({ environmentId, input: { limit: 1 } }),
  );
  const status = AsyncResult.getOrElse(statusHistoryResult, () => null)?.status ?? null;
  return <StatusSummaryRow status={status} />;
}

export function MagicComposerSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const { splitModeLabel } = useMagicComposerLabels();

  const environmentId =
    environment?.connection.phase === "connected" ? environment.environmentId : null;
  const magicComposer = settings.topGit.magicComposer;

  const updateMagicComposer = (patch: Partial<TopGitMagicComposerSettings>) => {
    updateSettings({
      topGit: {
        magicComposer: patch,
      },
    });
  };

  const minPercent = Math.round(magicComposer.minConfidence * 100);
  const autoSplitPercent = Math.round(magicComposer.autoSplitConfidence * 100);
  const defaultMinPercent = Math.round(DEFAULT_TOP_GIT_MAGIC_COMPOSER_SETTINGS.minConfidence * 100);
  const defaultAutoSplitPercent = Math.round(
    DEFAULT_TOP_GIT_MAGIC_COMPOSER_SETTINGS.autoSplitConfidence * 100,
  );

  return (
    <SettingsPageContainer>
      <SettingsSection id="magic-composer" title={gt`Magic Composer`}>
        {environmentId !== null ? (
          <ConnectedStatusSummaryRow environmentId={environmentId} />
        ) : null}

        <SettingsRow
          serverScoped
          settingKeys={["topGit"]}
          {...searchableSetting("magic-composer-enabled")}
          description={gt`Automatically triage sent messages with the Decision Engine to track Top Git tasks and split independent topics into dedicated threads.`}
          control={
            <ScopedSwitch
              settingKeys={["topGit"]}
              checked={magicComposer.enabled}
              onCheckedChange={(checked) => updateMagicComposer({ enabled: Boolean(checked) })}
              aria-label={gt`Enable Magic Composer`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["topGit"]}
          {...searchableSetting("magic-composer-split-mode")}
          description={gt`Choose whether multi-topic prompts auto-split at high confidence, always ask first in a temporary preview, or stay in the current thread.`}
          control={
            <Select
              value={magicComposer.splitMode}
              onValueChange={(value) => {
                if (value === "auto" || value === "confirm" || value === "off") {
                  updateMagicComposer({ splitMode: value });
                }
              }}
            >
              <SelectTrigger aria-label={gt`Multi-topic splitting`} size="sm">
                <SelectValue>{splitModeLabel(magicComposer.splitMode)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                {(["auto", "confirm", "off"] as const).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {splitModeLabel(mode)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["topGit"]}
          {...searchableSetting("magic-composer-min-confidence")}
          description={gt`Minimum confidence (50–95%) required before Magic Composer classifies a message or proposes a split. Lower scores fail closed to owner review.`}
          resetAction={
            minPercent !== defaultMinPercent ? (
              <SettingResetButton
                ariaLabel={gt`Reset minimum confidence to default`}
                onClick={() =>
                  updateMagicComposer({
                    minConfidence: DEFAULT_TOP_GIT_MAGIC_COMPOSER_SETTINGS.minConfidence,
                  })
                }
              />
            ) : null
          }
          control={
            <NumberField
              min={50}
              max={95}
              step={5}
              format={NO_GROUPING}
              value={minPercent}
              onValueCommitted={(next) => {
                if (next === null || !Number.isFinite(next)) return;
                const clamped = Math.min(95, Math.max(50, Math.round(next))) / 100;
                updateMagicComposer({
                  minConfidence: clamped,
                  ...(magicComposer.autoSplitConfidence < clamped
                    ? { autoSplitConfidence: clamped }
                    : {}),
                });
              }}
            >
              <NumberFieldGroup className="w-20">
                <NumberFieldInput
                  aria-label={gt`Minimum confidence percent`}
                  onKeyDown={commitNumberFieldOnEnter}
                />
              </NumberFieldGroup>
            </NumberField>
          }
        />

        {magicComposer.splitMode === "auto" ? (
          <SettingsRow
            serverScoped
            settingKeys={["topGit"]}
            {...searchableSetting("magic-composer-auto-split-confidence")}
            description={gt`Confidence threshold (50–100%) for silently splitting topics without asking. Scores between minimum and auto-split show a quick-confirm card.`}
            resetAction={
              autoSplitPercent !== defaultAutoSplitPercent ? (
                <SettingResetButton
                  ariaLabel={gt`Reset auto-split confidence to default`}
                  onClick={() =>
                    updateMagicComposer({
                      autoSplitConfidence:
                        DEFAULT_TOP_GIT_MAGIC_COMPOSER_SETTINGS.autoSplitConfidence,
                    })
                  }
                />
              ) : null
            }
            control={
              <NumberField
                min={Math.max(50, minPercent)}
                max={100}
                step={5}
                format={NO_GROUPING}
                value={autoSplitPercent}
                onValueCommitted={(next) => {
                  if (next === null || !Number.isFinite(next)) return;
                  const clamped =
                    Math.min(100, Math.max(Math.max(50, minPercent), Math.round(next))) / 100;
                  updateMagicComposer({ autoSplitConfidence: clamped });
                }}
              >
                <NumberFieldGroup className="w-20">
                  <NumberFieldInput
                    aria-label={gt`Auto-split confidence percent`}
                    onKeyDown={commitNumberFieldOnEnter}
                  />
                </NumberFieldGroup>
              </NumberField>
            }
          />
        ) : null}

        <SettingsRow
          serverScoped
          settingKeys={["topGit"]}
          {...searchableSetting("magic-composer-worktrees")}
          description={gt`Launch each split topic in its own isolated git worktree so parallel threads never overwrite each other's files.`}
          control={
            <ScopedSwitch
              settingKeys={["topGit"]}
              checked={magicComposer.splitWorktrees}
              onCheckedChange={(checked) =>
                updateMagicComposer({ splitWorktrees: Boolean(checked) })
              }
              aria-label={gt`Isolate split threads in worktrees`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["topGit"]}
          {...searchableSetting("magic-composer-instructions")}
          description={gt`Plain-English rules passed to the Decision Engine for every message.`}
          control={null}
        />
        <MagicComposerInstructionsField
          value={magicComposer.instructions}
          onSave={(instructions) => updateMagicComposer({ instructions })}
        />
      </SettingsSection>

      <SettingsSection id="magic-composer-top-git" title={gt`Top Git`}>
        <SettingsRow
          serverScoped
          settingKeys={["topGit"]}
          {...searchableSetting("magic-composer-personal-view")}
          description={gt`Use Top Git as your default Pull Requests view and keep git actions local-first on this server.`}
          control={
            <Switch
              checked={settings.topGit.personalView}
              onCheckedChange={(checked) =>
                updateSettings({ topGit: { personalView: Boolean(checked) } })
              }
              aria-label={gt`Top Git personal view`}
            />
          }
        />
      </SettingsSection>

      <DryRunTestSection environmentId={environmentId} />

      {environmentId !== null ? (
        <MagicComposerHistorySection environmentId={environmentId} />
      ) : (
        <SettingsSection id="magic-composer-history" title={gt`Routing history`}>
          <p className="px-4 py-3 text-xs text-muted-foreground">
            <T>Connect to an environment to inspect Magic Composer routing history.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}
