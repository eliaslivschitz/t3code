import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD,
  LIFECYCLE_HOOK_MAX_PROMPT_LENGTH,
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  LIFECYCLE_HOOK_MAX_RULES,
  LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS,
  LIFECYCLE_HOOK_MAX_GUIDANCE_LENGTH,
  type LifecycleHookActionType,
  type LifecycleHookAgentsAction,
  type LifecycleHookDelivery,
  type LifecycleHookReviewer,
  lifecycleHookRuleStartsWork,
  lifecycleHookRules,
  lifecycleHookRulesPatch,
  lifecycleHookRunAction,
  type LifecycleHookRule,
  type LifecycleHookRun,
  type LifecycleHookRunReviewer,
  type LifecycleHookRunOutcome,
  type LifecycleHookScope,
  type LifecycleHookUnifiedSettings,
  type LifecycleHookUnifiedSettingsPatch,
} from "@t3tools/contracts/lifecycleHooks";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  HOOK_DECISION_CONFIDENCE_PERCENT,
  HOOK_DECISION_DESCRIPTION,
  HOOK_RUNS_PAGE_SIZE,
  addHookReviewer,
  countActiveHookRuns,
  countHookRulesOn,
  hookActionsFor,
  hookDecisionPercent,
  hookDecisionSummary,
  hookOutcomesFor,
  hookRunIsActive,
  hookTakesDelivery,
  newHookRule,
  removeHookReviewer,
  removeHookRule,
  replaceHookRule,
  setHookReviewer,
  toggleHookOutcome,
  hookRuleProject,
  withHookAction,
  withHookDecisionGuidance,
  withHookDecisionPercent,
} from "@t3tools/client-runtime/lifecycle-hooks";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import * as Struct from "effect/Struct";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { ensureLocalApi } from "../../localApi";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  HookCancelButton,
  HookThreadLink,
  HookWorkflowRunLink,
  hookStatusBadgeVariant,
  useHookActionLabel,
  useHookStatusLabel,
} from "../lifecycleHooks/LifecycleHookParts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { useSettingsScope } from "./SettingsScopeContext";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";
import { StudioSettingsRow } from "./StudioSettingsRow";
import { useSearchableSetting } from "./settingsSearch";

const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };
const INHERIT_RUNTIME_MODE = "inherit";
const EMPTY_AGENTS_DRAFT: LifecycleHookAgentsAction = { prompt: "", reviewers: [{}] };

const selectHookSettings = (settings: {
  readonly lifecycleHooks: {
    readonly rules: ReadonlyArray<LifecycleHookRule>;
    readonly flows: ReadonlyArray<unknown>;
    readonly decisions: ReadonlyArray<LifecycleHookRule>;
    readonly maxActiveRunsPerThread: number;
    readonly unified: LifecycleHookUnifiedSettings;
  };
}) => settings.lifecycleHooks;

const selectMagicComposerRotation = (settings: {
  readonly magicComposer: {
    readonly modelRotation: ReadonlyArray<{ readonly tier?: string }>;
  };
}) => settings.magicComposer.modelRotation;

type UpdateRule = (change: (rule: LifecycleHookRule) => LifecycleHookRule) => void;

export function LifecycleHooksSettings() {
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  if (!environment || !environmentId) return null;
  return (
    <LifecycleHooksSettingsBody
      environmentId={environmentId}
      connected={environment.connection.phase === "connected"}
    />
  );
}

function LifecycleHooksSettingsBody(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const { environmentId, connected } = props;
  const gt = useGT();
  const setting = useSearchableSetting();
  const hooks = useEnvironmentSettings(environmentId, selectHookSettings);
  const modelRotation = useEnvironmentSettings(environmentId, selectMagicComposerRotation);
  const hasStrongModel = modelRotation.some((entry) => entry.tier === "strong");
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update lifecycle hook settings",
  });
  const runs = useEnvironmentQuery(
    serverEnvironment.lifecycleHookRuns({ environmentId, input: { limit: HOOK_RUNS_PAGE_SIZE } }),
  );
  const [saving, setSaving] = useState(false);
  const rules = lifecycleHookRules(hooks);
  const actions = hookActionsFor(
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment,
  );
  // The patch carries every rule, and the server asks for the operate scope when any rule has an action block.
  const carriesBlock = rules.some(lifecycleHookRuleStartsWork);
  const permitted = canWrite && (!carriesBlock || canOperate);
  // The limit patch carries no rules, so it needs the settings scope alone.
  const limitLocked = !canWrite || saving || !connected;
  const locked = !permitted || saving || !connected;
  // Writing an action block is what asks for the operate scope.
  const editorLocked = locked || !canOperate;

  const save = (patch: {
    readonly rules?: ReadonlyArray<LifecycleHookRule>;
    readonly decisions?: ReadonlyArray<LifecycleHookRule>;
    readonly maxActiveRunsPerThread?: number;
    readonly unified?: LifecycleHookUnifiedSettingsPatch;
  }) => {
    setSaving(true);
    void updateSettings({ environmentId, input: { patch: { lifecycleHooks: patch } } }).finally(
      () => setSaving(false),
    );
  };
  const unified = hooks.unified;
  const unifiedLocked = !canWrite || !canOperate || saving || !connected;
  const unifiedDisableAllowed = !canWrite || saving || !connected;
  // Rules replace as a whole array, so each write starts from the rules as they are now.
  const currentRules = () => {
    const current = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.lifecycleHooks;
    return current === undefined ? rules : lifecycleHookRules(current);
  };
  const updateRule =
    (ruleId: string): UpdateRule =>
    (change) => {
      const current = currentRules();
      const rule = current.find((candidate) => candidate.id === ruleId);
      if (rule !== undefined) save(lifecycleHookRulesPatch(replaceHookRule(current, change(rule))));
    };
  const addRule = () =>
    save(
      lifecycleHookRulesPatch(
        replaceHookRule(currentRules(), newHookRule(randomUUID(), gt`New hook`)),
      ),
    );
  const deleteRule = async (rule: LifecycleHookRule) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Delete the hook rule ${{ name: rule.name }}? Its past runs stay in the list.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    save(lifecycleHookRulesPatch(removeHookRule(currentRules(), rule.id)));
  };

  const activeRuns = countActiveHookRuns(runs.data?.runs ?? []);
  const enabledRules = countHookRulesOn(rules);

  return (
    <div className="grid gap-6">
      <SettingsSection {...setting("lifecycle-hooks-status")}>
        <SettingsRow
          title={gt`What hooks do`}
          description={gt`A hook runs an action at a set moment, usually when an agent finishes its answer: a project script, a few reviewer agents, or a workflow. The result shows in the thread, and can also be sent back to the agent.`}
          status={
            !connected
              ? gt`Reconnect this environment to change hooks.`
              : !canWrite
                ? gt`This connection lacks permission to change hooks.`
                : carriesBlock && !canOperate
                  ? gt`Some rules run scripts, agents or workflows, so changing hooks needs permission to operate threads.`
                  : undefined
          }
        />
        <StudioSettingsRow feature="threads" environmentId={environmentId} />
        <SettingsRow
          title={gt`Rules on`}
          description={gt`On and with an action: ${{ on: enabledRules }} of ${{ total: rules.length }}.`}
        />
        {hooks.flows.length > 0 ? (
          <SettingsRow
            title={gt`Rules made in the Studio`}
            description={gt`${{ count: hooks.flows.length }} more. They start at other moments or take several steps, so they show and change only in the Studio.`}
          />
        ) : null}
        <SettingsRow
          title={gt`Active hook runs`}
          description={
            runs.data === null
              ? (runs.error ?? gt`Loading…`)
              : gt`${{ count: activeRuns }} queued or running right now.`
          }
        />
        <SettingsRow
          title={gt`Max active hook runs per thread`}
          description={gt`Runs over this limit are skipped and listed with the reason, so one busy thread cannot start a pile of reviewers.`}
          control={
            <NumberField
              min={LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.minimum}
              max={LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.maximum}
              step={1}
              format={NO_GROUPING}
              value={hooks.maxActiveRunsPerThread}
              disabled={limitLocked}
              onValueCommitted={(next) => {
                if (typeof next !== "number" || !Number.isFinite(next)) return;
                const clamped = Math.min(
                  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.maximum,
                  Math.max(LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.minimum, Math.round(next)),
                );
                if (clamped !== hooks.maxActiveRunsPerThread) {
                  save({ maxActiveRunsPerThread: clamped });
                }
              }}
            >
              <NumberFieldGroup className="w-24">
                <NumberFieldInput
                  aria-label={gt`Max active hook runs per thread`}
                  onKeyDown={commitNumberFieldOnEnter}
                />
              </NumberFieldGroup>
            </NumberField>
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Unified automation (Magic Composer · Beads · Hooks)`}>
        <SettingsRow
          title={gt`Default hooks on every thread`}
          description={gt`Experimental: a direct merge is not held by the review.`}
          control={
            <Switch
              checked={unified.enabled}
              disabled={unified.enabled ? unifiedDisableAllowed : unifiedLocked}
              onCheckedChange={(enabled) => save({ unified: { enabled } })}
            />
          }
        />
        <SettingsRow
          title={gt`Match or create Bead on thread open`}
          description={gt`Uses Magic Composer to match new threads to an existing Bead (warning on duplicate active work) or open a new Bead once.`}
          control={
            <Switch
              checked={unified.threadOpenedBeadSync}
              disabled={
                !unified.enabled ||
                (unified.threadOpenedBeadSync ? unifiedDisableAllowed : unifiedLocked)
              }
              onCheckedChange={(threadOpenedBeadSync) =>
                save({ unified: { threadOpenedBeadSync } })
              }
            />
          }
        />
        <SettingsRow
          title={gt`Decide next step & sync Beads after run`}
          description={gt`Runs one Decision Engine check after a full turn to continue, integrate, notify, or close Beads (replacing duplicate Bead judge passes).`}
          control={
            <Switch
              checked={unified.runSettledDecision}
              disabled={
                !unified.enabled ||
                (unified.runSettledDecision ? unifiedDisableAllowed : unifiedLocked)
              }
              onCheckedChange={(runSettledDecision) => save({ unified: { runSettledDecision } })}
            />
          }
        />
        <SettingsRow
          title={gt`Strong-model review before main`}
          description={gt`Before the automation asks a thread to merge into main, a Strong model reviews the work. It does not check merges an agent makes on its own during a run.`}
          status={
            unified.enabled &&
            unified.runSettledDecision &&
            unified.verifyBeforeMain &&
            !hasStrongModel
              ? gt`No model is marked Strong in Magic Composer yet. Integration into main will be blocked until you mark at least one model as Strong.`
              : undefined
          }
          control={
            <Switch
              checked={unified.verifyBeforeMain}
              disabled={
                !unified.enabled ||
                !unified.runSettledDecision ||
                (unified.verifyBeforeMain ? unifiedDisableAllowed : unifiedLocked)
              }
              onCheckedChange={(verifyBeforeMain) => save({ unified: { verifyBeforeMain } })}
            />
          }
        />
        <SettingsRow
          title={gt`Filter waiting questions before alerting mobile`}
          description={gt`Checks saved rules and memory when an agent pauses for input, and only marks waiting-owner and notifies your phone when you are genuinely needed.`}
          control={
            <Switch
              checked={unified.filterWaitingNotifications}
              disabled={
                !unified.enabled ||
                (unified.filterWaitingNotifications ? unifiedDisableAllowed : unifiedLocked)
              }
              onCheckedChange={(filterWaitingNotifications) =>
                save({ unified: { filterWaitingNotifications } })
              }
            />
          }
        />
        <SettingsRow
          title={gt`Start unblocked Beads after a merge`}
          description={gt`When a merged branch closes its Bead, starts the Beads it unblocked, once each. Needs Beads set to close on merge.`}
          control={
            <Switch
              checked={unified.chainAfterMerge}
              disabled={
                !unified.enabled ||
                (unified.chainAfterMerge ? unifiedDisableAllowed : unifiedLocked)
              }
              onCheckedChange={(chainAfterMerge) => save({ unified: { chainAfterMerge } })}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        {...setting("lifecycle-hooks-rules")}
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={locked || rules.length >= LIFECYCLE_HOOK_MAX_RULES}
            onClick={addRule}
          >
            <PlusIcon aria-hidden />
            <T>Add rule</T>
          </Button>
        }
      >
        {rules.length === 0 ? (
          <SettingsRow
            title={gt`No rules yet`}
            description={gt`Add a rule to run something whenever an agent finishes.`}
          />
        ) : (
          <SettingsRow
            title={gt`Rules: ${{ count: rules.length }}`}
            description={gt`Each rule is listed below. A rule with its action off does nothing, and keeps its settings.`}
          />
        )}
      </SettingsSection>

      {rules.map((rule) => (
        <RuleEditor
          key={rule.id}
          environmentId={environmentId}
          rule={rule}
          actions={actions}
          locked={locked}
          editorLocked={editorLocked}
          onChange={updateRule(rule.id)}
          onDelete={() => void deleteRule(rule)}
        />
      ))}

      <HookRunsSection
        {...setting("lifecycle-hooks-runs")}
        environmentId={environmentId}
        runs={runs.data?.runs ?? null}
        error={runs.error}
        onCancelled={runs.refresh}
      />
    </div>
  );
}

/** A text field that saves on blur or Enter; an empty value goes back to what is saved. */
function CommitInput(props: {
  readonly value: string;
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly disabled: boolean;
  readonly allowEmpty?: boolean;
  readonly onCommit: (value: string) => void;
}) {
  const { value } = props;
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  const commit = () => {
    const next = draft.trim();
    if (next === "" && props.allowEmpty !== true) {
      setDraft(value);
      return;
    }
    if (next !== value) props.onCommit(next);
  };
  return (
    <Input
      aria-label={props.ariaLabel}
      placeholder={props.placeholder}
      value={draft}
      disabled={props.disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
      }}
    />
  );
}

function CommitTextarea(props: {
  readonly value: string;
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly disabled: boolean;
  readonly maxLength: number;
  readonly allowEmpty?: boolean;
  readonly onCommit: (value: string) => void;
}) {
  const { value } = props;
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  return (
    <Textarea
      aria-label={props.ariaLabel}
      placeholder={props.placeholder}
      rows={4}
      maxLength={props.maxLength}
      className="max-h-64 overflow-y-auto"
      value={draft}
      disabled={props.disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = draft.trim();
        if (next === "" && props.allowEmpty !== true) setDraft(value);
        else if (next !== value) props.onCommit(next);
      }}
    />
  );
}

function RuleEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly actions: ReadonlyArray<LifecycleHookActionType>;
  readonly locked: boolean;
  readonly editorLocked: boolean;
  readonly onChange: UpdateRule;
  readonly onDelete: () => void;
}) {
  const { environmentId, rule, actions, locked, editorLocked, onChange, onDelete } = props;
  const gt = useGT();
  const m = useMessages();
  const actionLabel = useHookActionLabel();
  const outcomeLabel = (outcome: LifecycleHookRunOutcome) => {
    switch (outcome) {
      case "completed":
        return gt({ context: "hook outcome" })`Completed`;
      case "interrupted":
        return gt({ context: "hook outcome" })`Interrupted`;
      case "failed":
        return gt({ context: "hook outcome" })`Failed`;
      case "cancelled":
        return gt({ context: "hook outcome" })`Cancelled`;
    }
  };

  return (
    <SettingsSection
      title={rule.name}
      headerAction={
        <Button
          size="icon-xs"
          variant="ghost-destructive"
          aria-label={gt`Delete rule ${{ name: rule.name }}`}
          disabled={locked}
          onClick={onDelete}
        >
          <Trash2Icon aria-hidden />
        </Button>
      }
    >
      <SettingsRow
        title={gt`Name`}
        control={
          <CommitInput
            value={rule.name}
            ariaLabel={gt`Rule name`}
            disabled={locked}
            onCommit={(name) => onChange((current) => ({ ...current, name }))}
          />
        }
      />
      <SettingsRow
        title={gt`Enabled`}
        control={
          <Switch
            aria-label={gt`Enable rule ${{ name: rule.name }}`}
            checked={rule.enabled}
            disabled={locked}
            onCheckedChange={(checked) =>
              onChange((current) => ({ ...current, enabled: Boolean(checked) }))
            }
          />
        }
      />
      <SettingsRow
        title={gt`Where`}
        description={gt`Which threads the rule watches.`}
        control={
          <ScopePicker
            environmentId={environmentId}
            rule={rule}
            locked={locked}
            onChange={onChange}
          />
        }
      />
      <SettingsRow
        title={gt`When`}
        description={gt`An agent finishes its answer, with one of these outcomes.`}
        control={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {hookOutcomesFor(rule.action).map((outcome) => (
              <label key={outcome} className="flex items-center gap-1.5 text-sm">
                <Checkbox
                  checked={rule.outcomes.includes(outcome)}
                  disabled={locked || rule.action === "decision"}
                  onCheckedChange={() =>
                    onChange((current) => ({
                      ...current,
                      outcomes: toggleHookOutcome(current.outcomes, outcome),
                    }))
                  }
                />
                {outcomeLabel(outcome)}
              </label>
            ))}
          </div>
        }
      />
      <SettingsRow
        title={gt`Also run on subagent and workflow threads`}
        control={
          <Switch
            aria-label={gt`Also run on subagent and workflow threads`}
            checked={rule.includeChildThreads === true}
            disabled={locked}
            onCheckedChange={(checked) =>
              onChange((current) => ({ ...current, includeChildThreads: Boolean(checked) }))
            }
          />
        }
      />
      <SettingsRow
        title={gt`Action`}
        description={
          rule.action === "decision"
            ? m(HOOK_DECISION_DESCRIPTION)
            : gt`Switching keeps the settings of the other actions.`
        }
        control={
          <ToggleGroup
            aria-label={gt`Action of ${{ name: rule.name }}`}
            value={[rule.action]}
            disabled={locked}
            onValueChange={(next) => {
              const action = actions.find((candidate) => candidate === next[0]);
              if (action !== undefined && action !== rule.action) {
                onChange((current) => withHookAction(current, action));
              }
            }}
          >
            {actions.map((action) => (
              <Toggle key={action} value={action} disabled={action === "decision" && editorLocked}>
                {actionLabel(action)}
              </Toggle>
            ))}
          </ToggleGroup>
        }
      />
      {rule.action === "script" ? (
        <ScriptEditor
          environmentId={environmentId}
          rule={rule}
          locked={editorLocked}
          onChange={onChange}
        />
      ) : null}
      {rule.action === "agents" ? (
        <AgentsEditor
          // A saved block replaces the unsaved draft.
          key={rule.agents === undefined ? "draft" : "saved"}
          environmentId={environmentId}
          rule={rule}
          locked={editorLocked}
          onChange={onChange}
        />
      ) : null}
      {rule.action === "workflow" ? (
        <WorkflowEditor
          environmentId={environmentId}
          rule={rule}
          locked={editorLocked}
          onChange={onChange}
        />
      ) : null}
      {rule.action === "decision" ? (
        <DecisionEditor rule={rule} locked={editorLocked} onChange={onChange} />
      ) : null}
      {hookTakesDelivery(rule.action) ? (
        <SettingsRow
          title={gt`Result`}
          control={
            <Select
              value={rule.delivery ?? "notice"}
              disabled={locked}
              onValueChange={(value) => {
                if (value === "notice" || value === "wake") {
                  const delivery: LifecycleHookDelivery = value;
                  onChange((current) => ({ ...current, delivery }));
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`What happens with the result`}>
                <SelectValue>
                  {rule.delivery === "wake"
                    ? gt`Also send it to the agent`
                    : gt`Show it in the thread`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="notice">
                  <T>Show it in the thread</T>
                </SelectItem>
                <SelectItem value="wake">
                  <T>Also send it to the agent</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
    </SettingsSection>
  );
}

function DecisionEditor(props: {
  readonly rule: LifecycleHookRule;
  readonly locked: boolean;
  readonly onChange: UpdateRule;
}) {
  const { rule, locked, onChange } = props;
  const gt = useGT();
  const percent = hookDecisionPercent(rule);
  return (
    <>
      <SettingsRow
        title={gt`What to weigh`}
        description={gt`Optional. For example, which work may be integrated.`}
      >
        <div className="pb-2">
          <CommitTextarea
            value={rule.decision?.guidance ?? ""}
            ariaLabel={gt`What the Decision Engine should weigh`}
            maxLength={LIFECYCLE_HOOK_MAX_GUIDANCE_LENGTH}
            allowEmpty
            disabled={locked}
            onCommit={(text) => onChange((current) => withHookDecisionGuidance(current, text))}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Confidence needed (%)`}
        description={gt`When the engine is less sure than this, it alerts you and starts nothing.`}
        control={
          <NumberField
            min={HOOK_DECISION_CONFIDENCE_PERCENT.minimum}
            max={HOOK_DECISION_CONFIDENCE_PERCENT.maximum}
            step={5}
            format={NO_GROUPING}
            value={percent}
            disabled={locked}
            onValueCommitted={(next) => {
              if (typeof next !== "number" || !Number.isFinite(next)) return;
              if (Math.round(next) !== percent) {
                onChange((current) => withHookDecisionPercent(current, next));
              }
            }}
          >
            <NumberFieldGroup className="w-24">
              <NumberFieldInput
                aria-label={gt`Confidence needed in percent`}
                onKeyDown={commitNumberFieldOnEnter}
              />
            </NumberFieldGroup>
          </NumberField>
        }
      />
    </>
  );
}

function ScopePicker(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly locked: boolean;
  readonly onChange: UpdateRule;
}) {
  const { environmentId, rule, locked, onChange } = props;
  const gt = useGT();
  const environmentProjects = useProjects().filter(
    (project) => project.environmentId === environmentId,
  );
  const selectedProject = hookRuleProject(rule, environmentProjects);
  const projects = environmentProjects.filter(
    (project) => project.archivedAt == null || project === selectedProject,
  );
  const [pickingThread, setPickingThread] = useState(false);
  const scope = rule.scope;
  const selected =
    scope.type === "project"
      ? `project:${selectedProject?.id ?? scope.projectId}`
      : scope.type === "thread" || pickingThread
        ? "thread"
        : "global";
  const setScope = (next: LifecycleHookScope) =>
    onChange((current) => ({ ...current, scope: next }));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        value={selected}
        disabled={locked}
        onValueChange={(value) => {
          if (value === null) return;
          if (value === "global") {
            setPickingThread(false);
            setScope({ type: "global" });
          } else if (value === "thread") {
            setPickingThread(true);
          } else {
            const project = projects.find((candidate) => `project:${candidate.id}` === value);
            if (project === undefined) return;
            setPickingThread(false);
            setScope({ type: "project", projectId: project.id });
          }
        }}
      >
        <SelectTrigger size="sm" aria-label={gt`Where the rule applies`}>
          <SelectValue>
            {selected === "global"
              ? gt`Every project`
              : selected === "thread"
                ? gt`One thread`
                : (selectedProject?.title ?? gt`Unknown project`)}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value="global">
            <T>Every project</T>
          </SelectItem>
          {projects.map((project) => (
            <SelectItem key={project.id} value={`project:${project.id}`}>
              {project.title}
            </SelectItem>
          ))}
          <SelectItem value="thread">
            <T>One thread</T>
          </SelectItem>
        </SelectPopup>
      </Select>
      {selected === "thread" ? (
        <div className="w-64 max-w-full">
          <CommitInput
            value={scope.type === "thread" ? scope.threadId : ""}
            ariaLabel={gt`Thread id`}
            placeholder={gt`Thread id`}
            disabled={locked}
            onCommit={(threadId) => setScope({ type: "thread", threadId: ThreadId.make(threadId) })}
          />
        </div>
      ) : null}
    </div>
  );
}

function ScriptEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly locked: boolean;
  readonly onChange: UpdateRule;
}) {
  const { environmentId, rule, locked, onChange } = props;
  const gt = useGT();
  const scopedProject = hookRuleProject(
    rule,
    useProjects().filter((project) => project.environmentId === environmentId),
  );
  const script = rule.script;
  const scriptId = script?.scriptId ?? "";
  const saveScript = (id: string) =>
    onChange((current) => ({
      ...current,
      script: { ...current.script, scriptId: id },
    }));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const declared =
    settings === null || scopedProject === undefined
      ? []
      : resolveProjectScripts(settings, scopedProject);
  const pickerItems =
    scriptId === "" || declared.some((candidate) => candidate.id === scriptId)
      ? declared
      : [...declared, { id: scriptId, name: scriptId }];

  return (
    <>
      <SettingsRow
        title={gt`Script`}
        description={
          scopedProject === undefined
            ? gt`The id of a script declared in the project of each thread. A thread whose project does not declare it is skipped.`
            : gt`A script declared in this project.`
        }
        control={
          scopedProject === undefined ? (
            <CommitInput
              value={scriptId}
              ariaLabel={gt`Script id`}
              placeholder={gt`Script id`}
              disabled={locked}
              onCommit={saveScript}
            />
          ) : (
            <Select
              value={scriptId === "" ? null : scriptId}
              disabled={locked}
              onValueChange={(value) => {
                if (value !== null && value !== scriptId) saveScript(value);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Script`}>
                <SelectValue>
                  {pickerItems.find((candidate) => candidate.id === scriptId)?.name ??
                    gt`Choose a script`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {pickerItems.length === 0 ? (
                  <SelectItem value="" disabled>
                    <T>This project declares no scripts</T>
                  </SelectItem>
                ) : null}
                {pickerItems.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )
        }
      />
      <SettingsRow
        title={gt`Timeout (seconds)`}
        description={script === undefined ? gt`Pick a script first.` : undefined}
        control={
          <NumberField
            min={LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.minimum}
            max={LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.maximum}
            step={1}
            format={NO_GROUPING}
            value={script?.timeoutSeconds ?? null}
            disabled={locked || script === undefined}
            onValueCommitted={(next) => {
              if (script === undefined) return;
              if (typeof next !== "number" || !Number.isFinite(next)) return;
              const timeoutSeconds = Math.min(
                LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.maximum,
                Math.max(LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.minimum, Math.round(next)),
              );
              if (timeoutSeconds !== script.timeoutSeconds) {
                onChange((current) =>
                  current.script === undefined
                    ? current
                    : { ...current, script: { ...current.script, timeoutSeconds } },
                );
              }
            }}
          >
            <NumberFieldGroup className="w-24">
              <NumberFieldInput
                aria-label={gt`Script timeout in seconds`}
                onKeyDown={commitNumberFieldOnEnter}
              />
            </NumberFieldGroup>
          </NumberField>
        }
      />
    </>
  );
}

function AgentsEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly locked: boolean;
  readonly onChange: UpdateRule;
}) {
  const { environmentId, rule, locked, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const scopedProject = hookRuleProject(
    rule,
    useProjects().filter((project) => project.environmentId === environmentId),
  );
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    scopedProject?.id ?? null,
  );
  // Until a prompt is saved there is no block to store reviewers in, so edits wait here.
  const [draft, setDraft] = useState<LifecycleHookAgentsAction>(EMPTY_AGENTS_DRAFT);
  const agents = rule.agents ?? draft;

  // Changes apply to the saved block as it is now; before a prompt is saved they wait in the draft.
  const apply = (change: (current: LifecycleHookAgentsAction) => LifecycleHookAgentsAction) => {
    if (rule.agents === undefined) {
      const next = change(draft);
      if (next.prompt.trim() === "") setDraft(next);
      else onChange((current) => ({ ...current, agents: next }));
      return;
    }
    onChange((current) => ({ ...current, agents: change(current.agents ?? agents) }));
  };

  return (
    <>
      <SettingsRow
        title={gt`Prompt`}
        description={gt`What each reviewer is asked. It also sees the finished answer it reviews.`}
      >
        <div className="pb-2">
          <CommitTextarea
            value={rule.agents?.prompt ?? ""}
            ariaLabel={gt`Reviewer prompt`}
            placeholder={gt`What should each reviewer check?`}
            maxLength={LIFECYCLE_HOOK_MAX_PROMPT_LENGTH}
            disabled={locked}
            onCommit={(prompt) => apply((current) => ({ ...current, prompt }))}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Reviewers`}
        description={gt`Each reviewer is its own agent thread. A reviewer with no model uses the project default.`}
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={locked || agents.reviewers.length >= LIFECYCLE_HOOK_MAX_REVIEWERS}
            onClick={() =>
              apply((current) => ({ ...current, reviewers: addHookReviewer(current.reviewers) }))
            }
          >
            <PlusIcon aria-hidden />
            <T>Add reviewer</T>
          </Button>
        }
      >
        <div className="grid gap-2 pb-2">
          {agents.reviewers.map((reviewer, index) => (
            <ReviewerRow
              // Reviewers have no id; position is their identity.
              // oxlint-disable-next-line react/no-array-index-key -- reviewers carry no id and rows are only added or removed at the end or by index
              key={index}
              environmentId={environmentId}
              index={index}
              reviewer={reviewer}
              instanceEntries={instanceEntries}
              providers={providers}
              settings={settings}
              locked={locked}
              canRemove={agents.reviewers.length > 1}
              onChange={(next) =>
                apply((current) => ({
                  ...current,
                  reviewers: setHookReviewer(current.reviewers, index, next),
                }))
              }
              onRemove={() =>
                apply((current) => ({
                  ...current,
                  reviewers: removeHookReviewer(current.reviewers, index),
                }))
              }
            />
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Interaction mode`}
        control={
          <Select
            value={agents.interactionMode ?? "default"}
            disabled={locked}
            onValueChange={(value) => {
              if (value === "default" || value === "plan") {
                apply((current) => ({ ...current, interactionMode: value }));
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Reviewer interaction mode`}>
              <SelectValue>
                {agents.interactionMode === "plan"
                  ? gt({ context: "interaction mode" })`Plan`
                  : gt({ context: "interaction mode" })`Default`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="default">
                <T context="interaction mode">Default</T>
              </SelectItem>
              <SelectItem value="plan">
                <T context="interaction mode">Plan</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Permissions`}
        description={gt`A reviewer can only run in the thread's mode or a narrower one.`}
        control={
          <Select
            value={agents.runtimeMode ?? INHERIT_RUNTIME_MODE}
            disabled={locked}
            onValueChange={(value) => {
              if (value === null) return;
              if (value === INHERIT_RUNTIME_MODE) {
                apply((current) => Struct.omit(current, ["runtimeMode"]));
                return;
              }
              const runtimeMode: RuntimeMode | undefined = runtimeModeOptions.find(
                (candidate) => candidate === value,
              );
              if (runtimeMode !== undefined) {
                apply((current) => ({ ...current, runtimeMode }));
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Reviewer permissions`}>
              <SelectValue>
                {agents.runtimeMode === undefined
                  ? gt`Same as the thread`
                  : m(runtimeModeConfig[agents.runtimeMode].label)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={INHERIT_RUNTIME_MODE}>
                <T>Same as the thread</T>
              </SelectItem>
              {runtimeModeOptions.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {m(runtimeModeConfig[mode].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </>
  );
}

function ReviewerRow(props: {
  readonly environmentId: EnvironmentId;
  readonly index: number;
  readonly reviewer: LifecycleHookReviewer;
  readonly instanceEntries: ReturnType<typeof providerInstanceEntriesFor>;
  readonly providers: Parameters<typeof getCustomModelOptionsByInstance>[1];
  readonly settings: Parameters<typeof getCustomModelOptionsByInstance>[0];
  readonly locked: boolean;
  readonly canRemove: boolean;
  readonly onChange: (reviewer: LifecycleHookReviewer) => void;
  readonly onRemove: () => void;
}) {
  const { environmentId, index, reviewer, instanceEntries, locked } = props;
  const gt = useGT();
  const selection = reviewer.modelSelection;
  const firstEnabled = instanceEntries.find((entry) => entry.enabled) ?? instanceEntries[0];
  const shownInstanceId: ProviderInstanceId | undefined =
    selection?.instanceId ?? firstEnabled?.instanceId;
  const shownModel = selection?.model ?? "";
  const entry = instanceEntries.find((candidate) => candidate.instanceId === shownInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    props.settings,
    props.providers,
    shownInstanceId ?? null,
    shownModel,
  );
  const setSelection = (next: ModelSelection) => props.onChange({ modelSelection: next });

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="w-6 shrink-0 text-xs text-muted-foreground">{index + 1}</span>
      {shownInstanceId === undefined ? (
        <span className="text-sm text-muted-foreground">
          <T>Project default</T>
        </span>
      ) : (
        <ProviderModelPicker
          environmentId={environmentId}
          disabled={locked}
          activeInstanceId={shownInstanceId}
          model={shownModel}
          lockedProvider={null}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={modelOptionsByInstance}
          isComposerOwned={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          {...(selection === undefined ? { triggerLabel: gt`Project default` } : {})}
          settingLabel={gt`Model of reviewer ${{ number: index + 1 }}`}
          onInstanceModelChange={(instanceId, model) => {
            if (instanceId === selection?.instanceId && model === selection.model) return;
            setSelection(createModelSelection(instanceId, model));
          }}
        />
      )}
      {selection !== undefined && entry !== undefined ? (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={selection.model}
          modelOptions={selection.options ?? []}
          allowPromptInjectedEffort={false}
          disabled={locked}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) =>
            setSelection(createModelSelection(selection.instanceId, selection.model, options))
          }
        />
      ) : null}
      {selection !== undefined ? (
        <Button size="xs" variant="ghost" disabled={locked} onClick={() => props.onChange({})}>
          <T>Use project default</T>
        </Button>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost-destructive"
        aria-label={gt`Remove reviewer ${{ number: index + 1 }}`}
        disabled={locked || !props.canRemove}
        onClick={props.onRemove}
      >
        <Trash2Icon aria-hidden />
      </Button>
    </div>
  );
}

function WorkflowEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: LifecycleHookRule;
  readonly locked: boolean;
  readonly onChange: UpdateRule;
}) {
  const { environmentId, rule, locked, onChange } = props;
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const registered = live.data?.workflows.map((workflow) => workflow.name) ?? [];
  const name = rule.workflow?.workflow ?? "";
  const save = (workflow: string) =>
    onChange((current) => ({ ...current, workflow: { workflow } }));
  const names = name === "" || registered.includes(name) ? registered : [...registered, name];
  return (
    <SettingsRow
      title={gt`Workflow`}
      description={
        registered.length === 0
          ? gt`The name of a registered workflow.`
          : gt`A registered workflow.`
      }
      control={
        registered.length === 0 ? (
          <CommitInput
            value={name}
            ariaLabel={gt`Workflow name`}
            placeholder={gt`Workflow name`}
            disabled={locked}
            onCommit={save}
          />
        ) : (
          <Select
            value={name === "" ? null : name}
            disabled={locked}
            onValueChange={(value) => {
              if (value !== null && value !== name) save(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Workflow`}>
              <SelectValue>{name === "" ? gt`Choose a workflow` : name}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {names.map((candidate) => (
                <SelectItem key={candidate} value={candidate}>
                  {candidate}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )
      }
    />
  );
}

function HookRunsSection(props: {
  readonly id?: string;
  readonly title?: string;
  readonly environmentId: EnvironmentId;
  readonly runs: ReadonlyArray<LifecycleHookRun> | null;
  readonly error: string | null;
  readonly onCancelled: () => void;
}) {
  const { environmentId, runs, error, onCancelled, ...sectionProps } = props;
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  return (
    <SettingsSection {...sectionProps} title={sectionProps.title ?? gt`Recent hook runs`}>
      {runs === null ? (
        error ? (
          <SettingsRow title={gt`Could not load hook runs`} description={error} />
        ) : (
          <SettingsRow title={gt`Loading hook runs…`} role="status" />
        )
      ) : runs.length === 0 ? (
        <SettingsRow
          title={gt`No hook runs yet`}
          description={gt`A run shows here after a rule fires.`}
        />
      ) : (
        runs.map((run) => (
          <HookRunRow
            key={run.id}
            environmentId={environmentId}
            run={run}
            nowMs={nowMs}
            onCancelled={onCancelled}
          />
        ))
      )}
    </SettingsSection>
  );
}

function HookRunRow(props: {
  readonly environmentId: EnvironmentId;
  readonly run: LifecycleHookRun;
  readonly nowMs: number;
  readonly onCancelled: () => void;
}) {
  const { environmentId, run, nowMs } = props;
  const gt = useGT();
  const m = useMessages();
  const statusLabel = useHookStatusLabel();
  const actionLabel = useHookActionLabel();
  const result = run.result;
  const decision = hookDecisionSummary(run, m);
  const threadParams = buildThreadRouteParams(scopeThreadRef(environmentId, run.threadId));
  const reviewerLabel = (reviewer: LifecycleHookRunReviewer) =>
    [
      reviewer.model ?? gt`Project default`,
      reviewer.status === undefined ? null : reviewerStatusLabel(reviewer.status, gt),
    ]
      .filter((part) => part !== null)
      .join(" · ");

  return (
    <SettingsRow
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="wrap-anywhere">{run.ruleName}</span>
          <Badge variant={hookStatusBadgeVariant(run.status)} size="sm">
            {statusLabel(run.status)}
          </Badge>
        </span>
      }
      description={
        <span className="grid gap-1">
          <span className="flex flex-wrap items-center gap-x-2">
            <span>{actionLabel(lifecycleHookRunAction(run))}</span>
            <HookThreadLink
              environmentId={threadParams.environmentId}
              threadId={threadParams.threadId}
            >
              {gt`Source thread`}
            </HookThreadLink>
            {result?.workflowRunId === undefined ? null : (
              <HookWorkflowRunLink
                environmentId={environmentId}
                workflowRunId={result.workflowRunId}
              />
            )}
          </span>
          {decision === null ? null : <span className="wrap-anywhere">{decision}</span>}
          {run.reason ? <span className="wrap-anywhere">{run.reason}</span> : null}
          {result?.reviewers?.map((reviewer) => (
            <span key={reviewer.threadId} className="grid gap-0.5">
              <span className="flex flex-wrap items-center gap-x-2">
                <HookThreadLink environmentId={environmentId} threadId={reviewer.threadId}>
                  {reviewerLabel(reviewer)}
                </HookThreadLink>
              </span>
              {reviewer.reply ? (
                <ExpandableText label={gt`Reply preview`} text={reviewer.reply} />
              ) : null}
            </span>
          ))}
          {result?.exitCode === undefined && result?.timedOut !== true ? null : (
            <span>
              {result?.timedOut === true
                ? gt`Timed out`
                : result?.exitCode === null
                  ? gt`Stopped without an exit code`
                  : gt`Exit code ${{ code: result?.exitCode }}`}
            </span>
          )}
          {result?.pendingChildren ? (
            <span>{gt`Child threads still running: ${{ count: result.pendingChildren }}`}</span>
          ) : null}
          {result?.output ? <ExpandableText label={gt`Output`} text={result.output} mono /> : null}
        </span>
      }
      control={
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {formatRelativeTimeLabel(run.createdAt, m, nowMs)}
          </span>
          {hookRunIsActive(run.status) ? (
            <HookCancelButton
              environmentId={environmentId}
              hookRunId={run.id}
              onCancelled={props.onCancelled}
            />
          ) : null}
        </div>
      }
    />
  );
}

function reviewerStatusLabel(
  status: "running" | "completed" | "failed" | "stopped",
  gt: ReturnType<typeof useGT>,
) {
  switch (status) {
    case "running":
      return gt({ context: "hook reviewer status" })`running`;
    case "completed":
      return gt({ context: "hook reviewer status" })`completed`;
    case "failed":
      return gt({ context: "hook reviewer status" })`failed`;
    case "stopped":
      return gt({ context: "hook reviewer status" })`stopped`;
  }
}

function ExpandableText(props: {
  readonly label: string;
  readonly text: string;
  readonly mono?: boolean;
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-xs text-muted-foreground hover:text-foreground">
        {props.label}
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <pre
          className={`max-h-64 overflow-auto whitespace-pre-wrap break-words py-1 text-xs select-text ${props.mono === true ? "font-mono" : "font-sans"}`}
        >
          {props.text}
        </pre>
      </CollapsiblePanel>
    </Collapsible>
  );
}
