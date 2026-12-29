import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  type MagicComposerAssessResult,
  type MagicComposerBacktestResult,
  type MagicComposerDecisionTrace,
  type MagicComposerHistoryEntry,
  type MagicComposerSettings as MagicComposerSettingsData,
  type MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";
import { magicComposerReason } from "@t3tools/client-runtime/state/magic-composer";
import {
  hasDecisionEngineKey,
  loadMagicComposerHistory,
  magicComposerTestProjects,
  summarizeMagicComposerShadow,
} from "@t3tools/client-runtime/state/magic-composer-sync";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { Link } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { T, useGT, useMessages } from "gt-react";
import { SplitIcon } from "lucide-react";
import { useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { magicComposerSync } from "../../state/magicComposerSync";
import { serverEnvironment } from "../../state/server";
import { RouteTaskList } from "../chat/ComposerMagicSplitBanner";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  MagicComposerAfterSendingSection,
  MagicComposerHowItDecidesSection,
  MagicComposerModelsSection,
  MagicComposerSystemProjectsSection,
} from "./MagicComposerRoutingSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function formatLatencyMs(latencyMs: number): string {
  return ` · ${Math.round(latencyMs)} ms`;
}

function shortRevision(revision: string | undefined): string | undefined {
  return revision ? revision.slice(0, 8) : undefined;
}

function decisionRows(decisions: ReadonlyArray<MagicComposerDecisionTrace>) {
  const seen = new Map<string, number>();
  const rows: Array<{ readonly decision: MagicComposerDecisionTrace; readonly key: string }> = [];
  for (const decision of decisions) {
    const base = [
      decision.stage,
      decision.participant ?? "",
      decision.model ?? decision.engine ?? "",
      decision.latencyMs,
      decision.questionCount,
      decision.optionCount,
    ].join(":");
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    rows.push({ decision, key: `${base}#${count}` });
  }
  return rows;
}

function DecisionTraceList({
  decisions,
}: {
  readonly decisions: ReadonlyArray<MagicComposerDecisionTrace> | undefined;
}) {
  const gt = useGT();
  if (!decisions || decisions.length === 0) return null;
  return (
    <ul className="space-y-1">
      {decisionRows(decisions).map(({ decision, key }) => (
        <li key={key} className="space-y-0.5">
          <p>
            {decision.participant
              ? gt`${{ stage: decision.stage }} · ${{ participant: decision.participant }} · ${{ model: decision.model ?? decision.engine ?? "engine" }} · ${{ latencyMs: Math.round(decision.latencyMs) }} ms · ${{ questionCount: decision.questionCount }} questions · ${{ optionCount: decision.optionCount }} options`
              : gt`${{ stage: decision.stage }} · ${{ model: decision.model ?? decision.engine ?? "engine" }} · ${{ latencyMs: Math.round(decision.latencyMs) }} ms · ${{ questionCount: decision.questionCount }} questions · ${{ optionCount: decision.optionCount }} options`}
          </p>
          {decision.choices?.map((choice) => (
            <p key={`${choice.question}:${choice.selected}`} className="text-muted-foreground">
              {gt`${{ question: choice.question }}: ${{ selected: choice.selected }} [${{ options: choice.options.join(", ") }}]`}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

function formatErrorMessage(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

function useMachineLabel() {
  const { environments } = useEnvironments();
  return (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    environmentId;
}

type GuidanceTab = "general" | "projects" | "models";

const GUIDANCE_SEARCH_TABS: Readonly<Record<string, GuidanceTab>> = {
  "magic-composer-instructions": "general",
  "magic-composer-project-instructions": "projects",
  "magic-composer-model-instructions": "models",
};

function GuidanceSection({
  mc,
  updateMc,
}: {
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [tab, setTab] = useState<GuidanceTab>("general");
  // A draft holds only while the saved value it was typed over is unchanged.
  const [drafts, setDrafts] = useState<
    Partial<Record<GuidanceTab, { readonly base: string; readonly text: string }>>
  >({});
  const searchTargetId = useSettingsSearchTargetId();
  const [seenTargetId, setSeenTargetId] = useState<string | null>(null);
  if (searchTargetId !== seenTargetId) {
    setSeenTargetId(searchTargetId);
    const target = searchTargetId === null ? undefined : GUIDANCE_SEARCH_TABS[searchTargetId];
    if (target) setTab(target);
  }

  const fields = {
    general: {
      tabLabel: gt`General`,
      search: "magic-composer-instructions",
      label: gt`Routing instructions`,
      description: gt`Where a message should go. The Decision Engine and the agent both read this.`,
      placeholder: gt`e.g. "Keep quick questions in the same thread."`,
      saved: mc.instructions,
      patch: (next: string) => ({ instructions: next }),
    },
    projects: {
      tabLabel: gt`Projects`,
      search: "magic-composer-project-instructions",
      label: gt`Project instructions`,
      description: gt`Which project owns which kind of work.`,
      placeholder: gt`e.g. "Bugs in T3 Code itself go to the T3 project, even when found while working on another project."`,
      saved: mc.projectInstructions,
      patch: (next: string) => ({ projectInstructions: next }),
    },
    models: {
      tabLabel: gt`Models`,
      search: "magic-composer-model-instructions",
      label: gt`Model instructions`,
      description: gt`How to pick a model and effort for a new thread.`,
      placeholder: gt`e.g. "Implementation and debugging go to a strong coding model at medium effort."`,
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
    <SettingsSection id="magic-composer-guidance" title={gt`Guidance`}>
      <div className="px-4 pt-3">
        <ToggleGroup
          aria-label={gt`Guidance type`}
          value={[tab]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "general" || value === "projects" || value === "models") setTab(value);
          }}
        >
          {(["general", "projects", "models"] as const).map((key) => (
            <Toggle key={key} value={key}>
              {fields[key].tabLabel}
              {textFor(key) !== fields[key].saved
                ? " ●"
                : fields[key].saved.length > 0
                  ? ` (${fields[key].saved.length.toLocaleString()})`
                  : ""}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting(field.search)}
        description={field.description}
      />
      <div className="space-y-2 px-4 py-3">
        <Textarea
          aria-label={field.label}
          rows={5}
          maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
          placeholder={field.placeholder}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs text-muted-foreground tabular-nums">
            {text.length.toLocaleString()} /{" "}
            {MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS.toLocaleString()}
          </span>
          <div className="flex items-center gap-1.5">
            {dirty ? (
              <Button size="xs" variant="ghost" onClick={() => setText(field.saved)}>
                <T>Revert</T>
              </Button>
            ) : null}
            <Button size="xs" disabled={!dirty} onClick={() => updateMc(field.patch(text))}>
              <T>Save instructions</T>
            </Button>
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}

function ReadinessStrip({
  machineIds,
  mc,
}: {
  readonly machineIds: ReadonlyArray<EnvironmentId>;
  readonly mc: MagicComposerSettingsData;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const withoutKey = environments.filter(
    ({ environmentId, serverConfig }) =>
      serverConfig &&
      machineIds.includes(environmentId) &&
      !hasDecisionEngineKey(serverConfig.settings.decisionEngine),
  );
  const isDrawn = mc.flow !== undefined;
  const agentModelMissing =
    !isDrawn && (mc.pipeline?.includes("agent") ?? false) && mc.agentModelSelection == null;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-border bg-muted/30 px-4 py-2.5 text-xs">
      {withoutKey.length === 0 ? (
        <span className="text-muted-foreground">{gt`Decision Engine ready`}</span>
      ) : null}
      {withoutKey.map(({ environmentId, label }) => (
        <span key={environmentId} className="flex items-center gap-2 text-warning">
          {machineIds.length > 1
            ? gt`Decision Engine key missing on ${{ environment: label }}`
            : gt`Decision Engine key missing`}
          <Button
            size="xs"
            variant="outline"
            render={<Link to="/settings/decision-engine" search={{ machine: environmentId }} />}
          >
            {gt`Set key`}
          </Button>
        </span>
      ))}
      {isDrawn ? null : (
        <span className="text-muted-foreground tabular-nums">
          {gt`${{ count: mc.modelRotation.length }} models`}
        </span>
      )}
      {agentModelMissing ? (
        <span className="text-warning">{gt`Choose a fast agent model for Agent stages to run`}</span>
      ) : null}
    </div>
  );
}

function TryItSection({
  machineIds,
  systemProjectIds,
}: {
  readonly machineIds: ReadonlyArray<EnvironmentId>;
  readonly systemProjectIds: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const m = useMessages();
  const machineLabel = useMachineLabel();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [pickedThreadId, setPickedThreadId] = useState<ThreadId | null>(null);
  const shells = useVisibleThreadShells();
  const [prompt, setPrompt] = useState("");
  const [pickedProjectKey, setPickedProjectKey] = useState<string | null>(null);
  const { projects, project } = magicComposerTestProjects({
    machines: machineIds.map((id) => ({ environmentId: id, label: machineLabel(id) })),
    projects: useProjects(),
    systemProjectIds,
    pickedKey: pickedProjectKey,
  });
  const environmentId = project?.environmentId ?? null;
  const projectId = project?.id;
  const threads = filterSearchableThreads(shells).filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.projectId === projectId &&
      thread.settledOverride !== "settled",
  );
  const thread = threads.find((candidate) => candidate.id === pickedThreadId) ?? threads[0];
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<MagicComposerAssessResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backtestRunning, setBacktestRunning] = useState(false);
  const [backtestResult, setBacktestResult] = useState<MagicComposerBacktestResult | null>(null);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const canAssess = useAtomValue(magicComposerEnvironment.assess.permissionAtom(environmentId));
  const runAssess = useAtomCommand(magicComposerEnvironment.assess);
  const canBacktest = useAtomValue(magicComposerEnvironment.backtest.permissionAtom(environmentId));
  const runBacktest = useAtomCommand(magicComposerEnvironment.backtest, { reportFailure: false });
  const formatBacktestReason = (reason: string) =>
    reason === "draft_fill" ? gt`Draft fill` : reason.replaceAll("_", " ");

  const canPreview =
    canAssess && prompt.trim().length > 0 && (mode === "new" || thread !== undefined);

  const handleRun = () => {
    if (!canPreview || running || environmentId === null) return;
    setRunning(true);
    setError(null);
    void runAssess({
      environmentId,
      input: {
        text: prompt,
        target:
          mode === "existing" && thread !== undefined
            ? { kind: "existing", threadId: thread.id }
            : { kind: "new", ...(projectId !== undefined ? { projectId } : {}) },
        dryRun: true,
        rewrites: true,
      },
    })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setResult(outcome.value);
        } else {
          setResult(null);
          setError(formatErrorMessage(outcome.cause));
        }
      })
      .finally(() => setRunning(false));
  };

  const handleBacktest = () => {
    if (!projectId || backtestRunning || !canBacktest || environmentId === null) return;
    setBacktestRunning(true);
    setBacktestError(null);
    void runBacktest({ environmentId, input: { projectId, limit: 3 } })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setBacktestResult(outcome.value);
        } else {
          setBacktestResult(null);
          setBacktestError(formatErrorMessage(outcome.cause));
        }
      })
      .finally(() => setBacktestRunning(false));
  };

  return (
    <SettingsSection id="magic-composer-try-it" title={gt`Try it`}>
      <div className="space-y-2.5 px-4 py-3">
        <ToggleGroup
          aria-label={gt`Preview as`}
          value={[mode]}
          onValueChange={(next) => {
            const value = next[0];
            if (value !== "new" && value !== "existing") return;
            setMode(value);
            setResult(null);
          }}
        >
          <Toggle value="new">
            <T>New thread</T>
          </Toggle>
          <Toggle value="existing">
            <T>Existing thread</T>
          </Toggle>
        </ToggleGroup>
        <Textarea
          aria-label={gt`Sample prompt`}
          rows={3}
          placeholder={gt`Paste a prompt to preview where Magic Composer would send each task, without sending or creating threads…`}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="shrink-0 text-2xs text-muted-foreground">
              <T>Written in</T>
            </span>
            <Select
              value={project?.key ?? ""}
              onValueChange={(value) => {
                if (value === null) return;
                setPickedProjectKey(value);
                setResult(null);
                setBacktestResult(null);
              }}
            >
              <SelectTrigger aria-label={gt`Project the prompt is written in`} size="sm">
                <SelectValue>{project?.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((candidate) => (
                  <SelectItem key={candidate.key} value={candidate.key}>
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {mode === "existing" ? (
              threads.length === 0 ? (
                <span className="text-2xs text-muted-foreground">
                  <T>No open threads in this project.</T>
                </span>
              ) : (
                <Select
                  value={thread?.id ?? ""}
                  onValueChange={(value) => {
                    if (value === null) return;
                    setPickedThreadId(value as ThreadId);
                    setResult(null);
                  }}
                >
                  <SelectTrigger
                    aria-label={gt`Thread the prompt is sent in`}
                    className="w-56"
                    size="sm"
                  >
                    <SelectValue>{thread?.title}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {threads.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidate.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )
            ) : null}
          </div>
          <Button size="xs" disabled={!canPreview || running} onClick={handleRun}>
            <SplitIcon className="size-3" />
            {running ? <T>Checking…</T> : <T>Preview decision</T>}
          </Button>
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}{" "}
        {result ? (
          <div className="space-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                {result.tasks !== undefined && result.tasks.length > 0
                  ? gt`Would route ${{ count: result.tasks.length }} tasks`
                  : gt`Would send as-is`}
              </span>
              <span className="text-2xs text-muted-foreground tabular-nums">
                {result.disposition ? `${result.disposition} · ` : ""}
                {result.confidence !== undefined
                  ? `${Math.round(result.confidence * 100)}%`
                  : result.reason === "not_configured"
                    ? gt`Set a Decision Engine key in Settings → Decision Engine.`
                    : ""}
                {formatLatencyMs(result.latencyMs)}
                {result.engine ? ` · ${result.engine}` : ""}
                {shortRevision(result.rulesRevision)
                  ? ` · ${shortRevision(result.rulesRevision)}`
                  : ""}
              </span>
            </div>
            {result.reason && result.reason !== "not_configured" ? (
              <p className="text-muted-foreground">{magicComposerReason(result.reason, m)}</p>
            ) : null}
            <DecisionTraceList decisions={result.decisions} />
            {result.text !== undefined ? (
              <p
                dir="auto"
                className="max-h-32 overflow-y-auto break-words whitespace-pre-wrap text-foreground"
              >
                {result.text}
              </p>
            ) : null}
            {result.tasks !== undefined && result.tasks.length > 0 ? (
              <RouteTaskList tasks={result.tasks} />
            ) : null}
          </div>
        ) : null}
        <div className="space-y-2 border-t border-border pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              {gt`Backtest checks up to 3 recent prompts, one prompt per thread. Each prompt can use a boundary check and a route check. It runs only when you click.`}
            </p>
            <Button
              size="xs"
              variant="secondary"
              disabled={!canBacktest || !projectId || backtestRunning}
              onClick={handleBacktest}
            >
              {backtestRunning ? <T>Checking…</T> : <T>Backtest up to 3 recent prompts</T>}
            </Button>
          </div>
          {backtestError ? <p className="text-xs text-destructive">{backtestError}</p> : null}
          {backtestResult ? (
            <div className="space-y-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
              <p className="font-medium text-foreground">
                {gt`Matched ${{ matched: backtestResult.matched }} of ${{ count: backtestResult.answered }} answered threads`}{" "}
                · {backtestResult.replayed} reviewed
              </p>
              <ul className="max-h-32 space-y-0.5 overflow-y-auto">
                {backtestResult.samples.map((sample) => (
                  <li key={sample.threadId} className="break-words">
                    {sample.match ? "✓" : "·"} {sample.title}: {formatBacktestReason(sample.reason)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </SettingsSection>
  );
}

function HistoryTaskLine({
  task,
  projectName,
}: {
  readonly task: MagicComposerHistoryEntry["tasks"][number];
  readonly projectName: (projectId: string) => string;
}) {
  const gt = useGT();
  const destination = task.destination;
  const where =
    destination._tag === "here"
      ? gt`This thread`
      : destination._tag === "thread"
        ? destination.title
        : destination._tag === "sideChat"
          ? gt`Side chat`
          : destination._tag === "fork"
            ? gt`Fork current thread`
            : gt`New thread in ${{ project: projectName(destination.projectId) }}`;
  return (
    <li className="break-words">
      <span className="font-medium text-foreground">{where}</span>
      {task.workspaceStrategy ? ` · ${task.workspaceStrategy.type}` : ""}
      {task.dependsOn && task.dependsOn.length > 0
        ? ` · ${gt`depends on`} ${task.dependsOn.join(", ")}`
        : ""}
      {task.modelSelection
        ? ` · ${task.modelSelection.instanceId} / ${task.modelSelection.model}`
        : ""}
    </li>
  );
}

function HistorySection({ machineIds }: { readonly machineIds: ReadonlyArray<EnvironmentId> }) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const machineLabel = useMachineLabel();
  const projects = useProjects();
  const shells = useVisibleThreadShells();
  const runHistory = useAtomCommand(magicComposerEnvironment.history, { reportFailure: false });
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"all" | "shadow" | "active">("all");
  const [history, setHistory] = useState<Awaited<
    ReturnType<typeof loadMagicComposerHistory>
  > | null>(null);

  const handleLoad = () => {
    if (loading) return;
    setLoading(true);
    void loadMagicComposerHistory(machineIds, runHistory)
      .then(setHistory)
      .finally(() => setLoading(false));
  };

  const projectName = (environmentId: EnvironmentId, projectId: string) =>
    projects.find((project) => project.environmentId === environmentId && project.id === projectId)
      ?.title ?? projectId;
  const threadName = (environmentId: EnvironmentId, threadId: string) =>
    shells.find((shell) => shell.environmentId === environmentId && shell.id === threadId)?.title;

  const allDecisions = history?.decisions ?? [];
  const shadowSummary = summarizeMagicComposerShadow(allDecisions.map(({ entry }) => entry));
  const hasActive = allDecisions.some(({ entry }) => entry.shadow === undefined);
  const filteredDecisions = allDecisions.filter(({ entry }) =>
    filter === "shadow"
      ? entry.shadow !== undefined
      : filter === "active"
        ? entry.shadow === undefined
        : true,
  );

  return (
    <SettingsSection id="magic-composer-history" title={gt`Routing history`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-history")}
        description={gt`Recent Magic Composer and Shadow Mode decisions, without prompt text. Load them to compare routes.`}
        control={
          <Button size="xs" disabled={machineIds.length === 0 || loading} onClick={handleLoad}>
            {loading ? <T>Loading…</T> : history ? <T>Refresh</T> : <T>Load</T>}
          </Button>
        }
      />
      {history ? (
        <div className="space-y-2.5 px-4 py-3">
          {history.failures.map(({ environmentId, cause }) => (
            <p key={environmentId} className="text-xs text-destructive">
              {`${machineLabel(environmentId)}: ${formatErrorMessage(cause)}`}
            </p>
          ))}
          {shadowSummary.total > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
              <div className="space-y-0.5">
                <p className="font-medium text-foreground">
                  {shadowSummary.agreementRate === null
                    ? gt`Shadow mode · ${{ count: shadowSummary.total }} checks`
                    : gt`Shadow agreement: ${{ percent: Math.round(shadowSummary.agreementRate * 100) }}% (${{ agreed: shadowSummary.agreed }}/${{ answered: shadowSummary.agreed + shadowSummary.diverged }})`}
                </p>
                <p className="text-2xs text-muted-foreground tabular-nums">
                  {gt`${{ diverged: shadowSummary.diverged }} would reroute`}
                  {shadowSummary.errors > 0
                    ? ` · ${gt`${{ errors: shadowSummary.errors }} no decision`}`
                    : ""}
                  {shadowSummary.multiTaskCount > 0
                    ? ` · ${gt`${{ count: shadowSummary.multiTaskCount }} split`}`
                    : ""}
                  {shadowSummary.medianLatencyMs !== null
                    ? ` · ${gt`Median ${{ ms: shadowSummary.medianLatencyMs }} ms`}`
                    : ""}
                </p>
              </div>
              {hasActive ? (
                <ToggleGroup
                  aria-label={gt`Filter history entries`}
                  value={[filter]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value === "all" || value === "shadow" || value === "active") {
                      setFilter(value);
                    }
                  }}
                >
                  <Toggle value="all">
                    <T>All</T>
                  </Toggle>
                  <Toggle value="shadow">
                    <T>Shadow</T>
                  </Toggle>
                  <Toggle value="active">
                    <T>Active</T>
                  </Toggle>
                </ToggleGroup>
              ) : null}
            </div>
          ) : null}
          {filteredDecisions.length === 0 ? (
            <p className="text-xs text-muted-foreground">{gt`No recent routing decisions.`}</p>
          ) : (
            <ul className="space-y-2">
              {filteredDecisions.map(({ environmentId, entry }) => {
                const shadow = entry.shadow;
                const actualLabel =
                  shadow === undefined
                    ? null
                    : entry.targetKind === "existing"
                      ? gt`${{ thread: (shadow.actualThreadId ? threadName(environmentId, shadow.actualThreadId) : undefined) ?? gt`This thread` }} (${{ project: projectName(environmentId, shadow.actualProjectId) }})`
                      : gt`New thread in ${{ project: projectName(environmentId, shadow.actualProjectId) }}`;
                return (
                  <li
                    key={`${environmentId}:${entry.id}`}
                    className="space-y-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-foreground">
                        {new Date(entry.recordedAt).toLocaleString()} · {entry.targetKind}
                        {entry.source ? ` · ${entry.source}` : ""}
                        {shadow === undefined ? ` · ${entry.disposition ?? entry.outcome}` : ""}
                        {machineIds.length > 1 ? ` · ${machineLabel(environmentId)}` : ""}
                      </p>
                      {shadow !== undefined ? (
                        <span
                          className={
                            shadow.agreement === "agree"
                              ? "rounded-sm bg-success/12 px-1.5 py-0.5 text-2xs font-medium text-success-foreground"
                              : shadow.agreement === "diverge"
                                ? "rounded-sm bg-warning/16 px-1.5 py-0.5 text-2xs font-medium text-warning-foreground"
                                : "rounded-sm bg-destructive/12 px-1.5 py-0.5 text-2xs font-medium text-destructive"
                          }
                        >
                          {shadow.agreement === "agree"
                            ? gt`Shadow · Matched`
                            : shadow.agreement === "diverge"
                              ? gt`Shadow · Would reroute`
                              : gt`Shadow · No decision`}
                        </span>
                      ) : null}
                    </div>
                    {actualLabel !== null ? (
                      <p className="text-muted-foreground">
                        {gt`Sent to: ${{ destination: actualLabel }}`}
                      </p>
                    ) : null}
                    <p className="text-muted-foreground tabular-nums">
                      {entry.reason === undefined ? "" : magicComposerReason(entry.reason, m)}
                      {formatLatencyMs(entry.latencyMs)}
                      {shortRevision(entry.rulesRevision)
                        ? ` · ${shortRevision(entry.rulesRevision)}`
                        : ""}
                      {entry.confidence !== undefined
                        ? ` · ${Math.round(entry.confidence * 100)}%`
                        : ""}
                    </p>
                    <DecisionTraceList decisions={entry.decisions} />
                    {entry.tasks.length > 0 ? (
                      <ul className="space-y-0.5">
                        {entry.tasks.map((task) => (
                          <HistoryTaskLine
                            key={task.id}
                            task={task}
                            projectName={(projectId) => projectName(environmentId, projectId)}
                          />
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </SettingsSection>
  );
}

export function MagicComposerSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const updateOtherMachine = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const machineLabel = useMachineLabel();
  const { environment } = useSettingsScope();
  const machines = useAtomValue(magicComposerSync.machinesAtom);

  const environmentId =
    environment?.connection.phase === "connected" ? environment.environmentId : null;
  const machineIds =
    machines.length > 0
      ? machines.map((machine) => machine.environmentId)
      : environmentId === null
        ? []
        : [environmentId];
  const mc: MagicComposerSettingsData = settings.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;

  // What a drawn way says itself has no other place where it could be changed.
  const isDrawn = mc.flow !== undefined;

  const updateMc = (patch: MagicComposerSettingsPatch) => {
    updateSettings({ magicComposer: patch });
    for (const target of magicComposerSync.saveTargets(appAtomRegistry, environmentId)) {
      if (target === environmentId) continue;
      void updateOtherMachine({
        environmentId: target,
        input: { patch: { magicComposer: patch } },
      }).then((outcome) => {
        if (outcome._tag === "Success") return;
        toastManager.add({
          type: "error",
          title: gt`Setting not saved`,
          description: gt`Could not save on ${{ label: machineLabel(target) }}: ${{ message: formatErrorMessage(outcome.cause) }}`,
        });
      });
    }
  };

  return (
    <SettingsPageContainer>
      {machineIds.length > 0 ? <ReadinessStrip machineIds={machineIds} mc={mc} /> : null}

      <SettingsSection id="magic-composer" title={gt`When it runs`}>
        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-enabled")}
          description={gt`Check multi-topic messages before sending to an existing thread and offer to split them.`}
          control={
            <ScopedSwitch
              settingKeys={["magicComposer"]}
              aria-label={gt`Pre-send split check`}
              checked={mc.enabled}
              onCheckedChange={(checked) => updateMc({ enabled: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-new-thread")}
          description={gt`Suggest project and model on pause for new drafts without overriding your explicit picks.`}
          control={
            <ScopedSwitch
              settingKeys={["magicComposer"]}
              aria-label={gt`New-thread live fill`}
              checked={mc.newThreadEnabled}
              onCheckedChange={(checked) => updateMc({ newThreadEnabled: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-shadow-mode")}
          description={gt`Evaluate your messages in the background without blocking or routing them, and compare results in Routing history.`}
          control={
            <ScopedSwitch
              settingKeys={["magicComposer"]}
              aria-label={gt`Shadow mode`}
              checked={mc.shadowMode === true}
              onCheckedChange={(checked) => updateMc({ shadowMode: Boolean(checked) })}
            />
          }
        />
      </SettingsSection>

      {environmentId !== null ? (
        <>
          <MagicComposerHowItDecidesSection
            environmentId={environmentId}
            mc={mc}
            updateMc={updateMc}
          />
          {isDrawn ? null : <MagicComposerModelsSection mc={mc} updateMc={updateMc} />}
        </>
      ) : null}

      {isDrawn ? null : <GuidanceSection mc={mc} updateMc={updateMc} />}
      <MagicComposerAfterSendingSection mc={mc} updateMc={updateMc} />

      {environmentId !== null ? (
        <>
          {isDrawn ? null : <MagicComposerSystemProjectsSection mc={mc} updateMc={updateMc} />}
          <TryItSection machineIds={machineIds} systemProjectIds={mc.systemProjectIds} />
          <HistorySection machineIds={machines.map((machine) => machine.environmentId)} />
        </>
      ) : null}
    </SettingsPageContainer>
  );
}
