import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerRotationEntry,
  type MagicComposerSettings as MagicComposerSettingsData,
  type MagicComposerSettingsPatch,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type UpdateMc = (patch: MagicComposerSettingsPatch) => void;

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const AUTO_EFFORT = "__auto__";
const UNSET = "__unset__";
const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };
const MAX_UNDO_SECONDS = Math.floor(2_147_483_647 / 1000);
const DESTINATION_KINDS = ["here", "thread", "new", "fork"] as const;
const DEFAULT_PIPELINE = ["engine"] as const;

function rotationKey(entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">): string {
  return `${entry.instanceId}:${entry.model}`;
}

function modelLabel(
  providers: ReadonlyArray<ServerProvider>,
  entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === entry.model);
  return `${provider?.displayName ?? entry.instanceId} · ${model?.name ?? entry.model}`;
}

function triStateValue(value: boolean | null | undefined): string {
  if (value === undefined || value === null) return UNSET;
  return value ? "on" : "off";
}

function stageRows(stages: ReadonlyArray<"engine" | "agent">) {
  const seen = new Map<string, number>();
  const rows: Array<{
    readonly stage: "engine" | "agent";
    readonly key: string;
    readonly index: number;
  }> = [];
  for (const stage of stages) {
    const count = (seen.get(stage) ?? 0) + 1;
    seen.set(stage, count);
    rows.push({ stage, key: `${stage}#${count}`, index: rows.length });
  }
  return rows;
}

function SystemProjectsSection({
  environmentId,
  mc,
  updateMc,
}: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const selected = new Set<ProjectId>(mc.systemProjectIds);

  const toggle = (projectId: ProjectId, checked: boolean) => {
    const next = checked
      ? [...mc.systemProjectIds, projectId].slice(0, MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS)
      : mc.systemProjectIds.filter((id) => id !== projectId);
    updateMc({ systemProjectIds: next });
  };

  return (
    <SettingsSection id="magic-composer-system-projects" title={gt`System projects`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-system-projects")}
        description={gt`Besides the project you are working in, Magic Composer can hand work to these projects, such as a T3 Code bug noticed while working elsewhere.`}
      />
      <div className="grid gap-1.5 px-4 pb-3 sm:grid-cols-2">
        {projects.map((project) => (
          <label key={project.id} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={selected.has(project.id)}
              onCheckedChange={(checked) => toggle(project.id, Boolean(checked))}
            />
            <span className="truncate">{project.title}</span>
          </label>
        ))}
      </div>
    </SettingsSection>
  );
}

function RotationNoteField({
  value,
  onSave,
  label,
}: {
  readonly value: string;
  readonly onSave: (next: string) => void;
  readonly label: string;
}) {
  const [draft, setDraft] = useState(value);
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    setDraft(value);
  }
  return (
    <Textarea
      aria-label={label}
      rows={2}
      maxLength={MAGIC_COMPOSER_NOTE_MAX_CHARS}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== value) onSave(draft);
      }}
    />
  );
}

function ModelRotationSection({
  environmentId,
  mc,
  updateMc,
}: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const providers = useEnvironmentProviders().get(environmentId) ?? NO_PROVIDERS;
  const inRotation = new Set(mc.modelRotation.map(rotationKey));
  const addable = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => !inRotation.has(`${provider.instanceId}:${model.slug}`))
        .map((model) => ({ instanceId: provider.instanceId, model: model.slug })),
    );

  const replaceEntry = (index: number, next: MagicComposerRotationEntry) =>
    updateMc({ modelRotation: mc.modelRotation.map((entry, i) => (i === index ? next : entry)) });

  return (
    <SettingsSection id="magic-composer-models" title={gt`Models & effort`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-rotation")}
        description={gt`Models Magic Composer may pick for new threads. The note tells it when to use each one.`}
        control={
          addable.length > 0 && mc.modelRotation.length < MAGIC_COMPOSER_MAX_ROTATION_ENTRIES ? (
            <Select
              value=""
              onValueChange={(value) => {
                const picked = addable.find((candidate) => rotationKey(candidate) === value);
                if (!picked) return;
                updateMc({
                  modelRotation: [
                    ...mc.modelRotation,
                    { instanceId: picked.instanceId, model: picked.model, note: "", effort: null },
                  ],
                });
              }}
            >
              <SelectTrigger aria-label={gt`Add model`} className="w-48" size="sm">
                <SelectValue>{gt`Add model`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {addable.map((candidate) => (
                  <SelectItem key={rotationKey(candidate)} value={rotationKey(candidate)}>
                    {modelLabel(providers, candidate)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null
        }
      />
      <div className="space-y-3 px-4 pb-3">
        {mc.modelRotation.map((entry, index) => (
          <div key={rotationKey(entry)} className="space-y-1.5 border-t border-border pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm font-medium">{modelLabel(providers, entry)}</span>
              <div className="flex items-center gap-1.5">
                <Select
                  value={entry.effort ?? AUTO_EFFORT}
                  onValueChange={(value) => {
                    if (value === null) return;
                    replaceEntry(index, {
                      ...entry,
                      effort: value === AUTO_EFFORT ? null : value,
                    });
                  }}
                >
                  <SelectTrigger aria-label={gt`Fallback effort`} className="w-28" size="sm">
                    <SelectValue>{entry.effort ?? gt`Auto`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={AUTO_EFFORT}>{gt`Auto`}</SelectItem>
                    {MAGIC_COMPOSER_EFFORT_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {level}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Remove model`}
                  onClick={() =>
                    updateMc({ modelRotation: mc.modelRotation.filter((_, i) => i !== index) })
                  }
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </div>
            </div>
            <RotationNoteField
              label={gt`When to use this model`}
              value={entry.note}
              onSave={(note) => replaceEntry(index, { ...entry, note })}
            />
          </div>
        ))}
      </div>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-efforts")}
        description={gt`Effort levels Magic Composer may pick. Ultra and ultracode cost far more, so they start off.`}
      />
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 pb-3">
        {MAGIC_COMPOSER_EFFORT_LEVELS.map((level) => (
          <label key={level} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={mc.allowedEfforts.includes(level)}
              onCheckedChange={(checked) =>
                updateMc({
                  allowedEfforts: checked
                    ? MAGIC_COMPOSER_EFFORT_LEVELS.filter(
                        (candidate) => candidate === level || mc.allowedEfforts.includes(candidate),
                      )
                    : mc.allowedEfforts.filter((candidate) => candidate !== level),
                })
              }
            />
            {level}
          </label>
        ))}
      </div>
    </SettingsSection>
  );
}

function RulesPipelineSection({
  environmentId,
  mc,
  updateMc,
}: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const providers = useEnvironmentProviders().get(environmentId) ?? NO_PROVIDERS;
  const enabledModels = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        instanceId: provider.instanceId,
        model: model.slug,
      })),
    );
  const pipelineUnset = mc.pipeline === undefined;
  const stages = mc.pipeline ?? DEFAULT_PIPELINE;
  const agentSelection = mc.agentModelSelection ?? null;
  const agentKey = agentSelection ? rotationKey(agentSelection) : UNSET;
  const allowed = mc.allowedDestinations;
  const undoSeconds = mc.undoMs === undefined ? null : mc.undoMs / 1000;

  const persistPipeline = (next: ReadonlyArray<"engine" | "agent">) => {
    if (next.length === 0) {
      updateMc({ pipeline: null });
      return;
    }
    updateMc({ pipeline: [...next] });
  };

  const moveStage = (index: number, delta: number) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= stages.length) return;
    const next = [...stages];
    const current = next[index];
    const swap = next[nextIndex];
    if (current === undefined || swap === undefined) return;
    next[index] = swap;
    next[nextIndex] = current;
    persistPipeline(next);
  };

  const destinationLabel = (kind: (typeof DESTINATION_KINDS)[number]) => {
    switch (kind) {
      case "here":
        return gt`This thread`;
      case "thread":
        return gt`Existing thread`;
      case "new":
        return gt`New thread`;
      case "fork":
        return gt`Fork current thread`;
    }
  };

  const toggleDestination = (kind: (typeof DESTINATION_KINDS)[number], checked: boolean) => {
    const current = allowed ?? DESTINATION_KINDS;
    const next = checked
      ? DESTINATION_KINDS.filter((candidate) => candidate === kind || current.includes(candidate))
      : current.filter((candidate) => candidate !== kind);
    updateMc({ allowedDestinations: next });
  };

  const triStateLabel = (value: boolean | undefined) =>
    value === undefined ? gt`Unset` : value ? gt`On` : gt`Off`;
  const undoActionLabel =
    mc.undoAction === "sendHere"
      ? gt`Send here`
      : mc.undoAction === "keepDraft"
        ? gt`Keep draft`
        : gt`Unset`;
  const onNoDecisionLabel =
    mc.onNoDecision === "hold"
      ? gt`Hold in composer`
      : mc.onNoDecision === "continue"
        ? gt`Continue here`
        : gt`Unset`;
  const onDependencyLabel =
    mc.onDependency === "hold"
      ? gt`Hold`
      : mc.onDependency === "together"
        ? gt`Keep together`
        : mc.onDependency === "review"
          ? gt`Ask to review`
          : gt`Unset`;

  return (
    <SettingsSection id="magic-composer-rules" title={gt`Rules & pipeline`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-pipeline")}
        description={
          pipelineUnset
            ? gt`No saved pipeline. Magic Composer uses the Decision Engine by default. Add Decision Engine or Fast agent stages in any order, including repeats.`
            : gt`Ordered stages Magic Composer runs. Repeats are allowed.`
        }
        resetAction={
          pipelineUnset ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset pipeline to default`}
              onClick={() => updateMc({ pipeline: null })}
            />
          )
        }
      />
      <div className="space-y-2 px-4 pb-3">
        {pipelineUnset ? (
          <p className="text-sm text-muted-foreground">{gt`Default: Decision Engine`}</p>
        ) : null}
        <ul className="space-y-1.5">
          {stageRows(stages).map((row) => (
            <li key={row.key} className="flex items-center justify-between gap-2">
              <span className="text-sm">
                {row.index + 1}. {row.stage === "engine" ? gt`Decision Engine` : gt`Fast agent`}
                {pipelineUnset ? (
                  <>
                    {" · "}
                    {gt`default`}
                  </>
                ) : null}
              </span>
              {pipelineUnset ? null : (
                <div className="flex items-center gap-1">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Move stage up`}
                    disabled={row.index === 0}
                    onClick={() => moveStage(row.index, -1)}
                  >
                    <ChevronUpIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Move stage down`}
                    disabled={row.index === stages.length - 1}
                    onClick={() => moveStage(row.index, 1)}
                  >
                    <ChevronDownIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Remove stage`}
                    onClick={() => persistPipeline(stages.filter((_, i) => i !== row.index))}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            onClick={() =>
              persistPipeline([...(pipelineUnset ? DEFAULT_PIPELINE : stages), "engine"])
            }
          >
            {gt`Add Decision Engine`}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            onClick={() =>
              persistPipeline([...(pipelineUnset ? DEFAULT_PIPELINE : stages), "agent"])
            }
          >
            {gt`Add Fast agent`}
          </Button>
        </div>
      </div>

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-agent-model")}
        description={gt`Model used when a Fast agent stage runs. Leave unset to skip a saved agent model.`}
        resetAction={
          agentSelection ? (
            <SettingResetButton
              ariaLabel={gt`Clear fast agent model`}
              onClick={() => updateMc({ agentModelSelection: null })}
            />
          ) : null
        }
        control={
          <Select
            value={agentKey}
            onValueChange={(value) => {
              if (value === null) return;
              if (value === UNSET) {
                updateMc({ agentModelSelection: null });
                return;
              }
              const picked = enabledModels.find((candidate) => rotationKey(candidate) === value);
              if (!picked) return;
              const next: ModelSelection = { instanceId: picked.instanceId, model: picked.model };
              updateMc({ agentModelSelection: next });
            }}
          >
            <SelectTrigger aria-label={gt`Fast agent model`} className="w-56" size="sm">
              <SelectValue>
                {agentSelection ? modelLabel(providers, agentSelection) : gt`Unset / none`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset / none`}</SelectItem>
              {enabledModels.map((candidate) => (
                <SelectItem key={rotationKey(candidate)} value={rotationKey(candidate)}>
                  {modelLabel(providers, candidate)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-require-confirmation")}
        description={gt`Ask before a routing plan runs. Unset leaves the server default.`}
        control={
          <Select
            value={triStateValue(mc.requireConfirmation)}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ requireConfirmation: null });
              else if (value === "on") updateMc({ requireConfirmation: true });
              else if (value === "off") updateMc({ requireConfirmation: false });
            }}
          >
            <SelectTrigger aria-label={gt`Require confirmation`} className="w-36" size="sm">
              <SelectValue>{triStateLabel(mc.requireConfirmation)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="off">{gt`Off`}</SelectItem>
              <SelectItem value="on">{gt`On`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-allowed-destinations")}
        description={
          allowed === undefined
            ? gt`Unset (all destinations allowed). Uncheck destinations to restrict where work can be routed.`
            : allowed.length === 0
              ? gt`No destinations are allowed.`
              : gt`Only the checked destinations may receive routed work.`
        }
        resetAction={
          allowed === undefined ? null : (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => updateMc({ allowedDestinations: null })}
            >
              {gt`Reset (allow all)`}
            </Button>
          )
        }
      />
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 pb-3">
        {DESTINATION_KINDS.map((kind) => (
          <label key={kind} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={allowed === undefined || allowed.includes(kind)}
              onCheckedChange={(checked) => toggleDestination(kind, Boolean(checked))}
            />
            {destinationLabel(kind)}
          </label>
        ))}
      </div>

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-undo-ms")}
        description={gt`Seconds to wait before an automatic route runs. 0 shows no timer. Unset leaves the server default.`}
        resetAction={
          mc.undoMs === undefined ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset undo window`}
              onClick={() => updateMc({ undoMs: null })}
            />
          )
        }
        control={
          <NumberField
            min={0}
            max={MAX_UNDO_SECONDS}
            step={1}
            format={NO_GROUPING}
            value={undoSeconds}
            onValueCommitted={(next) => {
              if (typeof next !== "number" || !Number.isFinite(next)) return;
              const seconds = Math.min(MAX_UNDO_SECONDS, Math.max(0, Math.round(next)));
              updateMc({ undoMs: seconds * 1000 });
            }}
          >
            <NumberFieldGroup className="w-20">
              <NumberFieldInput
                aria-label={gt`Undo window (seconds)`}
                onKeyDown={commitNumberFieldOnEnter}
              />
            </NumberFieldGroup>
          </NumberField>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-undo-action")}
        description={gt`What Undo does during the automatic countdown.`}
        control={
          <Select
            value={mc.undoAction ?? UNSET}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ undoAction: null });
              else if (value === "sendHere" || value === "keepDraft")
                updateMc({ undoAction: value });
            }}
          >
            <SelectTrigger aria-label={gt`Undo action`} className="w-40" size="sm">
              <SelectValue>{undoActionLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="sendHere">{gt`Send here`}</SelectItem>
              <SelectItem value="keepDraft">{gt`Keep draft`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-use-memory")}
        description={gt`Let Magic Composer use saved memory while routing.`}
        control={
          <Select
            value={triStateValue(mc.useMemory)}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ useMemory: null });
              else if (value === "on") updateMc({ useMemory: true });
              else if (value === "off") updateMc({ useMemory: false });
            }}
          >
            <SelectTrigger aria-label={gt`Use memory`} className="w-36" size="sm">
              <SelectValue>{triStateLabel(mc.useMemory)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="off">{gt`Off`}</SelectItem>
              <SelectItem value="on">{gt`On`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-record-tasks")}
        description={gt`Record routed tasks after a plan runs.`}
        control={
          <Select
            value={triStateValue(mc.recordTasks)}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ recordTasks: null });
              else if (value === "on") updateMc({ recordTasks: true });
              else if (value === "off") updateMc({ recordTasks: false });
            }}
          >
            <SelectTrigger aria-label={gt`Record tasks`} className="w-36" size="sm">
              <SelectValue>{triStateLabel(mc.recordTasks)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="off">{gt`Off`}</SelectItem>
              <SelectItem value="on">{gt`On`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-open-destination")}
        description={gt`Open the destination thread after a routed send is accepted.`}
        control={
          <Select
            value={triStateValue(mc.openDestination)}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ openDestination: null });
              else if (value === "on") updateMc({ openDestination: true });
              else if (value === "off") updateMc({ openDestination: false });
            }}
          >
            <SelectTrigger aria-label={gt`Open destination`} className="w-36" size="sm">
              <SelectValue>{triStateLabel(mc.openDestination)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="off">{gt`Off`}</SelectItem>
              <SelectItem value="on">{gt`On`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-on-no-decision")}
        description={gt`What to do when Magic Composer cannot decide where the prompt belongs.`}
        control={
          <Select
            value={mc.onNoDecision ?? UNSET}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ onNoDecision: null });
              else if (value === "hold" || value === "continue") updateMc({ onNoDecision: value });
            }}
          >
            <SelectTrigger aria-label={gt`On no decision`} className="w-44" size="sm">
              <SelectValue>{onNoDecisionLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="hold">{gt`Hold in composer`}</SelectItem>
              <SelectItem value="continue">{gt`Continue here`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-on-dependency")}
        description={gt`What to do when tasks in the same prompt depend on each other.`}
        control={
          <Select
            value={mc.onDependency ?? UNSET}
            onValueChange={(value) => {
              if (value === UNSET) updateMc({ onDependency: null });
              else if (value === "hold" || value === "together" || value === "review") {
                updateMc({ onDependency: value });
              }
            }}
          >
            <SelectTrigger aria-label={gt`On dependent tasks`} className="w-44" size="sm">
              <SelectValue>{onDependencyLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={UNSET}>{gt`Unset`}</SelectItem>
              <SelectItem value="hold">{gt`Hold`}</SelectItem>
              <SelectItem value="together">{gt`Keep together`}</SelectItem>
              <SelectItem value="review">{gt`Ask to review`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

export function MagicComposerRoutingSettings({
  environmentId,
  mc,
  updateMc,
}: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  return (
    <>
      <SystemProjectsSection environmentId={environmentId} mc={mc} updateMc={updateMc} />
      <ModelRotationSection environmentId={environmentId} mc={mc} updateMc={updateMc} />
      <RulesPipelineSection environmentId={environmentId} mc={mc} updateMc={updateMc} />
    </>
  );
}
