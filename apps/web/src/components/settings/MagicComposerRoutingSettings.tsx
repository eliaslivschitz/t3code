import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerRotationEntry,
  type MagicComposerSettings as MagicComposerSettingsData,
  type MagicComposerSettingsPatch,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { MagicComposerPipelineCanvas } from "./MagicComposerPipelineCanvas";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type UpdateMc = (patch: MagicComposerSettingsPatch) => void;

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const UNSET = "__unset__";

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

export function MagicComposerSystemProjectsSection({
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
        description={gt`Besides the project you are working in, Magic Composer can hand work to these projects, such as a T3 Code bug noticed while working elsewhere. When none are selected, the T3 Code project is included automatically if it is on this environment.`}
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

export function MagicComposerModelsSection({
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
        description={gt`Effort levels Magic Composer may pick. Ultra, ultracode, ultrathink, and persistent cost far more, so they start off.`}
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

export function MagicComposerHowItDecidesSection({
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
  const pipelineUnset = mc.pipeline === undefined;

  return (
    <SettingsSection id="magic-composer-rules" title={gt`How it decides`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-pipeline")}
        description={
          pipelineUnset
            ? gt`No saved pipeline. Magic Composer uses the Decision Engine by default. Select a stage, the gate, or a destination to edit it.`
            : gt`Ordered stages Magic Composer runs. Repeats are allowed. Select a stage, the gate, or a destination to edit it.`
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
      <MagicComposerPipelineCanvas mc={mc} providers={providers} updateMc={updateMc} />
    </SettingsSection>
  );
}

export function MagicComposerAfterSendingSection({
  mc,
  updateMc,
}: {
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const triStateLabel = (value: boolean | undefined, fallback: string) =>
    value === undefined ? fallback : value ? gt`On` : gt`Off`;
  const triStateRows = [
    {
      key: "openDestination",
      search: "magic-composer-open-destination",
      title: gt`Open destination`,
      description: gt`Open the destination thread after a routed send is accepted.`,
      value: mc.openDestination,
      fallback: gt`Default (Off)`,
    },
    {
      key: "useMemory",
      search: "magic-composer-use-memory",
      title: gt`Use memory`,
      description: gt`Let Magic Composer use saved memory while routing.`,
      value: mc.useMemory,
      fallback: gt`Default (On)`,
    },
    {
      key: "recordTasks",
      search: "magic-composer-record-tasks",
      title: gt`Create Beads tasks`,
      description: gt`Create Beads tasks when Magic Composer routes work.`,
      value: mc.recordTasks,
      fallback: gt`Default (On)`,
    },
  ] as const;

  return (
    <SettingsSection id="magic-composer-after-sending" title={gt`After sending & integrations`}>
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
            <SelectTrigger aria-label={gt`Magic Composer detail level`} className="w-36" size="sm">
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
      {triStateRows.map((row) => (
        <SettingsRow
          key={row.key}
          serverScoped
          settingKeys={["magicComposer"]}
          {...searchableSetting(row.search)}
          title={row.title}
          description={row.description}
          control={
            <Select
              value={triStateValue(row.value)}
              onValueChange={(value) => {
                if (value === UNSET) updateMc({ [row.key]: null });
                else if (value === "on") updateMc({ [row.key]: true });
                else if (value === "off") updateMc({ [row.key]: false });
              }}
            >
              <SelectTrigger aria-label={row.title} className="w-40" size="sm">
                <SelectValue>{triStateLabel(row.value, row.fallback)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={UNSET}>{row.fallback}</SelectItem>
                <SelectItem value="on">{gt`On`}</SelectItem>
                <SelectItem value="off">{gt`Off`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ))}
    </SettingsSection>
  );
}
