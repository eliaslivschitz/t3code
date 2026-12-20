import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerAssessResult,
  type MagicComposerBacktestResult,
  type MagicComposerDecisionTrace,
  type MagicComposerHistoryEntry,
  type MagicComposerHistoryResult,
  type MagicComposerSettings as MagicComposerSettingsData,
  type MagicComposerSettingsPatch,
  type ProjectId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { SplitIcon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { RouteTaskList } from "../chat/ComposerMagicSplitBanner";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Textarea } from "../ui/textarea";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { MagicComposerRoutingSettings } from "./MagicComposerRoutingSettings";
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

function MagicComposerInstructionsField({
  value,
  onSave,
  label,
  placeholder,
}: {
  readonly value: string;
  readonly onSave: (next: string) => void;
  readonly label: string;
  readonly placeholder: string;
}) {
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
        aria-label={label}
        rows={4}
        maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs text-muted-foreground tabular-nums">
          {draft.length.toLocaleString()} / {MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS.toLocaleString()}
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

function TryItSection({
  environmentId,
  projects,
  defaultProjectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly defaultProjectId: ProjectId | undefined;
}) {
  const gt = useGT();
  const [prompt, setPrompt] = useState("");
  const [pickedProjectId, setPickedProjectId] = useState<ProjectId | null>(null);
  const projectId = pickedProjectId ?? defaultProjectId;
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

  const handleRun = () => {
    if (prompt.trim().length === 0 || running || !canAssess) return;
    setRunning(true);
    setError(null);
    void runAssess({
      environmentId,
      input: {
        text: prompt,
        target: { kind: "new", ...(projectId !== undefined ? { projectId } : {}) },
        dryRun: true,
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
    if (!projectId || backtestRunning || !canBacktest) return;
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
        <p className="text-xs text-muted-foreground">
          {gt`Backtest checks up to 3 recent prompts, one prompt per thread. Each prompt can use a boundary check and a route check. It runs only when you click.`}
        </p>
        <Textarea
          aria-label={gt`Sample prompt`}
          rows={3}
          placeholder={gt`Paste a prompt to preview where Magic Composer would send each task, without sending or creating threads…`}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-2xs text-muted-foreground">
              <T>Written in</T>
            </span>
            <Select
              value={projectId ?? ""}
              onValueChange={(value) => {
                if (value !== null) setPickedProjectId(value as ProjectId);
              }}
            >
              <SelectTrigger aria-label={gt`Project the prompt is written in`} size="sm">
                <SelectValue>
                  {projects.find((project) => project.id === projectId)?.title}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Button
            size="xs"
            disabled={!canAssess || running || prompt.trim().length === 0}
            onClick={handleRun}
          >
            <SplitIcon className="size-3" />
            {running ? <T>Checking…</T> : <T>Preview decision</T>}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            disabled={!canBacktest || !projectId || backtestRunning}
            onClick={handleBacktest}
          >
            {backtestRunning ? <T>Checking…</T> : <T>Backtest up to 3 recent prompts</T>}
          </Button>
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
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
                    : (result.reason ?? "")}
                {formatLatencyMs(result.latencyMs)}
                {result.engine ? ` · ${result.engine}` : ""}
                {shortRevision(result.rulesRevision)
                  ? ` · ${shortRevision(result.rulesRevision)}`
                  : ""}
              </span>
            </div>
            {result.reason && result.reason !== "not_configured" ? (
              <p className="text-muted-foreground">{result.reason}</p>
            ) : null}
            <DecisionTraceList decisions={result.decisions} />
            {result.tasks !== undefined && result.tasks.length > 0 ? (
              <RouteTaskList tasks={result.tasks} />
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function HistoryTaskLine({ task }: { readonly task: MagicComposerHistoryEntry["tasks"][number] }) {
  const gt = useGT();
  const destination = task.destination;
  const where =
    destination._tag === "here"
      ? gt`This thread`
      : destination._tag === "thread"
        ? destination.title
        : destination._tag === "fork"
          ? gt`Fork current thread`
          : gt`New thread`;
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

function HistorySection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const canHistory = useAtomValue(magicComposerEnvironment.history.permissionAtom(environmentId));
  const runHistory = useAtomCommand(magicComposerEnvironment.history, { reportFailure: false });
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MagicComposerHistoryResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleLoad = () => {
    if (loading || !canHistory) return;
    setLoading(true);
    setError(null);
    void runHistory({ environmentId, input: { limit: 20 } })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setResult(outcome.value);
        } else {
          setResult(null);
          setError(formatErrorMessage(outcome.cause));
        }
      })
      .finally(() => setLoading(false));
  };

  return (
    <SettingsSection id="magic-composer-history" title={gt`Routing history`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-history")}
        description={gt`Recent Magic Composer decisions, without prompt text. Load them when you want to inspect a route.`}
        control={
          <Button size="xs" disabled={!canHistory || loading} onClick={handleLoad}>
            {loading ? <T>Loading…</T> : result ? <T>Refresh</T> : <T>Load</T>}
          </Button>
        }
      />
      <div className="space-y-2 px-4 pb-3">
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        {result ? (
          result.entries.length === 0 ? (
            <p className="text-xs text-muted-foreground">{gt`No recent routing decisions.`}</p>
          ) : (
            <ul className="space-y-2">
              {result.entries.map((entry) => (
                <li
                  key={entry.id}
                  className="space-y-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
                >
                  <p className="font-medium text-foreground">
                    {new Date(entry.recordedAt).toLocaleString()} · {entry.targetKind}
                    {entry.source ? ` · ${entry.source}` : ""}
                    {` · ${entry.disposition ?? entry.outcome}`}
                  </p>
                  <p className="text-muted-foreground tabular-nums">
                    {entry.reason ?? ""}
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
                        <HistoryTaskLine key={task.id} task={task} />
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    </SettingsSection>
  );
}

export function MagicComposerSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const projects = useProjects();

  const environmentId =
    environment?.connection.phase === "connected" ? environment.environmentId : null;
  const environmentProjects = projects.filter((project) => project.environmentId === environmentId);
  const mc: MagicComposerSettingsData = settings.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;

  const updateMc = (patch: MagicComposerSettingsPatch) => {
    updateSettings({ magicComposer: patch });
  };

  const autoPercent = Math.round(mc.autoConfidence * 100);
  const defaultAutoPercent = Math.round(DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence * 100);

  return (
    <SettingsPageContainer>
      <SettingsSection id="magic-composer" title={gt`Magic Composer`}>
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
          title={gt`Detail level`}
          description={gt`Choose how much assessment and delivery detail to keep visible in the composer.`}
          control={
            <Select
              value={mc.detailLevel}
              onValueChange={(value) => {
                if (value === "compact" || value === "expanded") updateMc({ detailLevel: value });
              }}
            >
              <SelectTrigger
                aria-label={gt`Magic Composer detail level`}
                className="w-36"
                size="sm"
              >
                <SelectValue>
                  {mc.detailLevel === "expanded" ? gt`Expanded` : gt`Compact`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="compact">{gt`Compact`}</SelectItem>
                <SelectItem value="expanded">{gt`Expanded`}</SelectItem>
              </SelectPopup>
            </Select>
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
          {...searchableSetting("magic-composer-auto-confidence")}
          description={gt`At or above this confidence, routing runs on its own with a few seconds to undo. Below it, you see a card and choose.`}
          resetAction={
            autoPercent !== defaultAutoPercent ? (
              <SettingResetButton
                ariaLabel={gt`Reset automatic routing confidence to default`}
                onClick={() =>
                  updateMc({ autoConfidence: DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence })
                }
              />
            ) : null
          }
          control={
            <NumberField
              min={0}
              max={100}
              step={1}
              format={NO_GROUPING}
              value={autoPercent}
              onValueCommitted={(next) => {
                if (typeof next !== "number" || !Number.isFinite(next)) return;
                updateMc({ autoConfidence: Math.min(100, Math.max(0, Math.round(next))) / 100 });
              }}
            >
              <NumberFieldGroup className="w-20">
                <NumberFieldInput
                  aria-label={gt`Automatic routing confidence (%)`}
                  onKeyDown={commitNumberFieldOnEnter}
                />
              </NumberFieldGroup>
            </NumberField>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-instructions")}
          description={gt`Custom guidance passed to the Decision Engine for both split checks and draft fill.`}
        />
        <MagicComposerInstructionsField
          label={gt`Routing instructions`}
          placeholder={gt`Optional guidance for the Decision Engine, e.g. "Keep quick questions in the same thread. Split independent features or bug fixes into separate threads."`}
          value={mc.instructions}
          onSave={(next) => updateMc({ instructions: next })}
        />

        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-project-instructions")}
          description={gt`Which project owns which kind of work.`}
        />
        <MagicComposerInstructionsField
          label={gt`Project instructions`}
          placeholder={gt`e.g. "Bugs in T3 Code itself go to the T3 project, even when found while working on another project."`}
          value={mc.projectInstructions}
          onSave={(next) => updateMc({ projectInstructions: next })}
        />

        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-model-instructions")}
          description={gt`How to pick a model and effort for a new thread.`}
        />
        <MagicComposerInstructionsField
          label={gt`Model instructions`}
          placeholder={gt`e.g. "Implementation and debugging go to a strong coding model at medium effort."`}
          value={mc.modelInstructions}
          onSave={(next) => updateMc({ modelInstructions: next })}
        />
      </SettingsSection>

      {environmentId !== null ? (
        <MagicComposerRoutingSettings environmentId={environmentId} mc={mc} updateMc={updateMc} />
      ) : null}

      {environmentId !== null ? (
        <TryItSection
          environmentId={environmentId}
          projects={environmentProjects}
          defaultProjectId={
            (
              environmentProjects.find((project) => !mc.systemProjectIds.includes(project.id)) ??
              environmentProjects[0]
            )?.id
          }
        />
      ) : null}

      {environmentId !== null ? <HistorySection environmentId={environmentId} /> : null}
    </SettingsPageContainer>
  );
}
