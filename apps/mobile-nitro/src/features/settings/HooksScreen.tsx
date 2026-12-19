import { useAtomValue } from "@effect/atom-react";
import {
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  DEFAULT_LIFECYCLE_HOOK_SETTINGS,
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD,
  LIFECYCLE_HOOK_MAX_PROMPT_LENGTH,
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  LIFECYCLE_HOOK_MAX_RULES,
  LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS,
  managedRuntimeModeDenial,
  type EnvironmentId,
  lifecycleHookRuleStartsWork,
  type LifecycleHookActionType,
  type LifecycleHookDelivery,
  type LifecycleHookReviewer,
  type LifecycleHookRule,
  type LifecycleHookRun,
  type LifecycleHookRunReviewer,
  type LifecycleHookSettingsPatch,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import {
  addHookReviewer,
  HOOK_ACTIONS,
  HOOK_OUTCOMES,
  HOOK_RUNS_PAGE_SIZE,
  countActiveHookRuns,
  countHookRulesOn,
  hookRuleProblem,
  hookRunIsActive,
  newHookRule,
  removeHookReviewer,
  removeHookRule,
  replaceHookRule,
  setHookReviewer,
  toggleHookOutcome,
} from "@t3tools/client-runtime/lifecycle-hooks";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes, SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentProjects } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { relativeTime } from "../home/threadRowStatus.ts";
import {
  HOOK_ACTION_LABELS,
  HOOK_DELIVERIES,
  HOOK_DELIVERY_LABELS,
  HOOK_OUTCOME_LABELS,
  HOOK_PROBLEM_LABELS,
  HOOK_REVIEWER_STATUS_LABELS,
  HOOK_STATUS_LABELS,
  hookStatusColor,
} from "../hooks/hookPresentation.ts";
import { HookThreadLink } from "../hooks/HookThreadLink.tsx";
import { useCancelHookRun } from "../hooks/useCancelHookRun.ts";
import { openModelPickerForDraft, RUNTIME_MODE_CHOICES } from "../modelPicker/ModelPicker.tsx";
import { buildModelOptions, findModelOption } from "../modelPicker/modelOptions.ts";
import { ConfirmRow, Note, SettingsPage, Switch, ToggleRow } from "./controls.tsx";
import { EllipsisMenu } from "./EllipsisMenu.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";
import { FormField, ValueRow } from "./ScheduledTasksScreen.tsx";

type Navigation = StackNavigationProp<SettingsRoutes & DetailRoutes>;

type RuleKey = "script" | "agents" | "workflow" | "delivery" | "includeChildThreads";

function setRuleKey<K extends RuleKey>(
  rule: LifecycleHookRule,
  key: K,
  value: LifecycleHookRule[K] | undefined,
): LifecycleHookRule {
  const { [key]: _previous, ...rest } = rule;
  return (value === undefined ? rest : { ...rest, [key]: value }) as LifecycleHookRule;
}

function setReviewerModel(
  reviewer: LifecycleHookReviewer,
  modelSelection: ModelSelection | undefined,
): LifecycleHookReviewer {
  return modelSelection === undefined ? {} : { ...reviewer, modelSelection };
}

type HookSettingsState = {
  readonly setMaxActiveRuns: (value: number) => void;
  /** Edits one rule of the rules as they are now; a rule gone elsewhere stays gone. */
  readonly updateRule: (
    ruleId: string,
    edit: (rule: LifecycleHookRule) => LifecycleHookRule,
  ) => void;
  readonly addRule: (rule: LifecycleHookRule) => void;
  readonly deleteRule: (ruleId: string) => void;
  readonly busy: boolean;
  readonly error: string | null;
};

/**
 * Writes hook settings for an environment. `rules` replaces the whole array on the server, so each
 * write is built from the live settings at write time, not this render's copy.
 */
function useLifecycleHookSettings(environmentId: EnvironmentId): HookSettingsState {
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentRules = (): ReadonlyArray<LifecycleHookRule> =>
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.lifecycleHooks
      .rules ?? DEFAULT_LIFECYCLE_HOOK_SETTINGS.rules;

  const write = async (change: LifecycleHookSettingsPatch) => {
    setBusy(true);
    setError(null);
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { lifecycleHooks: change } } },
        { reportFailure: false },
      );
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        setError(cause instanceof Error ? cause.message : m(msg("Could not save hooks")));
      }
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    error,
    setMaxActiveRuns: (maxActiveRunsPerThread) => void write({ maxActiveRunsPerThread }),
    updateRule: (ruleId, edit) => {
      const rules = currentRules();
      const rule = rules.find((entry) => entry.id === ruleId);
      if (rule === undefined) return;
      const next = edit(rule);
      if (next !== rule) void write({ rules: replaceHookRule(rules, next) });
    },
    addRule: (rule) => void write({ rules: replaceHookRule(currentRules(), rule) }),
    deleteRule: (ruleId) => void write({ rules: removeHookRule(currentRules(), ruleId) }),
  };
}

export function HooksScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? (
        <Note>{m(msg("Connect an environment to manage hooks."))}</Note>
      ) : null}
      {targets.map((target) => (
        <EnvironmentHooks key={target.environmentId} target={target} showLabel={targets.length > 1} />
      ))}
    </SettingsPage>
  );
}

function EnvironmentHooks(props: { readonly target: SettingsTarget; readonly showLabel: boolean }) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const environmentId = props.target.environmentId;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const server = settings?.lifecycleHooks ?? DEFAULT_LIFECYCLE_HOOK_SETTINGS;
  const { setMaxActiveRuns, updateRule, addRule, deleteRule, busy, error } =
    useLifecycleHookSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // A patch carries every rule, so a saved script, agents or workflow block needs the operate scope
  // to save any edit.
  const holdsBlocks = server.rules.some(lifecycleHookRuleStartsWork);
  const editable = settings !== null && canWrite && (canOperate || !holdsBlocks) && !busy;
  // The limit patch carries no rules, so it needs the settings scope alone.
  const limitEditable = settings !== null && canWrite && !busy;
  const runsAtom = serverEnvironment.lifecycleHookRuns({
    environmentId,
    input: { limit: HOOK_RUNS_PAGE_SIZE },
  });
  const runsResult = useAtomValue(runsAtom);
  const runs = AsyncResult.getOrElse(runsResult, () => null)?.runs ?? null;
  const cancel = useCancelHookRun(environmentId, () => appAtomRegistry.refresh(runsAtom));
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const enabledCount = countHookRulesOn(server.rules);
  const activeRuns = runs === null ? 0 : countActiveHookRuns(runs);
  const maxActive = server.maxActiveRunsPerThread;

  const openThread = (threadId: ThreadId) =>
    navigation.push("Thread", { environmentId, threadId, title: "", subtitle: "" });
  const openWorkflowRun = (runId: string) =>
    navigation.push("WorkflowRun", { environmentId, runId, title: m(msg("Workflow")) });

  const addNewRule = () => {
    const rule = newHookRule(randomUUID(), m(msg("New hook")));
    addRule(rule);
    setExpandedRuleId(rule.id);
  };

  return (
    <>
      {editable || settings === null ? null : (
        <Note>
          {canWrite
            ? m(
                msg(
                  "Changing hooks that run a script, reviewers or a workflow needs permission to run commands.",
                ),
              )
            : m(msg("This connection can view hooks but can't change them."))}
        </Note>
      )}
      <GroupedSection title={props.showLabel ? props.target.label : m(msg("Status"))}>
        <StatusRow
          key="rules"
          label={m(msg("Hooks on"))}
          value={m(msg`${{ enabled: enabledCount }} of ${{ total: server.rules.length }}`)}
        />
        <StatusRow key="active" label={m(msg("Active runs"))} value={String(activeRuns)} />
        <View
          key="max"
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            minHeight: 52,
            paddingLeft: 18,
            paddingRight: 18,
          }}
        >
          <Text fontSize={17} color={theme.foreground} numberOfLines={0} layout={{ flex: 1 }}>
            {m(msg("Max active runs per thread"))}
          </Text>
          <Stepper
            value={maxActive}
            min={LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.minimum}
            max={LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.maximum}
            disabled={!limitEditable}
            onChange={setMaxActiveRuns}
          />
        </View>
      </GroupedSection>

      {server.rules.map((rule) => (
        <RuleCard
          key={rule.id}
          environmentId={environmentId}
          rule={rule}
          expanded={expandedRuleId === rule.id}
          editable={editable}
          canOperate={canOperate}
          onToggleExpanded={() =>
            setExpandedRuleId((current) => (current === rule.id ? null : rule.id))
          }
          updateRule={updateRule}
          onDelete={() => deleteRule(rule.id)}
        />
      ))}
      <GroupedSection
        {...(server.rules.length === 0 ? { footer: m(msg("No hooks yet.")) } : {})}
      >
        <Pressable
          onPress={() => {
            if (editable && server.rules.length < LIFECYCLE_HOOK_MAX_RULES) addNewRule();
          }}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 14,
            minHeight: 48,
            paddingLeft: 18,
            paddingRight: 18,
          }}
          style={{ opacity: editable ? 1 : 0.5 }}
        >
          <Icon name="plus" size={22} color={theme.icon} />
          <Text fontSize={17} color={theme.foreground}>
            {m(msg("Add hook"))}
          </Text>
        </Pressable>
      </GroupedSection>
      {error === null ? null : <Note tone="danger">{error}</Note>}

      <GroupedSection title={m(msg("Recent runs"))}>
        {runs === null ? (
          <Note key="status">
            {runsResult._tag === "Failure"
              ? m(msg("Could not load hook runs."))
              : m(msg("Loading hook runs…"))}
          </Note>
        ) : runs.length === 0 ? (
          <Note key="empty">{m(msg("No hook runs yet."))}</Note>
        ) : (
          runs.map((run) => (
            <HookRunCard
              key={run.id}
              environmentId={environmentId}
              run={run}
              now={now}
              cancel={cancel}
              onOpenThread={openThread}
              onOpenWorkflowRun={openWorkflowRun}
            />
          ))
        )}
      </GroupedSection>
    </>
  );
}

function StatusRow(props: { readonly label: string; readonly value: string }) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 48,
        paddingLeft: 18,
        paddingRight: 18,
      }}
    >
      <Text fontSize={17} color={theme.foreground} layout={{ flex: 1 }}>
        {props.label}
      </Text>
      <Text fontSize={15} color={theme.secondary}>
        {props.value}
      </Text>
    </View>
  );
}

function Stepper(props: {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  const theme = useTheme();
  const canDecrease = !props.disabled && props.value > props.min;
  const canIncrease = !props.disabled && props.value < props.max;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Pressable
        onPress={() => {
          if (canDecrease) props.onChange(props.value - 1);
        }}
        layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
        style={{ background: theme.subtle, cornerRadius: 16, opacity: canDecrease ? 1 : 0.4 }}
      >
        <Icon name="minus" size={14} color={theme.foreground} />
      </Pressable>
      <Text fontSize={16} fontWeight="medium" color={theme.foreground} layout={{ minWidth: 24 }}>
        {String(props.value)}
      </Text>
      <Pressable
        onPress={() => {
          if (canIncrease) props.onChange(props.value + 1);
        }}
        layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
        style={{ background: theme.subtle, cornerRadius: 16, opacity: canIncrease ? 1 : 0.4 }}
      >
        <Icon name="plus" size={14} color={theme.foreground} />
      </Pressable>
    </View>
  );
}

/**
 * A text field that saves when its Save button is pressed, so typing never writes per key. The
 * renderer's input has no blur or submit event to commit on. `validate` gets the trimmed text.
 * A change to `saved` from elsewhere replaces an unsaved draft.
 */
function CommitField(props: {
  readonly label: string;
  readonly saved: string;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  readonly disabled: boolean;
  readonly validate: (trimmed: string) => boolean;
  readonly onCommit: (trimmed: string) => void;
}) {
  const m = useMessages();
  const [draft, setDraft] = useState<{ readonly saved: string; readonly value: string }>();
  const trimmed = (draft?.saved === props.saved ? draft.value : props.saved).trim();
  const dirty = trimmed !== props.saved;
  return (
    <View>
      <FormField
        key={props.saved}
        label={props.label}
        defaultValue={props.saved}
        {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
        disabled={props.disabled}
        {...(props.multiline === true ? { multiline: true } : {})}
        onChange={(value) => setDraft({ saved: props.saved, value })}
      />
      {dirty && !props.disabled ? (
        <View layout={{ alignItems: "flex-end", paddingRight: 14, paddingBottom: 10 }}>
          <Button
            label={m(msg("Save"))}
            tone="secondary"
            compact
            disabled={!props.validate(trimmed)}
            onPress={() => props.onCommit(trimmed)}
          />
        </View>
      ) : null}
    </View>
  );
}

const nonEmpty = (max: number) => (trimmed: string) => trimmed !== "" && trimmed.length <= max;
const notEmpty = (trimmed: string) => trimmed !== "";
const anyText = () => true;
const timeoutSeconds = (trimmed: string) =>
  trimmed === "" ||
  (/^\d+$/.test(trimmed) &&
    Number(trimmed) >= LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.minimum &&
    Number(trimmed) <= LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.maximum);

function scopeLabel(
  rule: LifecycleHookRule,
  projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>,
  m: ReturnType<typeof useMessages>,
): string {
  switch (rule.scope.type) {
    case "global":
      return m(msg("All projects"));
    case "project": {
      const projectId = rule.scope.projectId;
      return (
        projects.find((project) => project.id === projectId)?.title ?? m(msg("Unknown project"))
      );
    }
    case "thread":
      return m(msg("One thread"));
  }
}

function RuleCard(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly expanded: boolean;
  readonly editable: boolean;
  readonly canOperate: boolean;
  readonly onToggleExpanded: () => void;
  readonly updateRule: HookSettingsState["updateRule"];
  readonly onDelete: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { rule, editable } = props;
  const allProjects = useAtomValue(environmentProjects.projectsAtom);
  const projects = allProjects
    .filter(
      (project) =>
        project.environmentId === props.environmentId &&
        (project.archivedAt == null ||
          (rule.scope.type === "project" && rule.scope.projectId === project.id)),
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const edit = (change: (rule: LifecycleHookRule) => LifecycleHookRule) =>
    props.updateRule(rule.id, change);
  const [threadDraft, setThreadDraft] = useState(false);
  const scopedProjectId = rule.scope.type === "project" ? rule.scope.projectId : null;
  const scopeProject = projects.find((project) => project.id === scopedProjectId) ?? null;
  const problem = rule.enabled ? hookRuleProblem(rule) : null;
  const blockEditable = editable && props.canOperate;
  const summary =
    problem === null
      ? `${m(HOOK_ACTION_LABELS[rule.action])} · ${scopeLabel(rule, projects, m)}`
      : m(HOOK_PROBLEM_LABELS[problem]);

  return (
    <GroupedSection>
      <View
        key="header"
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 60,
          paddingLeft: 18,
          paddingRight: 18,
          paddingTop: 8,
          paddingBottom: 8,
        }}
      >
        <Pressable
          onPress={props.onToggleExpanded}
          layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10 }}
        >
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={17} color={theme.foreground} numberOfLines={1} iosRenderer="label">
              {rule.name}
            </Text>
            <Text
              fontSize={14}
              color={problem === null ? theme.secondary : theme.warningForeground}
              numberOfLines={1}
            >
              {summary}
            </Text>
          </View>
          <Icon
            name={props.expanded ? "chevron.up" : "chevron.down"}
            size={14}
            color={theme.tertiary}
          />
        </Pressable>
        <Switch
          value={rule.enabled}
          disabled={!editable}
          onChange={(enabled) => edit((current) => ({ ...current, enabled }))}
        />
      </View>
      {props.expanded ? (
        <CommitField
          key="name"
          label={m(msg("Name"))}
          saved={rule.name}
          disabled={!editable}
          validate={nonEmpty(120)}
          onCommit={(name) => edit((current) => ({ ...current, name }))}
        />
      ) : null}
      {props.expanded ? (
        <ValueRow
          key="scope"
          label={m(msg("Scope"))}
          value={scopeLabel(rule, projects, m)}
          chevron="down"
          disabled={!editable}
          menu={
            <MenuOverlay
              items={[
                {
                  id: "global",
                  title: m(msg("All projects")),
                  group: "scope",
                  on: rule.scope.type === "global" && !threadDraft,
                },
                ...projects.map((project) => ({
                  id: `project:${project.id}`,
                  title: project.title,
                  group: "project",
                  on:
                    rule.scope.type === "project" &&
                    rule.scope.projectId === project.id &&
                    !threadDraft,
                })),
                {
                  id: "thread",
                  title: m(msg("One thread")),
                  group: "thread",
                  on: rule.scope.type === "thread" || threadDraft,
                },
              ]}
              onSelect={(id) => {
                if (id === "thread") {
                  setThreadDraft(true);
                  return;
                }
                setThreadDraft(false);
                if (id === "global") {
                  edit((current) => ({ ...current, scope: { type: "global" } }));
                  return;
                }
                const project = projects.find((entry) => `project:${entry.id}` === id);
                if (project !== undefined) {
                  edit((current) => ({
                    ...current,
                    scope: { type: "project", projectId: project.id },
                  }));
                }
              }}
            />
          }
        />
      ) : null}
      {props.expanded && (rule.scope.type === "thread" || threadDraft) ? (
        <CommitField
          key="thread-id"
          label={m(msg("Thread id"))}
          saved={rule.scope.type === "thread" ? rule.scope.threadId : ""}
          disabled={!editable}
          validate={notEmpty}
          onCommit={(threadId) => {
            setThreadDraft(false);
            edit((current) => ({
              ...current,
              scope: { type: "thread", threadId: ThreadId.make(threadId) },
            }));
          }}
        />
      ) : null}
      {props.expanded ? (
        <View key="outcomes" layout={{ gap: 8, padding: 18 }}>
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Run when a thread run ends as"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {HOOK_OUTCOMES.map((outcome) => {
              const on = rule.outcomes.includes(outcome);
              return (
                <Pressable
                  key={outcome}
                  onPress={() => {
                    if (!editable) return;
                    edit((current) => ({
                      ...current,
                      outcomes: toggleHookOutcome(current.outcomes, outcome),
                    }));
                  }}
                  layout={{ minHeight: 34, paddingLeft: 14, paddingRight: 14, justifyContent: "center" }}
                  style={{
                    background: on ? theme.foreground : theme.subtle,
                    cornerRadius: 17,
                    opacity: editable ? 1 : 0.5,
                  }}
                >
                  <Text fontSize={14} fontWeight="medium" color={on ? theme.screen : theme.foreground}>
                    {m(HOOK_OUTCOME_LABELS[outcome])}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      {props.expanded ? (
        <ToggleRow
          key="children"
          title={m(msg("Include child threads"))}
          description={m(msg("Also run when a subagent's thread ends."))}
          value={rule.includeChildThreads === true}
          disabled={!editable}
          onChange={(on) =>
            edit((current) => setRuleKey(current, "includeChildThreads", on ? true : undefined))
          }
        />
      ) : null}
      {props.expanded ? (
        <View key="action" layout={{ gap: 10, padding: 18 }}>
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Action"))}
          </Text>
          <SegmentedControl<LifecycleHookActionType>
            options={HOOK_ACTIONS.map((value) => ({ value, label: m(HOOK_ACTION_LABELS[value]) }))}
            selected={rule.action}
            onSelect={(action) => {
              if (editable) edit((current) => ({ ...current, action }));
            }}
          />
        </View>
      ) : null}
      {props.expanded && rule.action === "script" ? (
        <ScriptEditor
          key="script"
          rule={rule}
          projectId={scopeProject?.id ?? null}
          environmentId={props.environmentId}
          disabled={!blockEditable}
          canOperate={props.canOperate}
          edit={edit}
        />
      ) : null}
      {props.expanded && rule.action === "agents" ? (
        <AgentsEditor
          key="agents"
          rule={rule}
          environmentId={props.environmentId}
          projectId={scopeProject?.id ?? null}
          disabled={!blockEditable}
          canOperate={props.canOperate}
          edit={edit}
        />
      ) : null}
      {props.expanded && rule.action === "workflow" && !props.canOperate ? (
        <Note key="workflow-needs-operate">
          {m(msg("Choosing a workflow needs permission to run commands."))}
        </Note>
      ) : null}
      {props.expanded && rule.action === "workflow" ? (
        <CommitField
          key="workflow"
          label={m(msg("Workflow name"))}
          saved={rule.workflow?.workflow ?? ""}
          disabled={!blockEditable}
          validate={anyText}
          onCommit={(workflow) =>
            edit((current) =>
              setRuleKey(current, "workflow", workflow === "" ? undefined : { workflow }),
            )
          }
        />
      ) : null}
      {props.expanded && rule.action !== "off" ? (
        <View key="delivery" layout={{ gap: 10, padding: 18 }}>
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("When it finishes"))}
          </Text>
          <SegmentedControl<LifecycleHookDelivery>
            options={HOOK_DELIVERIES.map((value) => ({
              value,
              label: m(HOOK_DELIVERY_LABELS[value]),
            }))}
            selected={rule.delivery ?? "notice"}
            onSelect={(delivery) => {
              if (editable) {
                edit((current) =>
                  setRuleKey(current, "delivery", delivery === "notice" ? undefined : delivery),
                );
              }
            }}
          />
        </View>
      ) : null}
      {props.expanded ? (
        <ConfirmRow
          key="delete"
          icon="trash"
          title={m(msg("Delete hook"))}
          confirmTitle={m(msg("Tap again to delete"))}
          destructive
          disabled={!editable}
          onConfirm={props.onDelete}
        />
      ) : null}
    </GroupedSection>
  );
}

function ScriptEditor(props: {
  readonly rule: LifecycleHookRule;
  readonly projectId: ProjectId | null;
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly canOperate: boolean;
  readonly edit: (change: (rule: LifecycleHookRule) => LifecycleHookRule) => void;
}) {
  const m = useMessages();
  const { rule, edit } = props;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const allProjects = useAtomValue(environmentProjects.projectsAtom);
  const project =
    props.projectId === null
      ? null
      : (allProjects.find(
          (entry) =>
            entry.environmentId === props.environmentId && entry.id === props.projectId,
        ) ?? null);
  const scripts =
    settings === null || project === null ? [] : resolveProjectScripts(settings, project);
  const scriptId = rule.script?.scriptId ?? "";
  const setScriptId = (next: string) =>
    edit((current) =>
      setRuleKey(
        current,
        "script",
        next === ""
          ? undefined
          : { ...(current.script?.timeoutSeconds === undefined ? {} : { timeoutSeconds: current.script.timeoutSeconds }), scriptId: next },
      ),
    );
  return (
    <>
      {props.canOperate ? null : (
        <Note key="needs-operate">
          {m(msg("Choosing a script needs permission to run commands."))}
        </Note>
      )}
      {scripts.length > 0 ? (
        <ValueRow
          key="script-id"
          label={m(msg("Script"))}
          value={
            scripts.find((script) => script.id === scriptId)?.name ??
            (scriptId === "" ? m(msg("Choose script")) : scriptId)
          }
          chevron="down"
          disabled={props.disabled}
          menu={
            <MenuOverlay
              items={scripts.map((script) => ({
                id: script.id,
                title: projectScriptMenuLabel(script, m),
                group: "script",
                on: script.id === scriptId,
              }))}
              onSelect={setScriptId}
            />
          }
        />
      ) : (
        <CommitField
          key="script-id"
          label={m(msg("Script id"))}
          placeholder={m(msg("An id from the project's scripts"))}
          saved={scriptId}
          disabled={props.disabled}
          validate={anyText}
          onCommit={setScriptId}
        />
      )}
      {rule.script === undefined ? null : (
        <CommitField
          key="timeout"
          label={m(msg("Timeout (seconds)"))}
          saved={rule.script.timeoutSeconds === undefined ? "" : String(rule.script.timeoutSeconds)}
          disabled={props.disabled}
          validate={timeoutSeconds}
          onCommit={(value) =>
            edit((current) =>
              current.script === undefined
                ? current
                : setRuleKey(current, "script", {
                    scriptId: current.script.scriptId,
                    ...(value === "" ? {} : { timeoutSeconds: Number(value) }),
                  }),
            )
          }
        />
      )}
    </>
  );
}

function AgentsEditor(props: {
  readonly rule: LifecycleHookRule;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly disabled: boolean;
  readonly canOperate: boolean;
  readonly edit: (change: (rule: LifecycleHookRule) => LifecycleHookRule) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { rule, edit, disabled } = props;
  const agents = rule.agents;
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const reviewers = agents?.reviewers ?? [];
  const modelOptions = buildModelOptions(config, null, props.projectId);
  const runtimeMode = agents?.runtimeMode;
  const allowedRuntimeModes = RUNTIME_MODE_CHOICES.filter(
    (choice) =>
      managedRuntimeModeDenial(config?.managedPolicy, choice.mode) === undefined ||
      choice.mode === runtimeMode,
  );
  const editAgents = (
    change: (agents: NonNullable<LifecycleHookRule["agents"]>) => NonNullable<LifecycleHookRule["agents"]>,
  ) =>
    edit((current) =>
      current.agents === undefined ? current : { ...current, agents: change(current.agents) },
    );
  const setReviewer = (
    index: number,
    change: (reviewer: LifecycleHookReviewer) => LifecycleHookReviewer,
  ) =>
    editAgents((current) => ({
      ...current,
      reviewers: setHookReviewer(current.reviewers, index, change(current.reviewers[index] ?? {})),
    }));
  const setAgentKey = <K extends "interactionMode" | "runtimeMode">(
    key: K,
    value: NonNullable<LifecycleHookRule["agents"]>[K] | undefined,
  ) =>
    editAgents((current) => {
      const { [key]: _previous, ...rest } = current;
      return (value === undefined ? rest : { ...rest, [key]: value }) as typeof current;
    });

  return (
    <>
      {props.canOperate ? null : (
        <Note key="needs-operate">
          {m(msg("Choosing reviewers needs permission to run commands."))}
        </Note>
      )}
      <CommitField
        key="prompt"
        label={m(msg("Reviewer prompt"))}
        placeholder={m(msg("What should each reviewer check?"))}
        multiline
        saved={agents?.prompt ?? ""}
        disabled={disabled}
        validate={nonEmpty(LIFECYCLE_HOOK_MAX_PROMPT_LENGTH)}
        onCommit={(prompt) =>
          edit((current) => ({
            ...current,
            agents: { ...(current.agents ?? { reviewers: [{}] }), prompt },
          }))
        }
      />
      {agents === undefined ? (
        <Note key="needs-prompt">{m(msg("Add a prompt to choose reviewers."))}</Note>
      ) : (
        <>
          {reviewers.map((reviewer, index) => {
            const selection = reviewer.modelSelection ?? null;
            const modelLabel =
              selection === null
                ? m(msg("Project default"))
                : (findModelOption(config, modelOptions, selection)?.label ?? selection.model);
            return (
              <View
                key={`reviewer:${index}`}
                layout={{ flexDirection: "row", alignItems: "center", paddingRight: 4 }}
              >
                <View layout={{ flex: 1 }}>
                  <ValueRow
                    label={m(msg`Reviewer ${{ number: index + 1 }}`)}
                    value={modelLabel}
                    chevron="right"
                    disabled={disabled}
                    onPress={() =>
                      openModelPickerForDraft({
                        environmentId: props.environmentId,
                        projectId: props.projectId,
                        selection,
                        runtimeMode: runtimeMode ?? "approval-required",
                        onSelectModel: (modelSelection) =>
                          setReviewer(index, (current) => setReviewerModel(current, modelSelection)),
                        onUpdateRuntimeMode: (mode) => setAgentKey("runtimeMode", mode),
                      })
                    }
                  />
                </View>
                <EllipsisMenu
                  accessibilityTitle={m(msg`Actions for reviewer ${{ number: index + 1 }}`)}
                  disabled={disabled}
                  items={[
                    ...(selection === null
                      ? []
                      : [{ id: "default", title: m(msg("Use project default")) }]),
                    ...(reviewers.length > 1
                      ? [{ id: "remove", title: m(msg("Remove reviewer")), destructive: true }]
                      : []),
                  ]}
                  onSelect={(id) => {
                    if (id === "default") {
                      setReviewer(index, (current) => setReviewerModel(current, undefined));
                    } else if (id === "remove") {
                      editAgents((current) => ({
                        ...current,
                        reviewers: removeHookReviewer(current.reviewers, index),
                      }));
                    }
                  }}
                />
              </View>
            );
          })}
          {reviewers.length < LIFECYCLE_HOOK_MAX_REVIEWERS ? (
            <Pressable
              key="add-reviewer"
              onPress={() => {
                if (!disabled) {
                  editAgents((current) => ({
                    ...current,
                    reviewers: addHookReviewer(current.reviewers),
                  }));
                }
              }}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 14,
                minHeight: 48,
                paddingLeft: 18,
                paddingRight: 18,
              }}
              style={{ opacity: disabled ? 0.5 : 1 }}
            >
              <Icon name="plus" size={22} color={theme.icon} />
              <Text fontSize={17} color={theme.foreground}>
                {m(msg("Add reviewer"))}
              </Text>
            </Pressable>
          ) : null}
          <ValueRow
            key="interaction"
            label={m(msg("Mode"))}
            value={
              agents.interactionMode === "plan" ? m(msg("Plan")) : m(msg({ context: "interaction mode" })`Default`)
            }
            chevron="down"
            disabled={disabled}
            menu={
              <MenuOverlay
                items={(["default", "plan"] as const).map((mode) => ({
                  id: mode,
                  title: mode === "plan" ? m(msg("Plan")) : m(msg({ context: "interaction mode" })`Default`),
                  group: "interaction",
                  on: (agents.interactionMode ?? "default") === mode,
                }))}
                onSelect={(id) =>
                  setAgentKey("interactionMode", id === "plan" ? ("plan" satisfies ProviderInteractionMode) : undefined)
                }
              />
            }
          />
          <ValueRow
            key="runtime"
            label={m(msg("Permissions"))}
            value={
              allowedRuntimeModes.find((choice) => choice.mode === runtimeMode) === undefined
                ? m(msg({ context: "permissions inherited from the thread" })`Default`)
                : m(RUNTIME_MODE_CHOICES.find((choice) => choice.mode === runtimeMode)?.label ?? "")
            }
            chevron="down"
            disabled={disabled}
            menu={
              <MenuOverlay
                items={[
                  {
                    id: "default",
                    title: m(msg({ context: "permissions inherited from the thread" })`Default`),
                    group: "runtime",
                    on: runtimeMode === undefined,
                  },
                  ...allowedRuntimeModes.map((choice) => ({
                    id: choice.mode,
                    title: m(choice.label),
                    group: "runtime",
                    on: choice.mode === runtimeMode,
                  })),
                ]}
                onSelect={(id) => {
                  const mode = allowedRuntimeModes.find((choice) => choice.mode === id);
                  setAgentKey("runtimeMode", mode === undefined ? undefined : (mode.mode satisfies RuntimeMode));
                }}
              />
            }
          />
        </>
      )}
    </>
  );
}

function ReviewerRunRow(props: {
  readonly reviewer: LifecycleHookRunReviewer;
  readonly index: number;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const { reviewer } = props;
  const reply = reviewer.reply?.trim() ?? "";
  const label = [
    reviewer.model ?? reviewer.providerInstanceId ?? m(msg`Reviewer ${{ number: props.index + 1 }}`),
    reviewer.status === undefined ? null : m(HOOK_REVIEWER_STATUS_LABELS[reviewer.status]),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <View layout={{ gap: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          onPress={() => {
            if (reply !== "") setOpen((current) => !current);
          }}
          layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28 }}
        >
          <Text fontSize={14} color={theme.foreground} numberOfLines={1} layout={{ flexShrink: 1 }}>
            {label}
          </Text>
          {reply === "" ? null : (
            <Icon name={open ? "chevron.up" : "chevron.down"} size={11} color={theme.tertiary} />
          )}
        </Pressable>
        <HookThreadLink
          threadId={reviewer.threadId}
          label={m(msg("Open thread"))}
          onOpen={props.onOpenThread}
        />
      </View>
      {open ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {reply}
        </Text>
      ) : null}
    </View>
  );
}

function HookRunCard(props: {
  readonly environmentId: EnvironmentId;
  readonly run: LifecycleHookRun;
  readonly now: number;
  readonly cancel: ReturnType<typeof useCancelHookRun>;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenWorkflowRun: (runId: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { run, cancel } = props;
  const [outputOpen, setOutputOpen] = useState(false);
  const result = run.result;
  const output = result?.output?.trim() ?? "";
  const reviewers = result?.reviewers ?? [];
  const active = hookRunIsActive(run.status);
  const facts = [
    result?.exitCode === undefined || result.exitCode === null
      ? null
      : m(msg`Exit code ${{ code: result.exitCode }}`),
    result?.timedOut === true ? m(msg("Timed out")) : null,
    result?.pendingChildren === undefined || result.pendingChildren === 0
      ? null
      : m(msg`Child threads still running: ${{ count: result.pendingChildren }}`),
  ].filter((fact) => fact !== null);
  return (
    <View layout={{ gap: 6, padding: 18 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text fontSize={14} fontWeight="medium" color={hookStatusColor(theme, run.status)}>
          {m(HOOK_STATUS_LABELS[run.status])}
        </Text>
        <Text fontSize={16} color={theme.foreground} numberOfLines={1} layout={{ flex: 1 }}>
          {run.ruleName}
        </Text>
        <Text fontSize={13} color={theme.muted}>
          {relativeTime(run.createdAt, props.now, m)}
        </Text>
      </View>
      <Text fontSize={14} color={theme.secondary} numberOfLines={1}>
        {m(HOOK_ACTION_LABELS[run.action])}
      </Text>
      {run.reason === undefined || run.reason === "" ? null : (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {run.reason}
        </Text>
      )}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <HookThreadLink
          threadId={run.threadId}
          label={m(msg("Source thread"))}
          onOpen={props.onOpenThread}
        />
        {result?.workflowRunId === undefined ? null : (
          <Pressable
            onPress={() => props.onOpenWorkflowRun(result.workflowRunId ?? "")}
            layout={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28 }}
          >
            <Text fontSize={13} color={theme.primary}>
              {m(msg("Workflow run"))}
            </Text>
            <Icon name="arrow.up.right" size={10} color={theme.primary} />
          </Pressable>
        )}
      </View>
      {reviewers.map((reviewer, index) => (
        <ReviewerRunRow
          key={reviewer.threadId}
          reviewer={reviewer}
          index={index}
          onOpenThread={props.onOpenThread}
        />
      ))}
      {facts.length === 0 ? null : (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {facts.join(" · ")}
        </Text>
      )}
      {output === "" ? null : (
        <Pressable onPress={() => setOutputOpen((current) => !current)}>
          <Text fontSize={12} color={theme.secondary} numberOfLines={outputOpen ? 0 : 4}>
            {output}
          </Text>
        </Pressable>
      )}
      {active && cancel.canCancel ? (
        <Button
          label={
            cancel.isCancelling(run.id) ? m(msg("Cancelling…")) : m(msg("Cancel"))
          }
          tone="danger"
          compact
          disabled={cancel.isCancelling(run.id)}
          onPress={() => void cancel.cancel(run.id)}
        />
      ) : null}
    </View>
  );
}
