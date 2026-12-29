import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  decisionEngineTestInput,
  type DecisionEngineName,
} from "@t3tools/contracts/decisionEngine";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import {
  isSecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts/settingsSecretValue";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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
          <span className="text-xs text-muted-foreground">
            {isSecretReference(savedValue)
              ? gt`Secret provider`
              : isSaved
                ? gt`Configured`
                : gt`Not set`}
          </span>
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
        <p className="text-xs text-muted-foreground">
          {engine === "gemini"
            ? gt`Default. Text, images, audio, video, and PDF.`
            : gt`Fast text-only engine. Falls back to Gemini Decision 2 on quota exhaustion or multimodal/large requests when both keys are set.`}
        </p>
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
  const allSettings = useEnvironmentSettings(environmentId, (value) => value);
  const settings = allSettings.decisionEngine;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canTest = useAtomValue(
    serverEnvironment.decideDecisionEngine.permissionAtom(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update decision engine preference",
  });
  const decide = useAtomCommand(serverEnvironment.decideDecisionEngine, { reportFailure: false });
  const [testState, setTestState] = useState<EngineTestState>({ kind: "idle" });
  const navigate = useNavigate();
  const configured = (key: SettingsSecretValue) => isSecretReference(key) || key !== "";
  const ready =
    settings.engine === "gemini" ? configured(settings.geminiKey) : configured(settings.jevKey);
  const readiness = ready
    ? settings.engine === "gemini"
      ? gt`Ready · Gemini Decision 2`
      : gt`Ready · Jev`
    : settings.engine === "gemini"
      ? gt`Needs Gemini API key`
      : gt`Needs Jev API key`;
  const testActive = async () => {
    setTestState({ kind: "testing" });
    const result = await decide({ environmentId, input: decisionEngineTestInput(settings.engine) });
    if (result._tag === "Success")
      setTestState({ kind: "ok", model: result.value.model, ms: Math.round(result.value.ms) });
    else {
      const cause = Cause.squash(result.cause);
      setTestState({ kind: "error", message: thrownErrorMessage(cause) ?? String(cause) });
    }
  };

  const engineLabel =
    settings.engine === "jev" ? gt`Jev (Gemini Decision 2 fallback)` : gt`Gemini Decision 2`;

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-4 py-3">
        <span className="text-sm font-medium">{readiness}</span>
        <Button
          size="xs"
          variant="outline"
          disabled={!ready || !canTest || testState.kind === "testing"}
          onClick={() => void testActive()}
        >
          {testState.kind === "testing" ? <T>Testing…</T> : <T>Test as used</T>}
        </Button>
        {testState.kind === "ok" ? (
          <span className="text-xs text-muted-foreground">{gt`Works · ${{ model: testState.model }} · ${{ ms: testState.ms }} ms`}</span>
        ) : testState.kind === "error" ? (
          <span className="text-xs text-destructive">{testState.message}</span>
        ) : null}
      </div>
      <SettingsSection id="decision-engine-engine" title={gt`Decision Engine`}>
        <SettingsRow
          title={gt`Primary engine`}
          description={gt`Answers yes/no, multiple-choice, and scored questions for T3 Code features. Gemini uses Gemini Decision 2, including images, audio, video, and PDFs. Jev switches to Gemini Decision 2 when it runs out of quota or the request needs those features, if both keys are set.`}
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
              <SelectTrigger size="sm" aria-label={gt`Primary engine`} className="w-72">
                <SelectValue>{engineLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="gemini">{gt`Gemini Decision 2 (Default)`}</SelectItem>
                <SelectItem value="jev">{gt`Jev (Gemini Decision 2 fallback)`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="decision-engine-keys"
        title={gt`API keys`}
        headerAction={
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void navigate({ to: "/settings/api-keys" })}
          >
            {gt`All API keys`}
          </Button>
        }
      >
        <div className="grid gap-5 px-4 py-3">
          <p className="text-xs text-muted-foreground">
            {gt`Stored in this environment's secret store and sent directly to Jev or Gemini.`}
          </p>
          <DecisionKeyRow
            environmentId={environmentId}
            engine="gemini"
            label={gt`Gemini Decision 2 API key`}
            savedValue={settings.geminiKey}
            canWrite={canWrite}
            canTest={canTest}
          />
          <DecisionKeyRow
            environmentId={environmentId}
            engine="jev"
            label={gt`Jev API key`}
            savedValue={settings.jevKey}
            canWrite={canWrite}
            canTest={canTest}
          />
        </div>
      </SettingsSection>
      <SettingsSection id="decision-engine-used-by" title={gt`Used by`}>
        {(
          [
            [
              gt`Magic Composer`,
              Boolean(
                allSettings.magicComposer.enabled || allSettings.magicComposer.newThreadEnabled,
              ),
              "/settings/magic-composer",
            ],
            [gt`Beads Turn Judge`, Boolean(allSettings.beads.enabled), "/settings/beads"],
            [
              gt`Stall watchdog`,
              Object.values(allSettings.stallWatchdog.triggers).some(Boolean),
              "/settings/stall-watchdog",
            ],
            [gt`Dictation cleanup`, true, "/settings/voice"],
            [gt`Live voice calls`, configured(settings.geminiKey), "/settings/gemini-live"],
            [gt`t3_decide agent tool`, ready, null],
          ] as const
        ).map(([label, active, path]) => (
          <SettingsRow
            key={String(label)}
            title={label}
            description={active ? gt`Active` : gt`Off`}
            control={
              path ? (
                <Button size="xs" variant="outline" onClick={() => void navigate({ to: path })}>
                  <T>Settings</T>
                </Button>
              ) : null
            }
          />
        ))}
      </SettingsSection>
      <details className="rounded-lg border border-border px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium">{gt`Limits`}</summary>
        <p className="mt-3 text-xs text-muted-foreground">{gt`Gemini Decision 2: 1,000,000 chars · 1,000 questions · 255 options · 32 media blocks`}</p>
        <p className="mt-1 text-xs text-muted-foreground">{gt`Jev: 100,000 chars · 64 questions · 100 options · Text only`}</p>
      </details>
    </div>
  );
}
