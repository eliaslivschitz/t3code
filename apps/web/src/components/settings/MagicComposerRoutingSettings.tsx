import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type MagicComposerModelTier,
  type MagicComposerRotationEntry,
  type MagicComposerSettings as MagicComposerSettingsData,
  type MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  magicComposerSystemProjectState,
  mergeMagicComposerProviders,
  missingMagicComposerSystemProjects,
  toggleMagicComposerSystemProject,
} from "@t3tools/client-runtime/state/magic-composer-sync";
import {
  MAGIC_COMPOSER_DESTINATION_KINDS,
  type MagicComposerDestinationKind,
} from "@t3tools/shared/magicComposer";
import { useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { useProjects } from "../../state/entities";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { magicComposerSync } from "../../state/magicComposerSync";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { countProjectDisplayNames, settingsScopeProjectMachines } from "./settingsScopeAxis";
import { useSearchableSetting, type SettingsSearchItemId } from "./settingsSearch";
import { OpenStudioButton } from "./StudioSettingsRow";
import { useSettingsProjectGroups } from "./useSettingsProjectGroups";

type UpdateMc = (patch: MagicComposerSettingsPatch) => void;

const UNSET = "__unset__";
const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };
/** The longest wait that a timer takes. */
const MAX_UNDO_SECONDS = Math.floor(2_147_483_647 / 1000);
const DEFAULT_AUTO_CONFIDENCE = DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence;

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
  mc,
  updateMc,
}: {
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environments } = useEnvironments();
  const machines = useAtomValue(magicComposerSync.machinesAtom);
  const groups = useSettingsProjectGroups();
  const nameCounts = countProjectDisplayNames(groups);
  const { systemProjectIds } = mc;
  const missing = missingMagicComposerSystemProjects(systemProjectIds, useProjects());

  return (
    <SettingsSection id="magic-composer-system-projects" title={gt`System projects`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-system-projects")}
        description={gt`Besides the project you are working in, Magic Composer can hand work to up to ${{ count: MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS }} of these projects, such as a T3 Code bug noticed while working elsewhere. When none are selected, the T3 Code project is included automatically on every environment that has it.`}
      />
      <div className="grid gap-1.5 px-4 py-3 sm:grid-cols-2">
        {groups.map((group) => {
          const members = group.memberProjects;
          const state = magicComposerSystemProjectState(systemProjectIds, members);
          const next = toggleMagicComposerSystemProject({
            systemProjectIds,
            members,
            selected: state !== "all",
            machines,
          });
          return (
            <label key={group.projectKey} className="flex min-w-0 items-center gap-2 text-sm">
              <Checkbox
                checked={state === "all"}
                indeterminate={state === "some"}
                disabled={next === null}
                onCheckedChange={() => {
                  if (next !== null) updateMc({ systemProjectIds: next });
                }}
              />
              <span className="truncate">{group.displayName}</span>
              {(nameCounts.get(group.displayName) ?? 0) > 1 ? (
                <span className="truncate text-xs text-muted-foreground">
                  {settingsScopeProjectMachines(group, environments).join(", ")}
                </span>
              ) : null}
            </label>
          );
        })}
        {missing.map(({ name, label, remaining }) => (
          <label key={name} className="flex min-w-0 items-center gap-2 text-sm">
            <Checkbox checked onCheckedChange={() => updateMc({ systemProjectIds: remaining })} />
            <span className="min-w-0 break-words">
              {label}{" "}
              <span className="text-xs text-muted-foreground">
                {gt`Not on a connected environment`}
              </span>
            </span>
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
  mc,
  updateMc,
}: {
  readonly mc: MagicComposerSettingsData;
  readonly updateMc: UpdateMc;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const providers = mergeMagicComposerProviders(useEnvironmentProviders().values());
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
                  value={entry.tier ?? "standard"}
                  onValueChange={(value) => {
                    if (value === "light" || value === "standard" || value === "strong") {
                      replaceEntry(index, { ...entry, tier: value as MagicComposerModelTier });
                    }
                  }}
                >
                  <SelectTrigger aria-label={gt`Model strength`} className="w-28" size="sm">
                    <SelectValue>
                      {entry.tier === "strong"
                        ? gt`Strong`
                        : entry.tier === "light"
                          ? gt`Light`
                          : gt`Standard`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="light">{gt`Light`}</SelectItem>
                    <SelectItem value="standard">{gt`Standard`}</SelectItem>
                    <SelectItem value="strong">{gt`Strong`}</SelectItem>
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
        description={gt`Effort levels Magic Composer may pick. Ultra, ultracode, ultrathink, and persistent cost far more, so they start off.`}
      />
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 py-3">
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
  const providers = mergeMagicComposerProviders(useEnvironmentProviders().values());
  const models = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({ instanceId: provider.instanceId, model: model.slug })),
    );
  const agent = mc.agentModelSelection ?? null;
  const agentModelMissing = agent === null && (mc.pipeline?.includes("agent") ?? false);
  const autoPercent = Math.round(mc.autoConfidence * 100);
  const allowed = mc.allowedDestinations;
  const destinationLabels: Record<MagicComposerDestinationKind, string> = {
    here: gt`This thread`,
    thread: gt`Existing thread`,
    sideChat: gt`Side chat`,
    fork: gt`Fork`,
    new: gt`New thread`,
  };
  const isDrawn = mc.flow !== undefined;
  const skipShortPresets = [3, 6, 10] as const;
  const skipShortValue =
    mc.skipShortFollowUpWords === undefined ? UNSET : String(mc.skipShortFollowUpWords);
  const skipShortChoices = [
    { value: UNSET, label: gt`Always check`, patch: { skipShortFollowUpWords: null } },
    ...skipShortPresets.map((words) => ({
      value: String(words),
      label: gt`Up to ${{ count: words }} words`,
      patch: { skipShortFollowUpWords: words },
    })),
    ...(mc.skipShortFollowUpWords !== undefined &&
    !skipShortPresets.includes(mc.skipShortFollowUpWords as 3 | 6 | 10)
      ? [
          {
            value: String(mc.skipShortFollowUpWords),
            label: gt`Up to ${{ count: mc.skipShortFollowUpWords }} words`,
            patch: { skipShortFollowUpWords: mc.skipShortFollowUpWords },
          },
        ]
      : []),
  ];
  const choiceRows: ReadonlyArray<{
    /** A drawn way says this itself. */
    readonly replaced?: true;
    readonly search: SettingsSearchItemId;
    readonly label: string;
    readonly description: string;
    readonly value: string;
    readonly choices: ReadonlyArray<{
      readonly value: string;
      readonly label: string;
      readonly patch: MagicComposerSettingsPatch;
    }>;
  }> = [
    {
      replaced: true,
      search: "magic-composer-skip-short-follow-up",
      label: gt`Skip short replies`,
      description: gt`Send short replies in open threads straight here without checking.`,
      value: skipShortValue,
      choices: skipShortChoices,
    },
    {
      replaced: true,
      search: "magic-composer-require-confirmation",
      label: gt`Require confirmation`,
      description: gt`Ask before a routing plan runs.`,
      value: triStateValue(mc.requireConfirmation),
      choices: [
        { value: UNSET, label: gt`Default (Auto)`, patch: { requireConfirmation: null } },
        { value: "off", label: gt`Auto when confident`, patch: { requireConfirmation: false } },
        { value: "on", label: gt`Always confirm`, patch: { requireConfirmation: true } },
      ],
    },
    {
      search: "magic-composer-undo-action",
      label: gt`Undo action`,
      description: gt`What Undo does during the automatic countdown.`,
      value: mc.undoAction ?? UNSET,
      choices: [
        { value: UNSET, label: gt`Default`, patch: { undoAction: null } },
        { value: "sendHere", label: gt`Send here`, patch: { undoAction: "sendHere" } },
        { value: "keepDraft", label: gt`Keep draft`, patch: { undoAction: "keepDraft" } },
      ],
    },
    {
      replaced: true,
      search: "magic-composer-on-no-decision",
      label: gt`On no decision`,
      description: gt`When Magic Composer cannot decide where the prompt belongs. Default stops and asks rather than silently continuing.`,
      value: mc.onNoDecision ?? UNSET,
      choices: [
        { value: UNSET, label: gt`Default`, patch: { onNoDecision: null } },
        { value: "hold", label: gt`Hold in composer`, patch: { onNoDecision: "hold" } },
        { value: "continue", label: gt`Continue here`, patch: { onNoDecision: "continue" } },
      ],
    },
    {
      replaced: true,
      search: "magic-composer-on-dependency",
      label: gt`On dependent tasks`,
      description: gt`When tasks in one prompt depend on each other. Default runs plain sequences and asks when a task needs another's result or a condition.`,
      value: mc.onDependency ?? UNSET,
      choices: [
        { value: UNSET, label: gt`Default`, patch: { onDependency: null } },
        { value: "hold", label: gt`Hold`, patch: { onDependency: "hold" } },
        { value: "together", label: gt`Keep together`, patch: { onDependency: "together" } },
        { value: "review", label: gt`Ask to review`, patch: { onDependency: "review" } },
      ],
    },
  ];

  const backToRules = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Go back to the usual way? The way you drew is deleted, and the settings you had before it apply again.`,
    );
    if (confirmed) updateMc({ flow: null });
  };

  return (
    <SettingsSection id="magic-composer-rules" title={gt`How it decides`}>
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-pipeline")}
        description={
          isDrawn
            ? gt`You drew the way of your messages in the studio. What it knows, which models it uses and when it asks you are all set there.`
            : gt`The steps from your message to where it goes, on one canvas. Change them there, try a message without sending it, and follow past ones.`
        }
        resetAction={
          isDrawn || (mc.pipeline === undefined && mc.questions === undefined) ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset pipeline to default`}
              onClick={() => updateMc({ pipeline: null, questions: null })}
            />
          )
        }
        control={
          <div className="flex flex-wrap items-center gap-1.5">
            {isDrawn ? (
              <Button size="xs" variant="ghost" onClick={() => void backToRules()}>
                {gt`Back to the usual way`}
              </Button>
            ) : null}
            <OpenStudioButton feature="magic" at="all" environmentId={environmentId} />
          </div>
        }
      />
      {isDrawn ? null : (
        <>
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-agent-model")}
            description={gt`Model that Agent stages run.`}
            status={
              agentModelMissing ? (
                <span className="text-warning">{gt`Choose a fast agent model for Agent stages to run`}</span>
              ) : null
            }
            resetAction={
              agent ? (
                <SettingResetButton
                  ariaLabel={gt`Clear fast agent model`}
                  onClick={() => updateMc({ agentModelSelection: null })}
                />
              ) : null
            }
            control={
              <Select
                value={agent ? rotationKey(agent) : UNSET}
                onValueChange={(value) => {
                  const picked = models.find((candidate) => rotationKey(candidate) === value);
                  if (picked) updateMc({ agentModelSelection: picked });
                  else if (value === UNSET) updateMc({ agentModelSelection: null });
                }}
              >
                <SelectTrigger aria-label={gt`Fast agent model`} className="w-56" size="sm">
                  <SelectValue>
                    {agent ? modelLabel(providers, agent) : gt`Pick agent model`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNSET}>{gt`Unset / none`}</SelectItem>
                  {models.map((candidate) => (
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
            {...searchableSetting("magic-composer-auto-confidence")}
            description={gt`At or above this confidence, routing runs on its own with a few seconds to undo. Below it, you see a card and choose.`}
            resetAction={
              autoPercent === Math.round(DEFAULT_AUTO_CONFIDENCE * 100) ? null : (
                <SettingResetButton
                  ariaLabel={gt`Reset automatic routing confidence to default`}
                  onClick={() => updateMc({ autoConfidence: DEFAULT_AUTO_CONFIDENCE })}
                />
              )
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
        </>
      )}
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-undo-ms")}
        description={gt`Seconds to wait before an automatic route runs. 0 shows no timer. Empty uses the default.`}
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
            value={mc.undoMs === undefined ? null : mc.undoMs / 1000}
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
      {choiceRows
        .filter((row) => !(isDrawn && row.replaced))
        .map((row) => (
          <SettingsRow
            key={row.search}
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting(row.search)}
            description={row.description}
            control={
              <Select
                value={row.value}
                onValueChange={(value) => {
                  const picked = row.choices.find((choice) => choice.value === value);
                  if (picked) updateMc(picked.patch);
                }}
              >
                <SelectTrigger aria-label={row.label} className="w-52" size="sm">
                  <SelectValue>
                    {row.choices.find((choice) => choice.value === row.value)?.label}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {row.choices.map((choice) => (
                    <SelectItem key={choice.value} value={choice.value}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ))}
      <SettingsRow
        serverScoped
        settingKeys={["magicComposer"]}
        {...searchableSetting("magic-composer-allowed-destinations")}
        description={
          allowed === undefined
            ? gt`All destinations are allowed. Uncheck one to block it.`
            : allowed.length === 0
              ? gt`No destinations are allowed.`
              : gt`Only the checked destinations may receive routed work.`
        }
        status={
          !isDrawn && mc.modelRotation.length === 0
            ? gt`Add a model below to enable automatic new-thread routing`
            : null
        }
        resetAction={
          allowed === undefined ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset allowed destinations to default`}
              onClick={() => updateMc({ allowedDestinations: null })}
            />
          )
        }
      />
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 py-3">
        {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => (
          <label key={kind} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={allowed?.includes(kind) ?? true}
              onCheckedChange={(checked) =>
                updateMc({
                  allowedDestinations: MAGIC_COMPOSER_DESTINATION_KINDS.filter((candidate) =>
                    candidate === kind ? checked : (allowed?.includes(candidate) ?? true),
                  ),
                })
              }
            />
            {destinationLabels[kind]}
          </label>
        ))}
      </div>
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
      {triStateRows
        .filter((row) => !(mc.flow !== undefined && row.key === "useMemory"))
        .map((row) => (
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
