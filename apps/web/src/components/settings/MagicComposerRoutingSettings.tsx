import { useAtomValue } from "@effect/atom-react";
import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerImportBbResult,
  type MagicComposerRotationEntry,
  type MagicComposerSettings as MagicComposerSettingsData,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type UpdateMc = (patch: Partial<MagicComposerSettingsData>) => void;

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const AUTO_EFFORT = "__auto__";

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

function ImportFromBbRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const canImport = useAtomValue(magicComposerEnvironment.importBb.permissionAtom(environmentId));
  const runImport = useAtomCommand(magicComposerEnvironment.importBb, { reportFailure: false });
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<MagicComposerImportBbResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleImport = () => {
    setRunning(true);
    setError(null);
    void runImport({ environmentId, input: {} })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setResult(outcome.value);
          return;
        }
        const squashed = Cause.squash(outcome.cause);
        setError(squashed instanceof Error ? squashed.message : String(squashed));
      })
      .finally(() => setRunning(false));
  };

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-import-bb")}
        description={gt`Copy the model rotation, notes, instructions and effort levels from BB Magic Compose on this machine.`}
        control={
          <Button size="xs" disabled={!canImport || running} onClick={handleImport}>
            <DownloadIcon className="size-3" />
            {running ? <T>Importing…</T> : <T>Import from BB</T>}
          </Button>
        }
      />
      {error ? <p className="px-4 pb-3 text-xs text-destructive">{error}</p> : null}
      {result ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          {gt`Imported ${{ count: result.imported.rotation }} models and ${{ instructions: result.imported.instructions }} instruction fields.`}
          {result.skipped.length > 0
            ? ` ${gt`Not available here: ${{ list: result.skipped.join(", ") }}`}`
            : ""}
        </p>
      ) : null}
    </>
  );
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
      <SettingsSection id="magic-composer-import" title="BB">
        <ImportFromBbRow environmentId={environmentId} />
      </SettingsSection>
      <SystemProjectsSection environmentId={environmentId} mc={mc} updateMc={updateMc} />
      <ModelRotationSection environmentId={environmentId} mc={mc} updateMc={updateMc} />
    </>
  );
}
