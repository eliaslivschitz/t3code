import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerAssessResult,
  type MagicComposerBacktestResult,
  type MagicComposerDecisionTrace,
  type MagicComposerDestination,
  type MagicComposerHistoryEntry,
  type MagicComposerHistoryResult,
  type MagicComposerRotationEntry,
  type MagicComposerSettingsPatch,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { environmentProjects } from "../../state/threads.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SettingsPage, ToggleRow } from "./controls.tsx";
import { magicComposerEnvironment } from "../../state/magicComposer.ts";
import { Pressable } from "../../ui/Pressable.tsx";

const AUTO_CONFIDENCE_OPTIONS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1] as const;
const DESTINATION_KINDS = ["here", "thread", "sideChat", "fork", "new"] as const;
const UNDO_MS_OPTIONS = [null, 0, 3000, 6000, 10000, 15000, 30000] as const;
const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function useConnectedEnvironments() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  return [...presentations]
    .filter(([, item]) => item.connection.phase === "connected" && item.serverConfig !== null)
    .map(([environmentId, item]) => ({
      environmentId,
      label: item.entry.target.label,
      config: item.serverConfig!,
    }));
}

function updateMagicComposer(environmentId: EnvironmentId, patch: MagicComposerSettingsPatch) {
  const settings: ServerSettingsPatch = { magicComposer: patch };
  return runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
    environmentId,
    input: { patch: settings },
  });
}

function shortRevision(revision: string | undefined): string {
  if (revision === undefined || revision.length === 0) return "";
  return revision.length <= 8 ? revision : revision.slice(0, 8);
}

type ProjectName = (projectId: ProjectId) => string;

function destinationLabel(
  destination: MagicComposerDestination,
  m: ReturnType<typeof useMessages>,
  projectName: ProjectName,
): string {
  switch (destination._tag) {
    case "here":
      return m(msg("This thread"));
    case "thread":
      return m(msg`Existing thread: ${{ title: destination.title }}`);
    case "sideChat":
      return m(msg`Side chat in ${{ project: projectName(destination.projectId) }}`);
    case "fork":
      return m(msg`Fork in ${{ project: projectName(destination.projectId) }}`);
    case "new":
      return m(msg`New thread in ${{ project: projectName(destination.projectId) }}`);
  }
}

function useDestinationLabel(environmentId: EnvironmentId) {
  const m = useMessages();
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const projectName: ProjectName = (projectId) =>
    projects.find(
      (project) => project.environmentId === environmentId && project.id === projectId,
    )?.title ?? projectId;
  return (destination: MagicComposerDestination) => destinationLabel(destination, m, projectName);
}

function modelSelectionLabel(selection: ModelSelection | undefined): string {
  if (selection === undefined) return "";
  return `${selection.instanceId}/${selection.model}`;
}

function rotationKey(entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">): string {
  return `${entry.instanceId}:${entry.model}`;
}

function providerModelLabel(
  providers: ReadonlyArray<ServerProvider>,
  entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === entry.model);
  return `${provider?.displayName ?? entry.instanceId} · ${model?.name ?? entry.model}`;
}

function enabledProviderModels(providers: ReadonlyArray<ServerProvider>) {
  return providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        instanceId: provider.instanceId,
        model: model.slug,
        label: `${provider.displayName ?? provider.instanceId} · ${model.name}`,
      })),
    );
}

function cycleValue<T>(options: ReadonlyArray<T>, current: T, equal: (left: T, right: T) => boolean) {
  const index = options.findIndex((option) => equal(option, current));
  return options[(index + 1) % options.length] ?? current;
}

function InstructionsField(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly canWrite: boolean;
  readonly onSave: (next: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [draft, setDraft] = useState(props.value);
  const [saved, setSaved] = useState(props.value);
  if (saved !== props.value) {
    setSaved(props.value);
    setDraft(props.value);
  }
  const dirty = draft !== props.value;
  return (
    <View layout={{ gap: 8, padding: 16 }}>
      <Text color={theme.secondary}>{props.label}</Text>
      <TextInput
        key={props.value}
        defaultValue={draft}
        onTextChanged={(change) =>
          setDraft(change.text.slice(0, MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS))
        }
        multiline
        placeholder={props.placeholder}
        layout={{ minHeight: 88, padding: 10 }}
      />
      <Text color={theme.secondary}>
        {`${draft.length} / ${MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}`}
      </Text>
      <View layout={{ flexDirection: "row", gap: 16 }}>
        <Pressable
          isUserInteractionEnabled={props.canWrite && dirty}
          onPress={() => props.onSave(draft)}
          layout={{ minHeight: 36, justifyContent: "center" }}
        >
          <Text>{m(msg("Save instructions"))}</Text>
        </Pressable>
        {dirty ? (
          <Pressable
            onPress={() => setDraft(props.value)}
            layout={{ minHeight: 36, justifyContent: "center" }}
          >
            <Text color={theme.secondary}>{m(msg("Revert"))}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function DecisionTraceLines(props: {
  readonly decisions: ReadonlyArray<MagicComposerDecisionTrace> | undefined;
}) {
  const theme = useTheme();
  if (props.decisions === undefined || props.decisions.length === 0) return null;
  return (
    <View layout={{ gap: 4 }}>
      {props.decisions.map((decision, index) => (
        <View key={`${decision.stage}:${index}`} layout={{ gap: 2 }}>
          <Text color={theme.secondary}>
            {`${decision.stage} · ${decision.participant ?? "engine"} · ${decision.model ?? decision.engine ?? "engine"} · ${Math.round(decision.latencyMs)} ms · ${decision.questionCount} questions · ${decision.optionCount} options`}
          </Text>
          {decision.choices?.map((choice, choiceIndex) => (
            <Text key={`${choice.question}:${choiceIndex}`} color={theme.secondary}>
              {`${choice.question}: ${choice.selected} (${choice.options.join(", ")})`}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

export function MagicComposerScreen() {
  const m = useMessages();
  const environments = useConnectedEnvironments();
  return (
    <SettingsPage>
      {environments.length === 0 ? (
        <GroupedSection title={m(msg("Magic Composer"))}>
          <View layout={{ padding: 16 }}>
            <Text>
              {m(
                msg("No connected environments. Connect to a server to configure Magic Composer."),
              )}
            </Text>
          </View>
        </GroupedSection>
      ) : null}
      {environments.map((environment) => (
        <View key={String(environment.environmentId)} layout={{ gap: 10 }}>
          <MagicComposerEnvironmentSettings environment={environment} />
          <MagicComposerTryIt
            environmentId={environment.environmentId}
            environmentLabel={environment.label}
            systemProjectIds={
              (environment.config.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer)
                .systemProjectIds
            }
          />
          <MagicComposerHistory
            environmentId={environment.environmentId}
            environmentLabel={environment.label}
          />
        </View>
      ))}
    </SettingsPage>
  );
}

function MagicComposerEnvironmentSettings(props: {
  readonly environment: ReturnType<typeof useConnectedEnvironments>[number];
}) {
  const m = useMessages();
  const environment = props.environment;
  const settings =
    environment.config.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer;
  const canWrite = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (candidate) => candidate.environmentId === environment.environmentId,
  );
  const providers =
    useAtomValue(environmentPresentations.providersByEnvironmentAtom).get(
      environment.environmentId,
    ) ?? NO_PROVIDERS;
  const enabledModels = enabledProviderModels(providers);
  // The next higher step, so a value between steps never jumps back to the start.
  const nextConfidence =
    AUTO_CONFIDENCE_OPTIONS.find((option) => option > settings.autoConfidence + 0.001) ??
    AUTO_CONFIDENCE_OPTIONS[0];
  const pipeline = settings.pipeline;
  const allowedDestinations = settings.allowedDestinations ?? DESTINATION_KINDS;
  const inRotation = new Set(settings.modelRotation.map(rotationKey));
  const addable = enabledModels.filter(
    (candidate) => !inRotation.has(`${candidate.instanceId}:${candidate.model}`),
  );
  const save = (patch: MagicComposerSettingsPatch) =>
    void updateMagicComposer(environment.environmentId, patch);
  const replaceRotation = (index: number, next: MagicComposerRotationEntry) =>
    save({
      modelRotation: settings.modelRotation.map((entry, i) => (i === index ? next : entry)),
    });
  const triLabel = (value: boolean | undefined) =>
    value === undefined ? m(msg("Unset")) : value ? m(msg("On")) : m(msg("Off"));
  const nextTri = (value: boolean | undefined): boolean | null =>
    value === undefined ? false : value === false ? true : null;
  const undoMsLabel =
    settings.undoMs === undefined ? m(msg("Unset")) : `${Math.round(settings.undoMs / 1000)}s`;
  const nextUndoMs = cycleValue(
    UNDO_MS_OPTIONS,
    UNDO_MS_OPTIONS.find((option) => option === (settings.undoMs ?? null)) ?? null,
    (left, right) => left === right,
  );
  const undoActionLabel =
    settings.undoAction === undefined ? m(msg("Unset")) : settings.undoAction;
  const nextUndoAction =
    settings.undoAction === undefined
      ? "sendHere"
      : settings.undoAction === "sendHere"
        ? "keepDraft"
        : null;
  const agentLabel =
    settings.agentModelSelection === undefined || settings.agentModelSelection === null
      ? m(msg("Unset / none"))
      : providerModelLabel(providers, {
          instanceId: settings.agentModelSelection.instanceId,
          model: settings.agentModelSelection.model,
        });
  const agentChoices: Array<ModelSelection | null> = [
    null,
    ...enabledModels.map((candidate) => ({
      instanceId: candidate.instanceId,
      model: candidate.model,
    })),
  ];
  const currentAgent =
    settings.agentModelSelection === undefined ? null : settings.agentModelSelection;
  const nextAgent = cycleValue(agentChoices, currentAgent, (left, right) => {
    if (left === null || right === null) return left === right;
    return left.instanceId === right.instanceId && left.model === right.model;
  });
  const onNoDecisionLabel =
    settings.onNoDecision === undefined ? m(msg("Unset")) : settings.onNoDecision;
  const nextOnNoDecision =
    settings.onNoDecision === undefined
      ? "hold"
      : settings.onNoDecision === "hold"
        ? "continue"
        : null;
  const onDependencyLabel =
    settings.onDependency === undefined ? m(msg("Unset")) : settings.onDependency;
  const nextOnDependency =
    settings.onDependency === undefined
      ? "hold"
      : settings.onDependency === "hold"
        ? "together"
        : settings.onDependency === "together"
          ? "review"
          : null;

  return (
    <>
      <GroupedSection title={environment.label}>
        <ToggleRow
          title={m(msg("Existing threads"))}
          description={m(msg("Enable the wand for messages in existing threads."))}
          value={settings.enabled}
          disabled={!canWrite}
          onChange={(enabled) => save({ enabled })}
        />
        <ToggleRow
          title={m(msg("New threads"))}
          description={m(msg("Enable the wand for new thread prompts."))}
          value={settings.newThreadEnabled}
          disabled={!canWrite}
          onChange={(newThreadEnabled) => save({ newThreadEnabled })}
        />
        <GroupedRow
          title={m(msg("Run on its own above"))}
          detail={`${Math.round(settings.autoConfidence * 100)}%`}
          disabled={!canWrite}
          onPress={() => save({ autoConfidence: nextConfidence })}
        />
        <InstructionsField
          label={m(msg("Routing instructions"))}
          placeholder={m(msg("Optional guidance for routing decisions"))}
          value={settings.instructions}
          canWrite={canWrite}
          onSave={(instructions) => save({ instructions })}
        />
        <InstructionsField
          label={m(msg("Project instructions"))}
          placeholder={m(msg("Which project owns which kind of work"))}
          value={settings.projectInstructions}
          canWrite={canWrite}
          onSave={(projectInstructions) => save({ projectInstructions })}
        />
        <InstructionsField
          label={m(msg("Model instructions"))}
          placeholder={m(msg("How to pick a model and effort for a new thread"))}
          value={settings.modelInstructions}
          canWrite={canWrite}
          onSave={(modelInstructions) => save({ modelInstructions })}
        />
        <GroupedRow
          title={m(msg("Status details"))}
          detail={settings.detailLevel === "compact" ? m(msg("Compact")) : m(msg("Expanded"))}
          disabled={!canWrite}
          onPress={() =>
            save({
              detailLevel: settings.detailLevel === "compact" ? "expanded" : "compact",
            })
          }
        />
      </GroupedSection>

      <GroupedSection title={m(msg("System projects"))}>
        {projects.length === 0 ? (
          <View layout={{ padding: 16 }}>
            <Text>{m(msg("No projects are available on this environment."))}</Text>
          </View>
        ) : (
          projects.map((project) => {
            const selected = settings.systemProjectIds.includes(project.id);
            const atCap =
              !selected && settings.systemProjectIds.length >= MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS;
            return (
              <ToggleRow
                key={project.id}
                title={project.title}
                value={selected}
                disabled={!canWrite || atCap}
                onChange={(checked) => {
                  const next = checked
                    ? [...settings.systemProjectIds, project.id].slice(
                        0,
                        MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
                      )
                    : settings.systemProjectIds.filter((id) => id !== project.id);
                  save({ systemProjectIds: next });
                }}
              />
            );
          })
        )}
      </GroupedSection>

      <GroupedSection title={m(msg("Model rotation"))}>
        {settings.modelRotation.length === 0 ? (
          <View layout={{ padding: 16 }}>
            <Text>{m(msg("No models are in the rotation yet."))}</Text>
          </View>
        ) : (
          settings.modelRotation.map((entry, index) => (
            <RotationEntryEditor
              key={rotationKey(entry)}
              entry={entry}
              label={providerModelLabel(providers, entry)}
              canWrite={canWrite}
              onChange={(next) => replaceRotation(index, next)}
              onRemove={() =>
                save({
                  modelRotation: settings.modelRotation.filter((_, i) => i !== index),
                })
              }
            />
          ))
        )}
        {canWrite &&
        settings.modelRotation.length < MAGIC_COMPOSER_MAX_ROTATION_ENTRIES &&
        addable.length > 0
          ? addable.map((candidate) => (
              <GroupedRow
                key={`${candidate.instanceId}:${candidate.model}`}
                title={m(msg("Add model"))}
                detail={candidate.label}
                onPress={() =>
                  save({
                    modelRotation: [
                      ...settings.modelRotation,
                      {
                        instanceId: candidate.instanceId,
                        model: candidate.model,
                        note: "",
                        effort: null,
                      },
                    ],
                  })
                }
              />
            ))
          : null}
      </GroupedSection>

      <GroupedSection title={m(msg("Allowed efforts"))}>
        {MAGIC_COMPOSER_EFFORT_LEVELS.map((level) => (
          <ToggleRow
            key={level}
            title={level}
            value={settings.allowedEfforts.includes(level)}
            disabled={!canWrite}
            onChange={(checked) =>
              save({
                allowedEfforts: checked
                  ? MAGIC_COMPOSER_EFFORT_LEVELS.filter(
                      (candidate) =>
                        candidate === level || settings.allowedEfforts.includes(candidate),
                    )
                  : settings.allowedEfforts.filter((candidate) => candidate !== level),
              })
            }
          />
        ))}
      </GroupedSection>

      <GroupedSection title={m(msg("Flexible rules"))}>
        <GroupedRow
          title={m(msg("Pipeline"))}
          detail={
            pipeline === undefined
              ? m(msg("Default (Decision Engine)"))
              : pipeline.join(" → ")
          }
        />
        {pipeline?.map((stage, index) => (
          <View key={`${stage}:${index}`} layout={{ gap: 4, padding: 16 }}>
            <Text>{`${index + 1}. ${stage}`}</Text>
            <View layout={{ flexDirection: "row", gap: 16 }}>
              <Pressable
                isUserInteractionEnabled={canWrite && index > 0}
                onPress={() => {
                  if (pipeline === undefined || index === 0) return;
                  const next = [...pipeline];
                  const previous = next[index - 1];
                  const current = next[index];
                  if (previous === undefined || current === undefined) return;
                  next[index - 1] = current;
                  next[index] = previous;
                  save({ pipeline: next });
                }}
                layout={{ minHeight: 32, justifyContent: "center" }}
              >
                <Text>{m(msg("Move up"))}</Text>
              </Pressable>
              <Pressable
                isUserInteractionEnabled={canWrite && index < pipeline.length - 1}
                onPress={() => {
                  if (pipeline === undefined || index >= pipeline.length - 1) return;
                  const next = [...pipeline];
                  const current = next[index];
                  const following = next[index + 1];
                  if (current === undefined || following === undefined) return;
                  next[index] = following;
                  next[index + 1] = current;
                  save({ pipeline: next });
                }}
                layout={{ minHeight: 32, justifyContent: "center" }}
              >
                <Text>{m(msg("Move down"))}</Text>
              </Pressable>
              <Pressable
                isUserInteractionEnabled={canWrite}
                onPress={() => {
                  if (pipeline === undefined) return;
                  const next = pipeline.filter((_, i) => i !== index);
                  save({ pipeline: next.length === 0 ? null : next });
                }}
                layout={{ minHeight: 32, justifyContent: "center" }}
              >
                <Text>{m(msg("Remove"))}</Text>
              </Pressable>
            </View>
          </View>
        ))}
        <GroupedRow
          title={m(msg("Preset: Basic (Engine)"))}
          disabled={!canWrite}
          onPress={() => save({ pipeline: ["engine"] })}
        />
        <GroupedRow
          title={m(msg("Preset: Engine → Agent"))}
          disabled={!canWrite}
          onPress={() => save({ pipeline: ["engine", "agent"] })}
        />
        <GroupedRow
          title={m(msg("Preset: Agent → Engine"))}
          disabled={!canWrite}
          onPress={() => save({ pipeline: ["agent", "engine"] })}
        />
        <GroupedRow
          title={m(msg("Preset: Verify loop"))}
          disabled={!canWrite}
          onPress={() => save({ pipeline: ["engine", "agent", "engine"] })}
        />
        <GroupedRow
          title={m(msg("Add engine stage"))}
          disabled={!canWrite}
          onPress={() => save({ pipeline: [...(pipeline ?? ["engine"]), "engine"] })}
        />
        <GroupedRow
          title={m(msg("Add agent stage"))}
          disabled={!canWrite}
          onPress={() => save({ pipeline: [...(pipeline ?? ["engine"]), "agent"] })}
        />
        <GroupedRow
          title={m(msg("Reset pipeline"))}
          disabled={!canWrite || pipeline === undefined}
          onPress={() => save({ pipeline: null })}
        />
        <GroupedRow
          title={m(msg("Fast agent model"))}
          detail={agentLabel}
          disabled={!canWrite}
          onPress={() => save({ agentModelSelection: nextAgent })}
        />
        <GroupedRow
          title={m(msg("Require confirmation"))}
          detail={triLabel(settings.requireConfirmation)}
          disabled={!canWrite}
          onPress={() => save({ requireConfirmation: nextTri(settings.requireConfirmation) })}
        />
        {DESTINATION_KINDS.map((kind) => (
          <ToggleRow
            key={kind}
            title={kind}
            value={allowedDestinations.includes(kind)}
            disabled={!canWrite}
            onChange={(checked) => {
              const next = checked
                ? DESTINATION_KINDS.filter(
                    (candidate) =>
                      candidate === kind || allowedDestinations.includes(candidate),
                  )
                : allowedDestinations.filter((candidate) => candidate !== kind);
              save({ allowedDestinations: next });
            }}
          />
        ))}
        <GroupedRow
          title={m(msg("Reset destinations"))}
          detail={m(msg("Allow all"))}
          disabled={!canWrite || settings.allowedDestinations === undefined}
          onPress={() => save({ allowedDestinations: null })}
        />
        <GroupedRow
          title={m(msg("Undo window"))}
          detail={undoMsLabel}
          disabled={!canWrite}
          onPress={() => save({ undoMs: nextUndoMs })}
        />
        <GroupedRow
          title={m(msg("Undo action"))}
          detail={undoActionLabel}
          disabled={!canWrite}
          onPress={() => save({ undoAction: nextUndoAction })}
        />
        <GroupedRow
          title={m(msg("Memory"))}
          detail={triLabel(settings.useMemory)}
          disabled={!canWrite}
          onPress={() => save({ useMemory: nextTri(settings.useMemory) })}
        />
        <GroupedRow
          title={m(msg("Task recording"))}
          detail={triLabel(settings.recordTasks)}
          disabled={!canWrite}
          onPress={() => save({ recordTasks: nextTri(settings.recordTasks) })}
        />
        <GroupedRow
          title={m(msg("Open destination"))}
          detail={triLabel(settings.openDestination)}
          disabled={!canWrite}
          onPress={() => save({ openDestination: nextTri(settings.openDestination) })}
        />
        <GroupedRow
          title={m(msg("On no decision"))}
          detail={onNoDecisionLabel}
          disabled={!canWrite}
          onPress={() => save({ onNoDecision: nextOnNoDecision })}
        />
        <GroupedRow
          title={m(msg("On dependent tasks"))}
          detail={onDependencyLabel}
          disabled={!canWrite}
          onPress={() => save({ onDependency: nextOnDependency })}
        />
      </GroupedSection>
    </>
  );
}

function RotationEntryEditor(props: {
  readonly entry: MagicComposerRotationEntry;
  readonly label: string;
  readonly canWrite: boolean;
  readonly onChange: (next: MagicComposerRotationEntry) => void;
  readonly onRemove: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [noteDraft, setNoteDraft] = useState(props.entry.note);
  const [savedNote, setSavedNote] = useState(props.entry.note);
  if (savedNote !== props.entry.note) {
    setSavedNote(props.entry.note);
    setNoteDraft(props.entry.note);
  }
  return (
    <View layout={{ gap: 8, padding: 16 }}>
      <Text>{props.label}</Text>
      <TextInput
        key={props.entry.note}
        defaultValue={noteDraft}
        onTextChanged={(change) =>
          setNoteDraft(change.text.slice(0, MAGIC_COMPOSER_NOTE_MAX_CHARS))
        }
        multiline
        placeholder={m(msg("When to use this model"))}
        layout={{ minHeight: 64, padding: 10 }}
      />
      <Text color={theme.secondary}>
        {`${noteDraft.length} / ${MAGIC_COMPOSER_NOTE_MAX_CHARS}`}
      </Text>
      <Pressable
        isUserInteractionEnabled={props.canWrite && noteDraft !== props.entry.note}
        onPress={() => props.onChange({ ...props.entry, note: noteDraft })}
        layout={{ minHeight: 32, justifyContent: "center" }}
      >
        <Text>{m(msg("Save note"))}</Text>
      </Pressable>
      <Pressable
        isUserInteractionEnabled={props.canWrite}
        onPress={props.onRemove}
        layout={{ minHeight: 32, justifyContent: "center" }}
      >
        <Text>{m(msg("Remove"))}</Text>
      </Pressable>
    </View>
  );
}

function MagicComposerTryIt(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly systemProjectIds: ReadonlyArray<ProjectId>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<MagicComposerAssessResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [backtest, setBacktest] = useState<MagicComposerBacktestResult | null>(null);
  const [backtestProjectId, setBacktestProjectId] = useState<ProjectId | null>(null);
  const [backtestBusy, setBacktestBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const describeDestination = useDestinationLabel(props.environmentId);
  const previewRequestRef = useRef(0);
  const backtestRequestRef = useRef(0);
  const canAssess = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canBacktest = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (candidate) => candidate.environmentId === props.environmentId,
  );
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const defaultProject =
    projects.find((candidate) => !props.systemProjectIds.includes(candidate.id)) ?? projects[0];
  const project = projects.find((candidate) => candidate.id === projectId) ?? defaultProject;
  const permission = useAtomValue(
    magicComposerEnvironment.assess.permissionAtom(props.environmentId),
  );
  const backtestPermission = useAtomValue(
    magicComposerEnvironment.backtest.permissionAtom(props.environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationAtom(props.environmentId),
    (presentation) =>
      presentation?.connection.phase === "connected" && presentation.serverConfig !== null,
  );
  const stillConnected = () =>
    (() => {
      const presentation = appAtomRegistry.get(
        environmentPresentations.presentationAtom(props.environmentId),
      );
      return presentation?.connection.phase === "connected" && presentation.serverConfig !== null;
    })();
  useEffect(() => {
    if (connected) {
      setPreviewError(null);
      setBacktestError(null);
      return;
    }
    previewRequestRef.current += 1;
    backtestRequestRef.current += 1;
    setBusy(false);
    setBacktestBusy(false);
    setResult(null);
    setBacktest(null);
    setPreviewError(m(msg("Reconnect this environment to use the preview.")));
    setBacktestError(m(msg("Reconnect this environment to use the historical check.")));
  }, [connected, props.environmentId, m]);

  const changePrompt = (text: string) => {
    previewRequestRef.current += 1;
    setBusy(false);
    setResult(null);
    setPreviewError(null);
    setPrompt(text);
  };
  const chooseProject = () => {
    if (projects.length === 0) return;
    const currentIndex = projects.findIndex((candidate) => candidate.id === project?.id);
    const next = projects[(currentIndex + 1) % projects.length];
    backtestRequestRef.current += 1;
    previewRequestRef.current += 1;
    setBacktestBusy(false);
    setBusy(false);
    setBacktest(null);
    setResult(null);
    setBacktestError(null);
    setPreviewError(null);
    setProjectId(next?.id ?? null);
  };
  return (
    <GroupedSection
      title={m(msg`Try it · ${props.environmentLabel}`)}
      footer={m(msg("This preview never creates a thread or sends a message."))}
    >
      <View layout={{ gap: 10, padding: 16 }}>
        <TextInput
          defaultValue={prompt}
          onTextChanged={(change) => changePrompt(change.text)}
          multiline
          placeholder={m(msg("Preview a multi-topic prompt"))}
          layout={{ minHeight: 84, padding: 10 }}
        />
        <Pressable
          isUserInteractionEnabled={projects.length > 0}
          onPress={chooseProject}
          layout={{ minHeight: 36, justifyContent: "center" }}
        >
          <Text color={theme.primaryText}>
            {project
              ? `${m(msg("Project"))}: ${project.title}`
              : m(msg("Choose a project for the preview"))}
          </Text>
        </Pressable>
        <Pressable
          isUserInteractionEnabled={
            connected && permission && canAssess && !busy && prompt.trim().length > 0
          }
          onPress={() => {
            if (
              !connected ||
              !stillConnected() ||
              !permission ||
              !canAssess ||
              busy ||
              prompt.trim().length === 0
            )
              return;
            const requestId = ++previewRequestRef.current;
            const requestText = prompt;
            const requestProjectId = project?.id;
            setBusy(true);
            setPreviewError(null);
            setResult(null);
            void runAtomCommand(appAtomRegistry, magicComposerEnvironment.assess, {
              environmentId: props.environmentId,
              input: {
                text: requestText,
                target: {
                  kind: "new",
                  ...(requestProjectId !== undefined ? { projectId: requestProjectId } : {}),
                },
                dryRun: true,
              },
            })
              .then((response) => {
                if (requestId !== previewRequestRef.current || !stillConnected()) return;
                if (response._tag === "Success") setResult(response.value);
                else setPreviewError(m(msg("The preview could not be completed.")));
              })
              .catch(() => {
                if (requestId === previewRequestRef.current && stillConnected()) {
                  setPreviewError(m(msg("The preview could not be completed.")));
                }
              })
              .finally(() => {
                if (requestId === previewRequestRef.current) setBusy(false);
              });
          }}
          layout={{ minHeight: 42, justifyContent: "center", alignItems: "center" }}
        >
          <Text color={theme.primaryText}>{busy ? m(msg("Checking…")) : m(msg("Preview"))}</Text>
        </Pressable>
        {!connected ? (
          <Text color={theme.secondary}>
            {m(msg("Preview unavailable: reconnect this environment."))}
          </Text>
        ) : !permission || !canAssess ? (
          <Text color={theme.secondary}>{m(msg("Preview unavailable for this connection."))}</Text>
        ) : null}
        {previewError ? <Text color={theme.secondary}>{previewError}</Text> : null}
        {result ? (
          <View layout={{ gap: 6 }}>
            <Text color={theme.secondary}>
              {result.tasks?.length
                ? m(msg`Would route ${{ count: result.tasks.length }} tasks`)
                : m(msg("Would send as-is"))}
              {result.disposition === undefined ? "" : ` · ${result.disposition}`}
              {result.reason === undefined ? "" : ` · ${result.reason}`}
              {result.rulesRevision === undefined
                ? ""
                : ` · ${shortRevision(result.rulesRevision)}`}
              {result.confidence === undefined
                ? ""
                : ` · ${Math.round(result.confidence * 100)}%`}
              {` · ${Math.round(result.latencyMs)} ms`}
            </Text>
            <DecisionTraceLines decisions={result.decisions} />
            {result.tasks?.map((task) => (
              <Text key={task.id} color={theme.secondary}>
                {`${task.id} · ${describeDestination(task.destination)}${task.modelSelection ? ` · ${modelSelectionLabel(task.modelSelection)}` : ""}${task.dependsOn?.length ? ` · depends on ${task.dependsOn.join(", ")}` : ""}${task.workspaceStrategy ? ` · ${task.workspaceStrategy.type}` : ""}`}
              </Text>
            ))}
          </View>
        ) : null}
        <Text color={theme.secondary}>
          {m(msg("Historical check: up to 3 recent prompts, at most 2 checks each."))}
        </Text>
        <Pressable
          isUserInteractionEnabled={Boolean(
            project && backtestPermission && canBacktest && !backtestBusy,
          )}
          onPress={() => {
            if (
              !project ||
              !connected ||
              !stillConnected() ||
              !backtestPermission ||
              !canBacktest ||
              backtestBusy
            )
              return;
            const requestId = ++backtestRequestRef.current;
            const requestProjectId = project.id;
            setBacktestBusy(true);
            setBacktestError(null);
            setBacktest(null);
            void runAtomCommand(appAtomRegistry, magicComposerEnvironment.backtest, {
              environmentId: props.environmentId,
              input: { projectId: requestProjectId, limit: 3 },
            })
              .then((response) => {
                if (
                  requestId !== backtestRequestRef.current ||
                  !projects.some((candidate) => candidate.id === requestProjectId) ||
                  !stillConnected()
                )
                  return;
                if (response._tag === "Success") {
                  setBacktest(response.value);
                  setBacktestProjectId(requestProjectId);
                } else setBacktestError(m(msg("The historical check could not be completed.")));
              })
              .catch(() => {
                if (requestId === backtestRequestRef.current && stillConnected()) {
                  setBacktestError(m(msg("The historical check could not be completed.")));
                }
              })
              .finally(() => {
                if (requestId === backtestRequestRef.current) setBacktestBusy(false);
              });
          }}
          layout={{ minHeight: 42, justifyContent: "center", alignItems: "center" }}
        >
          <Text color={theme.primaryText}>
            {backtestBusy ? m(msg("Checking…")) : m(msg("Run historical check"))}
          </Text>
        </Pressable>
        {!connected ? (
          <Text color={theme.secondary}>
            {m(msg("Historical check unavailable: reconnect this environment."))}
          </Text>
        ) : !backtestPermission || !canBacktest ? (
          <Text color={theme.secondary}>
            {m(msg("Historical check unavailable for this connection."))}
          </Text>
        ) : projects.length === 0 ? (
          <Text color={theme.secondary}>
            {m(msg("No project is available for a historical check."))}
          </Text>
        ) : project === undefined ? (
          <Text color={theme.secondary}>
            {m(msg("Choose a project before running the historical check."))}
          </Text>
        ) : null}
        {backtestError ? <Text color={theme.secondary}>{backtestError}</Text> : null}
        {backtest && backtestProjectId === project?.id ? (
          <Text color={theme.secondary}>
            {m(
              msg`Matched ${{ count: backtest.matched }} of ${{ count: backtest.answered }} answered decisions`,
            )}
          </Text>
        ) : null}
      </View>
    </GroupedSection>
  );
}

function MagicComposerHistory(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [history, setHistory] = useState<MagicComposerHistoryResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const permission = useAtomValue(
    magicComposerEnvironment.history.permissionAtom(props.environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationAtom(props.environmentId),
    (presentation) =>
      presentation?.connection.phase === "connected" && presentation.serverConfig !== null,
  );
  const load = () => {
    if (!connected || !permission || busy) return;
    const requestId = ++requestRef.current;
    setBusy(true);
    setError(null);
    void runAtomCommand(appAtomRegistry, magicComposerEnvironment.history, {
      environmentId: props.environmentId,
      input: { limit: 20 },
    })
      .then((response) => {
        if (requestId !== requestRef.current) return;
        if (response._tag === "Success") setHistory(response.value);
        else setError(m(msg("Routing history could not be loaded.")));
      })
      .catch(() => {
        if (requestId === requestRef.current) {
          setError(m(msg("Routing history could not be loaded.")));
        }
      })
      .finally(() => {
        if (requestId === requestRef.current) setBusy(false);
      });
  };
  return (
    <GroupedSection title={m(msg`Routing history · ${props.environmentLabel}`)}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Pressable
          isUserInteractionEnabled={connected && permission && !busy}
          onPress={load}
          layout={{ minHeight: 42, justifyContent: "center", alignItems: "center" }}
        >
          <Text color={theme.primaryText}>
            {busy
              ? m(msg("Loading…"))
              : history === null
                ? m(msg("Load history"))
                : m(msg("Refresh"))}
          </Text>
        </Pressable>
        {!connected ? (
          <Text color={theme.secondary}>
            {m(msg("History unavailable: reconnect this environment."))}
          </Text>
        ) : !permission ? (
          <Text color={theme.secondary}>{m(msg("History unavailable for this connection."))}</Text>
        ) : null}
        {error ? <Text color={theme.secondary}>{error}</Text> : null}
        {history?.entries.length === 0 ? (
          <Text color={theme.secondary}>{m(msg("No routing history yet."))}</Text>
        ) : null}
        {history?.entries.map((entry) => (
          <HistoryEntryView
            key={entry.id}
            entry={entry}
            environmentId={props.environmentId}
          />
        ))}
      </View>
    </GroupedSection>
  );
}

function HistoryEntryView(props: {
  readonly entry: MagicComposerHistoryEntry;
  readonly environmentId: EnvironmentId;
}) {
  const theme = useTheme();
  const describeDestination = useDestinationLabel(props.environmentId);
  const entry = props.entry;
  return (
    <View layout={{ gap: 4 }}>
      <Text color={theme.secondary}>
        {`${entry.recordedAt} · ${entry.targetKind}${entry.source ? ` · ${entry.source}` : ""} · ${entry.disposition ?? entry.outcome}${entry.reason ? ` · ${entry.reason}` : ""} · ${Math.round(entry.latencyMs)} ms${entry.rulesRevision ? ` · ${shortRevision(entry.rulesRevision)}` : ""}`}
      </Text>
      <DecisionTraceLines decisions={entry.decisions} />
      {entry.tasks.map((task) => (
        <Text key={task.id} color={theme.secondary}>
          {`${task.id} · ${describeDestination(task.destination)}${task.modelSelection ? ` · ${modelSelectionLabel(task.modelSelection)}` : ""}${task.dependsOn?.length ? ` · depends on ${task.dependsOn.join(", ")}` : ""}${task.workspaceStrategy ? ` · ${task.workspaceStrategy.type}` : ""}`}
        </Text>
      ))}
    </View>
  );
}
