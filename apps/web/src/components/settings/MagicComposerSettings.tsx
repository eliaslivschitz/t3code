import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerAssessResult,
  type MagicComposerSettings as MagicComposerSettingsData,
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
  const canAssess = useAtomValue(magicComposerEnvironment.assess.permissionAtom(environmentId));
  const runAssess = useAtomCommand(magicComposerEnvironment.assess);

  const handleRun = () => {
    const trimmed = prompt.trim();
    if (!trimmed || running || !canAssess) return;
    setRunning(true);
    setError(null);
    void runAssess({
      environmentId,
      input: {
        text: trimmed,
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

  return (
    <SettingsSection id="magic-composer-try-it" title={gt`Try it`}>
      <div className="space-y-2.5 px-4 py-3">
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
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        {result ? (
          <div className="space-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                {result.tasks !== undefined && result.tasks.length > 0
                  ? gt`Would route ${{ count: result.tasks.length }} tasks`
                  : gt`Would send as-is`}
              </span>
              <span className="text-2xs text-muted-foreground tabular-nums">
                {result.confidence !== undefined
                  ? `${Math.round(result.confidence * 100)}%`
                  : result.reason === "not_configured"
                    ? gt`Set a Decision Engine key in Settings → Decision Engine.`
                    : (result.reason ?? "")}
                {formatLatencyMs(result.latencyMs)}
                {result.engine ? ` · ${result.engine}` : ""}
              </span>
            </div>
            {result.tasks !== undefined && result.tasks.length > 0 ? (
              <RouteTaskList tasks={result.tasks} />
            ) : null}
          </div>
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

  const updateMc = (patch: Partial<MagicComposerSettingsData>) => {
    updateSettings({ magicComposer: patch });
  };

  const minPercent = Math.round(mc.minConfidence * 100);
  const defaultMinPercent = Math.round(DEFAULT_MAGIC_COMPOSER_SETTINGS.minConfidence * 100);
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
          {...searchableSetting("magic-composer-min-confidence")}
          description={gt`Only propose a split or draft fill when the Decision Engine meets this threshold (50–95%).`}
          resetAction={
            minPercent !== defaultMinPercent ? (
              <SettingResetButton
                ariaLabel={gt`Reset minimum confidence to default`}
                onClick={() =>
                  updateMc({ minConfidence: DEFAULT_MAGIC_COMPOSER_SETTINGS.minConfidence })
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
                if (typeof next !== "number" || !Number.isFinite(next)) return;
                const clamped = Math.min(95, Math.max(50, Math.round(next))) / 100;
                updateMc({ minConfidence: clamped });
              }}
            >
              <NumberFieldGroup className="w-20">
                <NumberFieldInput
                  aria-label={gt`Minimum confidence (%)`}
                  onKeyDown={commitNumberFieldOnEnter}
                />
              </NumberFieldGroup>
            </NumberField>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting("magic-composer-auto-confidence")}
          description={gt`At or above this confidence, routing runs on its own with a few seconds to undo. Below it, you confirm first.`}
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
              min={50}
              max={99}
              step={1}
              format={NO_GROUPING}
              value={autoPercent}
              onValueCommitted={(next) => {
                if (typeof next !== "number" || !Number.isFinite(next)) return;
                updateMc({ autoConfidence: Math.min(99, Math.max(50, Math.round(next))) / 100 });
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
    </SettingsPageContainer>
  );
}
