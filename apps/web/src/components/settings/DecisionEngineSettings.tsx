import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthSettingsWriteScope,
  decisionEngineTestInput,
  isSecretReference,
  type DecisionEngineName,
  type EnvironmentId,
  type SecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type EngineTestState =
  | { readonly kind: "idle" }
  | { readonly kind: "testing" }
  | { readonly kind: "ok"; readonly model: string; readonly ms: number }
  | { readonly kind: "error"; readonly message: string };

function DecisionKeyRow(props: {
  readonly environmentId: EnvironmentId;
  readonly engine: DecisionEngineName;
  readonly label: string;
  readonly savedValue: SettingsSecretValue;
  readonly canWrite: boolean;
  readonly canTest: boolean;
}) {
  const gt = useGT();
  const { environmentId, engine, label, savedValue, canWrite, canTest } = props;
  const secretSources = useSecretSources(environmentId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `save ${engine} decision engine key`,
  });
  const decide = useAtomCommand(serverEnvironment.decideDecisionEngine, {
    label: `test ${engine} decision engine`,
    reportFailure: false,
  });
  const [pending, setPending] = useState<{
    readonly sourceKey: string;
    readonly draft: string | SecretReference;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testState, setTestState] = useState<EngineTestState>({ kind: "idle" });

  const isSaved = isSecretReference(savedValue) || savedValue !== "";
  const sourceKey = JSON.stringify(savedValue);
  const draft =
    pending?.sourceKey === sourceKey
      ? pending.draft
      : isSecretReference(savedValue)
        ? savedValue
        : "";
  const submission = typeof draft === "string" ? draft.trim() : draft;

  const save = async (next: SettingsSecretValue) => {
    setSaving(true);
    const patch = engine === "jev" ? { jevKey: next } : { geminiKey: next };
    const result = await updateSettings({
      environmentId,
      input: { patch: { decisionEngine: patch } },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setPending(null);
      setTestState({ kind: "idle" });
    }
  };

  const runTest = async () => {
    setTestState({ kind: "testing" });
    const result = await decide({
      environmentId,
      input: decisionEngineTestInput(engine),
    });
    if (result._tag === "Success") {
      setTestState({
        kind: "ok",
        model: result.value.model,
        ms: Math.round(result.value.ms),
      });
    } else {
      const squashed = Cause.squash(result.cause);
      setTestState({ kind: "error", message: thrownErrorMessage(squashed) ?? String(squashed) });
    }
  };

  return (
    <form
      className="grid gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (canWrite && submission !== "") void save(submission);
      }}
    >
      <fieldset disabled={saving} className="contents">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-foreground">{label}</span>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!isSaved || !canTest || saving || testState.kind === "testing"}
              onClick={() => void runTest()}
            >
              {testState.kind === "testing" ? <T>Testing…</T> : <T>Test</T>}
            </Button>
            {isSaved ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite || saving}
                onClick={() => void save("")}
              >
                <T>Remove</T>
              </Button>
            ) : null}
            <Button type="submit" size="xs" disabled={!canWrite || submission === "" || saving}>
              <T>Save</T>
            </Button>
          </div>
        </div>
        <SecretSourceInput
          id={`decision-engine-${engine}-key-${environmentId}`}
          size="sm"
          aria-label={label}
          environmentId={environmentId}
          disabled={!canWrite}
          configured={isSaved && !isSecretReference(savedValue)}
          value={draft}
          sources={secretSources}
          onChange={(event) => setPending({ sourceKey, draft: event.target.value })}
          onSecretChange={(secret) => setPending({ sourceKey, draft: secret ?? "" })}
        />
        {testState.kind === "ok" ? (
          <p className="text-xs text-muted-foreground">
            {gt`Works · ${{ model: testState.model }} · ${{ ms: testState.ms }} ms`}
          </p>
        ) : testState.kind === "error" ? (
          <p className="text-xs text-destructive">{testState.message}</p>
        ) : null}
      </fieldset>
    </form>
  );
}

export function DecisionEngineSettings() {
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  if (!environmentId) return null;
  return <DecisionEngineSettingsBody environmentId={environmentId} />;
}

function DecisionEngineSettingsBody(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId, (value) => value.decisionEngine);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canTest = useAtomValue(
    serverEnvironment.decideDecisionEngine.permissionAtom(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update decision engine preference",
  });

  const engineLabel = settings.engine === "jev" ? gt`Jev (Gemini fallback)` : gt`Gemini`;

  return (
    <div className="grid gap-6">
      <SettingsSection id="decision-engine-engine" title={gt`Decision Engine`}>
        <SettingsRow
          title={gt`Primary engine`}
          description={gt`Answers yes/no, multiple-choice, and scored questions for T3 Code features. Jev switches to Gemini when it runs out of quota, if both keys are set.`}
          control={
            <Select
              value={settings.engine}
              disabled={!canWrite}
              onValueChange={(value) => {
                if (value === "jev" || value === "gemini") {
                  void updateSettings({
                    environmentId,
                    input: { patch: { decisionEngine: { engine: value } } },
                  });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Primary engine`} className="w-52">
                <SelectValue>{engineLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="jev">{gt`Jev (Gemini fallback)`}</SelectItem>
                <SelectItem value="gemini">{gt`Gemini`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title={gt`Use for task tracking`}
          description={gt`Marks the tasks a new message is about as in progress, checks agents' "I finished this" claims, and catches duplicate tasks. Sends the message and task text to the engine. When off, tasks wait for your confirmation instead.`}
          control={
            <Switch
              checked={settings.taskTracking}
              disabled={!canWrite}
              aria-label={gt`Use for task tracking`}
              onCheckedChange={(checked) => {
                void updateSettings({
                  environmentId,
                  input: { patch: { decisionEngine: { taskTracking: Boolean(checked) } } },
                });
              }}
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="decision-engine-keys" title={gt`API keys`}>
        <div className="grid gap-5 px-4 py-3">
          <p className="text-xs text-muted-foreground">
            {gt`Stored in this environment's secret store and sent directly to Jev or Gemini.`}
          </p>
          <DecisionKeyRow
            environmentId={environmentId}
            engine="jev"
            label={gt`Jev API key`}
            savedValue={settings.jevKey}
            canWrite={canWrite}
            canTest={canTest}
          />
          <DecisionKeyRow
            environmentId={environmentId}
            engine="gemini"
            label={gt`Gemini API key`}
            savedValue={settings.geminiKey}
            canWrite={canWrite}
            canTest={canTest}
          />
        </div>
      </SettingsSection>
    </div>
  );
}
