import { ProjectId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  LIFECYCLE_HOOK_MAX_GUIDANCE_LENGTH,
  LIFECYCLE_HOOK_MAX_PROMPT_LENGTH,
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS,
  type LifecycleHookRule,
  type LifecycleHookReviewer,
} from "@t3tools/contracts/lifecycleHooks";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useAtomValue } from "@effect/atom-react";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { Alert, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { NumberField } from "../../components/ui/NumberField";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { CommitTextField } from "../hooks/CommitTextField";
import {
  HOOK_DECISION_CONFIDENCE_PERCENT,
  HOOK_DECISION_DESCRIPTION,
  addHookReviewer,
  hookActionsFor,
  hookDecisionPercent,
  hookOutcomesFor,
  hookRuleProblem,
  removeHookReviewer,
  setHookReviewer,
  toggleHookOutcome,
  hookRuleProject,
  withHookAction,
  withHookDecisionGuidance,
  withHookDecisionPercent,
} from "@t3tools/client-runtime/lifecycle-hooks";
import { useHookLabels } from "../hooks/useHookLabels";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

type Choice = { readonly key: string; readonly label: string; readonly description?: string };

function ChoiceSheet(props: {
  readonly title: string;
  readonly choices: readonly Choice[];
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
  readonly onClose: () => void;
}) {
  return (
    <Sheet title={props.title} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3 pb-8"
      >
        <SettingsSection>
          {props.choices.map((choice, index) => (
            <ListChoiceRow
              key={choice.key}
              separated={index > 0}
              selected={choice.key === props.selectedKey}
              label={choice.label}
              {...(choice.description ? { description: choice.description } : {})}
              onPress={() => {
                props.onClose();
                props.onSelect(choice.key);
              }}
            />
          ))}
        </SettingsSection>
      </ScrollView>
    </Sheet>
  );
}

function ModelPickerSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly selected: ModelSelection | undefined;
  readonly onSelect: (selection: ModelSelection | undefined) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(props.environmentId);
  const options = useMemo(
    () => buildModelOptions(config, props.selected ?? null, undefined, props.projectId),
    [config, props.selected, props.projectId],
  );
  const groups = useMemo(() => groupByProvider(options), [options]);
  const choose = (selection: ModelSelection | undefined) => {
    props.onClose();
    props.onSelect(selection);
  };
  return (
    <Sheet title={gt`Reviewer model`} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3 pb-8"
      >
        <SettingsSection>
          <ListChoiceRow
            selected={props.selected === undefined}
            label={gt`Project default`}
            onPress={() => choose(undefined)}
          />
        </SettingsSection>
        {groups.map((group) => (
          <SettingsSection key={group.providerKey} title={group.providerLabel}>
            {group.models.map((option, index) => (
              <ListChoiceRow
                key={option.key}
                separated={index > 0}
                selected={
                  props.selected?.instanceId === option.selection.instanceId &&
                  props.selected.model === option.selection.model
                }
                label={option.label}
                {...(option.subtitle ? { description: option.subtitle } : {})}
                onPress={() => choose(option.selection)}
              />
            ))}
          </SettingsSection>
        ))}
      </ScrollView>
    </Sheet>
  );
}

function Field(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      {props.children}
    </View>
  );
}

export function HookRuleCard(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly expanded: boolean;
  readonly disabled: boolean;
  /** Writing a script block needs the operate scope on top of settings. */
  readonly actionsDisabled: boolean;
  readonly onToggleExpanded: () => void;
  /** The change is applied to the rule as it is when the write happens, not to this render's copy. */
  readonly onChange: (change: (rule: LifecycleHookRule) => LifecycleHookRule) => void;
  readonly onDelete: () => void;
}) {
  const { rule, disabled, actionsDisabled } = props;
  const gt = useGT();
  const messages = useMessages();
  const labels = useHookLabels();
  const environmentProjects = useProjects().filter(
    (project) => project.environmentId === props.environmentId,
  );
  const scopeProject = hookRuleProject(rule, environmentProjects);
  const scopeProjectId =
    scopeProject?.id ?? (rule.scope.type === "project" ? rule.scope.projectId : null);
  const projects = environmentProjects.filter(
    (project) => project.archivedAt == null || project === scopeProject,
  );
  const config = useEnvironmentServerConfig(props.environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const [scopeDraft, setScopeDraft] = useState<"thread" | null>(null);
  const [picker, setPicker] = useState<
    | { readonly kind: "project" }
    | { readonly kind: "runtime" }
    | { readonly kind: "model"; readonly index: number }
    | null
  >(null);

  const scopeLabel =
    rule.scope.type === "global"
      ? gt`All projects`
      : rule.scope.type === "project"
        ? (scopeProject?.title ?? rule.scope.projectId)
        : gt`Thread ${{ id: rule.scope.threadId }}`;
  const problem = hookRuleProblem(rule);
  const problemLabel =
    problem === null
      ? null
      : problem === "script"
        ? gt`Pick a script.`
        : problem === "agents"
          ? gt`Add a prompt.`
          : gt`Name a workflow.`;
  const summary = [labels.action(rule.action), scopeLabel, problemLabel]
    .filter((part): part is string => part !== null)
    .join(" · ");

  const update = props.onChange;
  const set = (patch: Partial<LifecycleHookRule>) =>
    update((current) => ({ ...current, ...patch }));
  const agents = rule.agents;
  const reviewers = agents?.reviewers ?? [{}];
  const editAgents = (
    change: (
      current: NonNullable<LifecycleHookRule["agents"]>,
    ) => NonNullable<LifecycleHookRule["agents"]>,
  ) =>
    update((current) =>
      current.agents === undefined ? current : { ...current, agents: change(current.agents) },
    );
  const editReviewers = (
    change: (current: ReadonlyArray<LifecycleHookReviewer>) => ReadonlyArray<LifecycleHookReviewer>,
  ) => editAgents((current) => ({ ...current, reviewers: change(current.reviewers) }));
  const confirmDelete = () =>
    Alert.alert(gt`Delete this hook?`, rule.name, [
      { text: gt`Cancel`, style: "cancel" },
      { text: gt`Delete`, style: "destructive", onPress: props.onDelete },
    ]);

  const modelOptions = buildModelOptions(config, null, undefined, scopeProjectId);
  const modelLabel = (reviewer: LifecycleHookReviewer): string => {
    const selection = reviewer.modelSelection;
    if (!selection) return gt`Project default`;
    const option = modelOptions.find(
      (entry) =>
        entry.selection.instanceId === selection.instanceId &&
        entry.selection.model === selection.model,
    );
    return option
      ? `${option.providerLabel} · ${option.label}`
      : `${selection.instanceId} · ${selection.model}`;
  };

  const scopeType = scopeDraft ?? rule.scope.type;
  const scriptChoices =
    settings === null || scopeProject === undefined
      ? []
      : resolveProjectScripts(settings, scopeProject);
  const interactionValue: "inherit" | ProviderInteractionMode =
    agents?.interactionMode ?? "inherit";
  const runtimeChoice = RUNTIME_MODE_CHOICES.find((choice) => choice.mode === agents?.runtimeMode);

  return (
    <View>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={rule.name}
        accessibilityHint={summary}
        accessibilityState={{ expanded: props.expanded }}
        onPress={props.onToggleExpanded}
        className="bg-grouped-card"
      >
        <ListRowLayout
          label={rule.name}
          description={summary}
          accessory={
            <ThemedSwitch
              accessibilityLabel={gt`Enable ${{ name: rule.name }}`}
              value={rule.enabled}
              disabled={disabled}
              onValueChange={(enabled) => set({ enabled })}
            />
          }
        />
      </RowPressable>

      {props.expanded ? (
        <>
          <Field label={gt`Name`}>
            <CommitTextField
              value={rule.name}
              editable={!disabled}
              maxLength={120}
              accessibilityLabel={gt`Name`}
              onCommit={(name) => {
                const trimmed = name.trim();
                if (trimmed.length === 0) return false;
                set({ name: trimmed });
                return true;
              }}
            />
          </Field>

          <Field label={gt`Runs for`}>
            <SegmentedControl
              variant="card"
              size="compact"
              selected={scopeType}
              options={[
                { value: "global", label: gt`All projects` },
                { value: "project", label: gt`Project` },
                { value: "thread", label: gt`Thread` },
              ]}
              onSelect={(next) => {
                if (disabled) return;
                if (next === "global") {
                  setScopeDraft(null);
                  set({ scope: { type: "global" } });
                } else if (next === "project") {
                  setScopeDraft(null);
                  const first = projects[0];
                  if (first && rule.scope.type !== "project") {
                    set({ scope: { type: "project", projectId: first.id } });
                  }
                } else if (rule.scope.type !== "thread") {
                  setScopeDraft("thread");
                }
              }}
            />
            {scopeType === "project" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Project`}
                disabled={disabled}
                onPress={() => setPicker({ kind: "project" })}
                className="min-h-10 justify-center rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
              >
                <Text className="text-sm text-foreground" numberOfLines={1}>
                  {scopeProject?.title ??
                    (projects.length === 0
                      ? gt`No projects on this environment`
                      : gt`Choose a project`)}
                </Text>
              </Pressable>
            ) : null}
            {scopeType === "thread" ? (
              <CommitTextField
                value={rule.scope.type === "thread" ? rule.scope.threadId : ""}
                editable={!disabled}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={gt`Thread id`}
                accessibilityLabel={gt`Thread id`}
                onCommit={(id) => {
                  const trimmed = id.trim();
                  if (trimmed.length === 0) return false;
                  setScopeDraft(null);
                  set({ scope: { type: "thread", threadId: ThreadId.make(trimmed) } });
                  return true;
                }}
              />
            ) : null}
          </Field>

          <Field label={gt`After a run that`}>
            <View className="flex-row flex-wrap gap-2">
              {hookOutcomesFor(rule.action).map((outcome) => (
                <Chip
                  key={outcome}
                  label={labels.outcome(outcome)}
                  selected={rule.outcomes.includes(outcome)}
                  disabled={disabled || rule.action === "decision"}
                  onPress={() =>
                    update((current) => ({
                      ...current,
                      outcomes: toggleHookOutcome(current.outcomes, outcome),
                    }))
                  }
                />
              ))}
            </View>
          </Field>

          <View className="border-t border-border-subtle">
            <SettingsSwitchRow
              label={gt`Also on subagent and workflow threads`}
              value={rule.includeChildThreads === true}
              disabled={disabled}
              onValueChange={(includeChildThreads) => set({ includeChildThreads })}
            />
          </View>

          <Field label={gt`Action`}>
            <View className="flex-row flex-wrap gap-2">
              {hookActionsFor(config?.environment).map((action) => (
                <Chip
                  key={action}
                  label={labels.action(action)}
                  selected={rule.action === action}
                  disabled={action === "decision" ? actionsDisabled : disabled}
                  onPress={() => update((current) => withHookAction(current, action))}
                />
              ))}
            </View>
            {rule.action === "decision" ? (
              <Text className="text-xs text-foreground-muted">
                {messages(HOOK_DECISION_DESCRIPTION)}
              </Text>
            ) : null}
          </Field>

          {rule.action === "decision" ? (
            <>
              <Field label={gt`What to weigh (optional)`}>
                <CommitTextField
                  multiline
                  value={rule.decision?.guidance ?? ""}
                  editable={!actionsDisabled}
                  maxLength={LIFECYCLE_HOOK_MAX_GUIDANCE_LENGTH}
                  placeholder={gt`For example, which work may be integrated`}
                  accessibilityLabel={gt`What the Decision Engine should weigh`}
                  onCommit={(text) => {
                    update((current) => withHookDecisionGuidance(current, text));
                    return true;
                  }}
                />
              </Field>
              <View className="flex-row items-center gap-4 border-t border-border-subtle px-4 py-3 android:min-h-14">
                <View className="flex-1 gap-1">
                  <Text className="text-base text-foreground">{gt`Confidence needed (%)`}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {gt`When the engine is less sure than this, it alerts you and starts nothing.`}
                  </Text>
                </View>
                <NumberField
                  label={gt`Confidence needed in percent`}
                  min={HOOK_DECISION_CONFIDENCE_PERCENT.minimum}
                  max={HOOK_DECISION_CONFIDENCE_PERCENT.maximum}
                  value={hookDecisionPercent(rule)}
                  disabled={actionsDisabled}
                  onValueChange={(percent) =>
                    update((current) => withHookDecisionPercent(current, percent))
                  }
                />
              </View>
            </>
          ) : null}

          {rule.action === "script" ? (
            <>
              {scopeProjectId !== null ? (
                scriptChoices.length === 0 ? (
                  <Field label={gt`Script`}>
                    <Text className="text-sm text-foreground-muted">
                      {gt`This project declares no scripts.`}
                    </Text>
                  </Field>
                ) : (
                  <View className="border-t border-border-subtle">
                    {scriptChoices.map((script, index) => (
                      <ListChoiceRow
                        key={script.id}
                        separated={index > 0}
                        selected={rule.script?.scriptId === script.id}
                        disabled={actionsDisabled}
                        label={script.name}
                        description={script.id}
                        onPress={() =>
                          update((current) => ({
                            ...current,
                            script: { ...current.script, scriptId: script.id },
                          }))
                        }
                      />
                    ))}
                  </View>
                )
              ) : (
                <Field label={gt`Script id`}>
                  <CommitTextField
                    value={rule.script?.scriptId ?? ""}
                    editable={!actionsDisabled}
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel={gt`Script id`}
                    onCommit={(id) => {
                      const trimmed = id.trim();
                      if (trimmed.length === 0) return false;
                      update((current) => ({
                        ...current,
                        script: { ...current.script, scriptId: trimmed },
                      }));
                      return true;
                    }}
                  />
                </Field>
              )}
              {rule.script ? (
                <Field label={gt`Timeout in seconds`}>
                  <CommitTextField
                    value={
                      rule.script.timeoutSeconds === undefined
                        ? ""
                        : String(rule.script.timeoutSeconds)
                    }
                    editable={!actionsDisabled}
                    keyboardType="number-pad"
                    placeholder={gt`Default`}
                    accessibilityLabel={gt`Timeout in seconds`}
                    onCommit={(text) => {
                      if (!rule.script) return false;
                      const trimmed = text.trim();
                      if (trimmed.length === 0) {
                        update((current) => {
                          if (!current.script) return current;
                          const { timeoutSeconds: _cleared, ...rest } = current.script;
                          return { ...current, script: rest };
                        });
                        return true;
                      }
                      const seconds = Number(trimmed);
                      if (
                        !Number.isInteger(seconds) ||
                        seconds < LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.minimum ||
                        seconds > LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.maximum
                      ) {
                        return false;
                      }
                      update((current) =>
                        current.script
                          ? { ...current, script: { ...current.script, timeoutSeconds: seconds } }
                          : current,
                      );
                      return true;
                    }}
                  />
                </Field>
              ) : null}
            </>
          ) : null}

          {rule.action === "agents" ? (
            <>
              <Field label={gt`Prompt`}>
                <CommitTextField
                  multiline
                  value={agents?.prompt ?? ""}
                  editable={!actionsDisabled}
                  maxLength={LIFECYCLE_HOOK_MAX_PROMPT_LENGTH}
                  placeholder={gt`What each reviewer should do`}
                  accessibilityLabel={gt`Prompt`}
                  onCommit={(text) => {
                    const prompt = text.trim();
                    if (prompt.length === 0) return false;
                    update((current) => ({
                      ...current,
                      agents: { ...(current.agents ?? { reviewers: [{}] }), prompt },
                    }));
                    return true;
                  }}
                />
              </Field>
              <Field label={gt`Reviewers`}>
                {agents === undefined ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Save a prompt first. Reviewers use the project default model until you pick one.`}
                  </Text>
                ) : null}
                {reviewers.map((reviewer, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- reviewers are a positional list with no identity of their own
                  <View key={index} className="flex-row items-center gap-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Reviewer ${{ n: index + 1 }} model`}
                      disabled={actionsDisabled || agents === undefined}
                      onPress={() => setPicker({ kind: "model", index })}
                      className={`min-h-10 flex-1 justify-center rounded-xl border border-border-subtle px-3 py-2 active:opacity-70 ${agents === undefined ? "opacity-45" : ""}`}
                    >
                      <Text className="text-sm text-foreground" numberOfLines={1}>
                        {modelLabel(reviewer)}
                      </Text>
                    </Pressable>
                    {reviewers.length > 1 ? (
                      <Button
                        size="compact"
                        tone="text"
                        label={gt`Remove`}
                        accessibilityLabel={gt`Remove reviewer ${{ n: index + 1 }}`}
                        disabled={actionsDisabled}
                        onPress={() =>
                          editReviewers((current) => removeHookReviewer(current, index))
                        }
                      />
                    ) : null}
                  </View>
                ))}
                {reviewers.length < LIFECYCLE_HOOK_MAX_REVIEWERS ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="plus"
                    label={gt`Add reviewer`}
                    disabled={actionsDisabled || agents === undefined}
                    onPress={() => editReviewers(addHookReviewer)}
                  />
                ) : null}
              </Field>
              <Field label={gt`Mode`}>
                <SegmentedControl
                  variant="card"
                  size="compact"
                  selected={interactionValue}
                  options={[
                    { value: "inherit", label: gt`Same as thread` },
                    { value: "default", label: gt`Default` },
                    { value: "plan", label: gt`Plan` },
                  ]}
                  onSelect={(next) => {
                    if (actionsDisabled) return;
                    editAgents((current) => {
                      if (next !== "inherit") return { ...current, interactionMode: next };
                      const { interactionMode: _cleared, ...rest } = current;
                      return rest;
                    });
                  }}
                />
              </Field>
              <View className="border-t border-border-subtle">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Runtime mode`}
                  disabled={actionsDisabled || agents === undefined}
                  onPress={() => setPicker({ kind: "runtime" })}
                  className={agents === undefined ? "opacity-45" : "active:opacity-70"}
                >
                  <ListRowLayout
                    label={gt`Runtime mode`}
                    detail={runtimeChoice ? messages(runtimeChoice.label) : gt`Same as thread`}
                  />
                </Pressable>
              </View>
            </>
          ) : null}

          {rule.action === "workflow" ? (
            <Field label={gt`Workflow name`}>
              <CommitTextField
                value={rule.workflow?.workflow ?? ""}
                editable={!actionsDisabled}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={gt`Workflow name`}
                onCommit={(workflow) => {
                  const trimmed = workflow.trim();
                  if (trimmed.length === 0) return false;
                  set({ workflow: { workflow: trimmed } });
                  return true;
                }}
              />
            </Field>
          ) : null}

          {rule.action !== "off" && actionsDisabled ? (
            <View className="border-t border-border-subtle px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {gt`Changing what a hook runs needs permission to operate this environment.`}
              </Text>
            </View>
          ) : null}

          {rule.action === "decision" ? null : (
            <Field label={gt`Delivery`}>
              <SegmentedControl
                variant="card"
                size="compact"
                selected={rule.delivery ?? "notice"}
                options={[
                  { value: "notice", label: gt`Notice` },
                  { value: "wake", label: gt`Wake thread` },
                ]}
                onSelect={(delivery) => {
                  if (!disabled) set({ delivery });
                }}
              />
              <Text className="text-xs text-foreground-muted">
                {(rule.delivery ?? "notice") === "wake"
                  ? gt`The result is sent to the thread as a new message, so the agent continues.`
                  : gt`The result appears in the thread as a note.`}
              </Text>
            </Field>
          )}

          <View className="items-start border-t border-border-subtle px-4 py-3">
            <Button
              size="compact"
              tone="danger"
              icon="trash"
              label={gt`Delete hook`}
              disabled={disabled}
              onPress={confirmDelete}
            />
          </View>
        </>
      ) : null}

      {picker?.kind === "project" ? (
        <ChoiceSheet
          title={gt`Project`}
          choices={projects.map((project) => ({ key: project.id, label: project.title }))}
          selectedKey={scopeProjectId}
          onSelect={(key) => set({ scope: { type: "project", projectId: ProjectId.make(key) } })}
          onClose={() => setPicker(null)}
        />
      ) : null}
      {picker?.kind === "runtime" ? (
        <ChoiceSheet
          title={gt`Runtime mode`}
          choices={[
            { key: "inherit", label: gt`Same as thread` },
            ...RUNTIME_MODE_CHOICES.map((choice) => ({
              key: choice.mode,
              label: messages(choice.label),
              description: messages(choice.description),
            })),
          ]}
          selectedKey={agents?.runtimeMode ?? "inherit"}
          onSelect={(key) => {
            editAgents((current) => {
              if (key !== "inherit") return { ...current, runtimeMode: key as RuntimeMode };
              const { runtimeMode: _cleared, ...rest } = current;
              return rest;
            });
          }}
          onClose={() => setPicker(null)}
        />
      ) : null}
      {picker?.kind === "model" ? (
        <ModelPickerSheet
          environmentId={props.environmentId}
          projectId={scopeProjectId}
          selected={reviewers[picker.index]?.modelSelection}
          onSelect={(selection) => {
            const index = picker.index;
            editReviewers((current) =>
              setHookReviewer(current, index, selection ? { modelSelection: selection } : {}),
            );
          }}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </View>
  );
}
