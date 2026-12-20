import { useAtomValue } from "@effect/atom-react";
import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerRotationEntry,
  type MagicComposerSettings,
  type MagicComposerSettingsPatch,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { Sheet } from "../../components/ui/Sheet";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const DESTINATION_KINDS = ["here", "thread", "new", "fork"] as const;
const UNDO_MS_OPTIONS = [0, 3_000, 6_000, 10_000, 15_000, 30_000] as const;

const rotationKey = (entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">) =>
  `${entry.instanceId}:${entry.model}`;

function modelLabel(
  providers: ReadonlyArray<ServerProvider>,
  entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">,
) {
  const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === entry.model);
  return `${provider?.displayName ?? entry.instanceId} · ${model?.name ?? entry.model}`;
}

function RotationNote(props: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onSave: (note: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.value);
  const [prev, setPrev] = useState(props.value);
  if (prev !== props.value) {
    setPrev(props.value);
    setDraft(props.value);
  }
  return (
    <AppTextInput
      multiline
      editable={!props.disabled}
      maxLength={MAGIC_COMPOSER_NOTE_MAX_CHARS}
      value={draft}
      onChangeText={setDraft}
      onBlur={() => {
        if (draft !== props.value) props.onSave(draft);
      }}
      placeholder={gt`When to use this model`}
      className="min-h-12 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
    />
  );
}

function nextPipelineKey(stages: ReadonlyArray<"engine" | "agent">, index: number): string {
  const stage = stages[index];
  const occurrence = stages.slice(0, index + 1).filter((item) => item === stage).length;
  return `${stage ?? "stage"}:${occurrence}`;
}

function triStateDetail(
  value: boolean | undefined,
  labels: { unset: string; on: string; off: string },
) {
  if (value === undefined) return labels.unset;
  return value ? labels.on : labels.off;
}

function undoMsDetail(undoMs: number | undefined, unset: string, noTimer: string) {
  if (undoMs === undefined) return unset;
  if (undoMs === 0) return noTimer;
  return `${Math.round(undoMs / 1000)}s`;
}

/** System projects, model rotation, effort levels, and flexible routing rules. */
export function MagicComposerRoutingSections(props: {
  readonly environmentId: EnvironmentId | null;
  readonly mc: MagicComposerSettings;
  readonly disabled: boolean;
  readonly save: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const { mc, save, disabled } = props;
  const projects = useProjects().filter((project) => project.environmentId === props.environmentId);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const providers =
    props.environmentId === null
      ? NO_PROVIDERS
      : (providersByEnvironment.get(props.environmentId) ?? NO_PROVIDERS);
  const [addOpen, setAddOpen] = useState(false);
  const [detailLevelOpen, setDetailLevelOpen] = useState(false);
  const [agentModelOpen, setAgentModelOpen] = useState(false);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [undoMsOpen, setUndoMsOpen] = useState(false);
  const [undoActionOpen, setUndoActionOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [recordTasksOpen, setRecordTasksOpen] = useState(false);
  const [openDestinationOpen, setOpenDestinationOpen] = useState(false);
  const [noDecisionOpen, setNoDecisionOpen] = useState(false);
  const [dependencyOpen, setDependencyOpen] = useState(false);

  const inRotation = new Set(mc.modelRotation.map(rotationKey));
  const addable = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => !inRotation.has(`${provider.instanceId}:${model.slug}`))
        .map((model) => ({ instanceId: provider.instanceId, model: model.slug })),
    );
  const agentModels = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        instanceId: provider.instanceId,
        model: model.slug,
      })),
    );
  const replaceEntry = (index: number, next: MagicComposerRotationEntry) =>
    save({ modelRotation: mc.modelRotation.map((entry, i) => (i === index ? next : entry)) });
  const pipeline = mc.pipeline;
  const allowed = mc.allowedDestinations;
  const agentSelection = mc.agentModelSelection;
  const unset = gt`Unset`;
  const onLabel = gt`On`;
  const offLabel = gt`Off`;
  const savePipeline = (next: ReadonlyArray<"engine" | "agent">) => {
    if (next.length === 0) save({ pipeline: null });
    else save({ pipeline: next });
  };
  const moveStage = (index: number, delta: number) => {
    if (pipeline === undefined) return;
    const target = index + delta;
    if (target < 0 || target >= pipeline.length) return;
    const next = [...pipeline];
    const current = next[index];
    const swap = next[target];
    if (current === undefined || swap === undefined) return;
    next[index] = swap;
    next[target] = current;
    save({ pipeline: next });
  };

  return (
    <>
      <SettingsSection title={gt`Details`}>
        <ListRow
          label={gt`Detail level`}
          detail={mc.detailLevel === "expanded" ? gt`Expanded` : gt`Compact`}
          disabled={disabled}
          onPress={() => setDetailLevelOpen(true)}
        />
      </SettingsSection>

      <SettingsSection
        title={gt`Flexible rules`}
        footer={gt`Leave a rule unset to keep the Decision Engine default. Empty allowed destinations block every route.`}
      >
        <View className="gap-1 px-4 py-3">
          <Text className="text-sm text-foreground">{gt`Pipeline`}</Text>
          <Text className="text-xs text-foreground-muted">
            {pipeline === undefined
              ? gt`Default (Decision Engine)`
              : pipeline.map((stage) => (stage === "agent" ? gt`Agent` : gt`Engine`)).join(" → ")}
          </Text>
        </View>
        {(pipeline ?? []).map((stage, index) => {
          const rowKey = nextPipelineKey(pipeline ?? [], index);
          return (
            <View key={rowKey} className="gap-1.5 px-4 py-2">
              <Text className="text-sm text-foreground">
                {`${index + 1}. ${stage === "agent" ? gt`Agent` : gt`Engine`}`}
              </Text>
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Move up`}
                  disabled={disabled || index === 0}
                  onPress={() => moveStage(index, -1)}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Move down`}
                  disabled={disabled || pipeline === undefined || index === pipeline.length - 1}
                  onPress={() => moveStage(index, 1)}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Remove`}
                  disabled={disabled}
                  onPress={() => savePipeline((pipeline ?? []).filter((_, i) => i !== index))}
                />
              </View>
            </View>
          );
        })}
        <ListRow
          label={gt`Add engine stage`}
          disabled={disabled}
          onPress={() => save({ pipeline: [...(pipeline ?? []), "engine"] })}
        />
        <ListRow
          label={gt`Add agent stage`}
          disabled={disabled}
          onPress={() => save({ pipeline: [...(pipeline ?? []), "agent"] })}
        />
        <ListRow
          label={gt`Reset pipeline to default`}
          disabled={disabled || pipeline === undefined}
          onPress={() => save({ pipeline: null })}
        />
        <ListRow
          label={gt`Fast agent model`}
          detail={
            agentSelection == null
              ? gt`Unset / none`
              : modelLabel(providers, {
                  instanceId: agentSelection.instanceId,
                  model: agentSelection.model,
                })
          }
          disabled={disabled}
          onPress={() => setAgentModelOpen(true)}
        />
        <ListRow
          label={gt`Require confirmation`}
          detail={triStateDetail(mc.requireConfirmation, { unset, on: onLabel, off: offLabel })}
          disabled={disabled}
          onPress={() => setConfirmationOpen(true)}
        />
        {DESTINATION_KINDS.map((kind) => (
          <SettingsSwitchRow
            key={kind}
            label={
              kind === "here"
                ? gt`Allow staying here`
                : kind === "thread"
                  ? gt`Allow existing threads`
                  : kind === "new"
                    ? gt`Allow new threads`
                    : gt`Allow forks`
            }
            value={allowed === undefined || allowed.includes(kind)}
            disabled={disabled}
            onValueChange={(checked) => {
              const current = allowed ?? DESTINATION_KINDS;
              const next = checked
                ? DESTINATION_KINDS.filter(
                    (candidate) => candidate === kind || current.includes(candidate),
                  )
                : current.filter((candidate) => candidate !== kind);
              save({ allowedDestinations: next });
            }}
          />
        ))}
        <ListRow
          label={gt`Reset destinations to all`}
          detail={allowed === undefined ? unset : `${allowed.length}`}
          disabled={disabled || allowed === undefined}
          onPress={() => save({ allowedDestinations: null })}
        />
        <ListRow
          label={gt`Undo window`}
          detail={undoMsDetail(mc.undoMs, unset, gt`0s (no timer)`)}
          disabled={disabled}
          onPress={() => setUndoMsOpen(true)}
        />
        <ListRow
          label={gt`Undo action`}
          detail={
            mc.undoAction === undefined
              ? unset
              : mc.undoAction === "keepDraft"
                ? gt`Keep draft`
                : gt`Send here`
          }
          disabled={disabled}
          onPress={() => setUndoActionOpen(true)}
        />
        <ListRow
          label={gt`Memory`}
          detail={triStateDetail(mc.useMemory, { unset, on: onLabel, off: offLabel })}
          disabled={disabled}
          onPress={() => setMemoryOpen(true)}
        />
        <ListRow
          label={gt`Task recording`}
          detail={triStateDetail(mc.recordTasks, { unset, on: onLabel, off: offLabel })}
          disabled={disabled}
          onPress={() => setRecordTasksOpen(true)}
        />
        <ListRow
          label={gt`Open destination`}
          detail={triStateDetail(mc.openDestination, { unset, on: onLabel, off: offLabel })}
          disabled={disabled}
          onPress={() => setOpenDestinationOpen(true)}
        />
        <ListRow
          label={gt`On no decision`}
          detail={
            mc.onNoDecision === undefined
              ? unset
              : mc.onNoDecision === "hold"
                ? gt`Hold`
                : gt`Continue here`
          }
          disabled={disabled}
          onPress={() => setNoDecisionOpen(true)}
        />
        <ListRow
          label={gt`On dependent tasks`}
          detail={
            mc.onDependency === undefined
              ? unset
              : mc.onDependency === "hold"
                ? gt`Hold`
                : mc.onDependency === "together"
                  ? gt`Keep together`
                  : gt`Review`
          }
          disabled={disabled}
          onPress={() => setDependencyOpen(true)}
        />
      </SettingsSection>

      <SettingsSection
        title={gt`System projects`}
        footer={gt`Besides the project you are working in, Magic Composer can hand work to these projects, such as a T3 Code bug noticed while working elsewhere.`}
      >
        {projects.map((project) => (
          <SettingsSwitchRow
            key={project.id}
            label={project.title}
            value={mc.systemProjectIds.includes(project.id)}
            disabled={disabled}
            onValueChange={(checked) =>
              save({
                systemProjectIds: checked
                  ? [...mc.systemProjectIds, project.id as ProjectId].slice(
                      0,
                      MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
                    )
                  : mc.systemProjectIds.filter((id) => id !== project.id),
              })
            }
          />
        ))}
      </SettingsSection>

      <SettingsSection
        title={gt`Models & effort`}
        footer={gt`Models Magic Composer may pick for new threads. The note tells it when to use each one.`}
      >
        {mc.modelRotation.map((entry, index) => (
          <View key={rotationKey(entry)} className="gap-1.5 px-4 py-2.5">
            <View className="flex-row items-center justify-between gap-2">
              <Text numberOfLines={1} className="flex-1 text-sm text-foreground">
                {modelLabel(providers, entry)}
                {entry.effort ? ` · ${entry.effort}` : ""}
              </Text>
              <Button
                size="compact"
                tone="text"
                label={gt`Remove`}
                disabled={disabled}
                onPress={() =>
                  save({ modelRotation: mc.modelRotation.filter((_, i) => i !== index) })
                }
              />
            </View>
            <RotationNote
              value={entry.note}
              disabled={disabled}
              onSave={(note) => replaceEntry(index, { ...entry, note })}
            />
          </View>
        ))}
        {addable.length > 0 && mc.modelRotation.length < MAGIC_COMPOSER_MAX_ROTATION_ENTRIES ? (
          <ListRow label={gt`Add model`} disabled={disabled} onPress={() => setAddOpen(true)} />
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={gt`Allowed effort levels`}
        footer={gt`Ultra and ultracode cost far more, so they start off.`}
      >
        {MAGIC_COMPOSER_EFFORT_LEVELS.map((level) => (
          <SettingsSwitchRow
            key={level}
            label={level}
            value={mc.allowedEfforts.includes(level)}
            disabled={disabled}
            onValueChange={(checked) =>
              save({
                allowedEfforts: checked
                  ? MAGIC_COMPOSER_EFFORT_LEVELS.filter(
                      (candidate) => candidate === level || mc.allowedEfforts.includes(candidate),
                    )
                  : mc.allowedEfforts.filter((candidate) => candidate !== level),
              })
            }
          />
        ))}
      </SettingsSection>

      {addOpen ? (
        <Sheet title={gt`Add model`} onClose={() => setAddOpen(false)}>
          {addable.map((candidate) => (
            <ListChoiceRow
              key={rotationKey(candidate)}
              label={modelLabel(providers, candidate)}
              selected={false}
              onPress={() => {
                save({
                  modelRotation: [
                    ...mc.modelRotation,
                    {
                      instanceId: candidate.instanceId,
                      model: candidate.model,
                      note: "",
                      effort: null,
                    },
                  ],
                });
                setAddOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {detailLevelOpen ? (
        <Sheet title={gt`Detail level`} onClose={() => setDetailLevelOpen(false)}>
          <ListChoiceRow
            label={gt`Compact`}
            selected={mc.detailLevel === "compact"}
            onPress={() => {
              save({ detailLevel: "compact" });
              setDetailLevelOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Expanded`}
            selected={mc.detailLevel === "expanded"}
            onPress={() => {
              save({ detailLevel: "expanded" });
              setDetailLevelOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {agentModelOpen ? (
        <Sheet title={gt`Fast agent model`} onClose={() => setAgentModelOpen(false)}>
          <ListChoiceRow
            label={gt`Unset / none`}
            selected={agentSelection == null}
            onPress={() => {
              save({ agentModelSelection: null });
              setAgentModelOpen(false);
            }}
          />
          {agentModels.map((candidate) => (
            <ListChoiceRow
              key={rotationKey(candidate)}
              label={modelLabel(providers, candidate)}
              selected={
                agentSelection != null &&
                agentSelection.instanceId === candidate.instanceId &&
                agentSelection.model === candidate.model
              }
              onPress={() => {
                const next: ModelSelection = {
                  instanceId: candidate.instanceId,
                  model: candidate.model,
                };
                save({ agentModelSelection: next });
                setAgentModelOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {confirmationOpen ? (
        <Sheet title={gt`Require confirmation`} onClose={() => setConfirmationOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.requireConfirmation === undefined}
            onPress={() => {
              save({ requireConfirmation: null });
              setConfirmationOpen(false);
            }}
          />
          <ListChoiceRow
            label={offLabel}
            selected={mc.requireConfirmation === false}
            onPress={() => {
              save({ requireConfirmation: false });
              setConfirmationOpen(false);
            }}
          />
          <ListChoiceRow
            label={onLabel}
            selected={mc.requireConfirmation === true}
            onPress={() => {
              save({ requireConfirmation: true });
              setConfirmationOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {undoMsOpen ? (
        <Sheet title={gt`Undo window`} onClose={() => setUndoMsOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.undoMs === undefined}
            onPress={() => {
              save({ undoMs: null });
              setUndoMsOpen(false);
            }}
          />
          {UNDO_MS_OPTIONS.map((undoMs) => (
            <ListChoiceRow
              key={undoMs}
              label={undoMs === 0 ? gt`0s (no timer)` : `${undoMs / 1000}s`}
              selected={mc.undoMs === undoMs}
              onPress={() => {
                save({ undoMs });
                setUndoMsOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {undoActionOpen ? (
        <Sheet title={gt`Undo action`} onClose={() => setUndoActionOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.undoAction === undefined}
            onPress={() => {
              save({ undoAction: null });
              setUndoActionOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Send here`}
            selected={mc.undoAction === "sendHere"}
            onPress={() => {
              save({ undoAction: "sendHere" });
              setUndoActionOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Keep draft`}
            selected={mc.undoAction === "keepDraft"}
            onPress={() => {
              save({ undoAction: "keepDraft" });
              setUndoActionOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {memoryOpen ? (
        <Sheet title={gt`Memory`} onClose={() => setMemoryOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.useMemory === undefined}
            onPress={() => {
              save({ useMemory: null });
              setMemoryOpen(false);
            }}
          />
          <ListChoiceRow
            label={offLabel}
            selected={mc.useMemory === false}
            onPress={() => {
              save({ useMemory: false });
              setMemoryOpen(false);
            }}
          />
          <ListChoiceRow
            label={onLabel}
            selected={mc.useMemory === true}
            onPress={() => {
              save({ useMemory: true });
              setMemoryOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {recordTasksOpen ? (
        <Sheet title={gt`Task recording`} onClose={() => setRecordTasksOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.recordTasks === undefined}
            onPress={() => {
              save({ recordTasks: null });
              setRecordTasksOpen(false);
            }}
          />
          <ListChoiceRow
            label={offLabel}
            selected={mc.recordTasks === false}
            onPress={() => {
              save({ recordTasks: false });
              setRecordTasksOpen(false);
            }}
          />
          <ListChoiceRow
            label={onLabel}
            selected={mc.recordTasks === true}
            onPress={() => {
              save({ recordTasks: true });
              setRecordTasksOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {openDestinationOpen ? (
        <Sheet title={gt`Open destination`} onClose={() => setOpenDestinationOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.openDestination === undefined}
            onPress={() => {
              save({ openDestination: null });
              setOpenDestinationOpen(false);
            }}
          />
          <ListChoiceRow
            label={offLabel}
            selected={mc.openDestination === false}
            onPress={() => {
              save({ openDestination: false });
              setOpenDestinationOpen(false);
            }}
          />
          <ListChoiceRow
            label={onLabel}
            selected={mc.openDestination === true}
            onPress={() => {
              save({ openDestination: true });
              setOpenDestinationOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {noDecisionOpen ? (
        <Sheet title={gt`On no decision`} onClose={() => setNoDecisionOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.onNoDecision === undefined}
            onPress={() => {
              save({ onNoDecision: null });
              setNoDecisionOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Hold`}
            selected={mc.onNoDecision === "hold"}
            onPress={() => {
              save({ onNoDecision: "hold" });
              setNoDecisionOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Continue here`}
            selected={mc.onNoDecision === "continue"}
            onPress={() => {
              save({ onNoDecision: "continue" });
              setNoDecisionOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {dependencyOpen ? (
        <Sheet title={gt`On dependent tasks`} onClose={() => setDependencyOpen(false)}>
          <ListChoiceRow
            label={unset}
            selected={mc.onDependency === undefined}
            onPress={() => {
              save({ onDependency: null });
              setDependencyOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Hold`}
            selected={mc.onDependency === "hold"}
            onPress={() => {
              save({ onDependency: "hold" });
              setDependencyOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Keep together`}
            selected={mc.onDependency === "together"}
            onPress={() => {
              save({ onDependency: "together" });
              setDependencyOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Review`}
            selected={mc.onDependency === "review"}
            onPress={() => {
              save({ onDependency: "review" });
              setDependencyOpen(false);
            }}
          />
        </Sheet>
      ) : null}
    </>
  );
}
