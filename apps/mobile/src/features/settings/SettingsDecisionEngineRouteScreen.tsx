import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthSettingsWriteScope,
  DEFAULT_DECISION_ENGINE_SETTINGS,
  decisionEngineTestInput,
  isSecretReference,
  type DecisionEngineName,
  type DecisionEngineSettingsPatch,
  type EnvironmentId,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

type EngineTestState =
  | { readonly kind: "idle" }
  | { readonly kind: "testing" }
  | { readonly kind: "ok"; readonly model: string; readonly ms: number }
  | { readonly kind: "error"; readonly message: string };

function MobileDecisionKeyBlock(props: {
  readonly environmentId: EnvironmentId | null;
  readonly engine: DecisionEngineName;
  readonly label: string;
  readonly savedValue: SettingsSecretValue;
  readonly canWrite: boolean;
  readonly canTest: boolean;
  readonly saving: boolean;
  readonly onSave: (value: SettingsSecretValue) => Promise<void>;
}) {
  const gt = useGT();
  const { environmentId, engine, label, savedValue, canWrite, canTest, saving, onSave } = props;
  const decide = useAtomCommand(serverEnvironment.decideDecisionEngine, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [testState, setTestState] = useState<EngineTestState>({ kind: "idle" });

  const isRef = isSecretReference(savedValue);
  const isSaved = isRef || savedValue !== "";
  const trimmed = draft.trim();

  const submit = async () => {
    if (!canWrite || saving || trimmed === "") return;
    await onSave(trimmed);
    setDraft("");
    setTestState({ kind: "idle" });
  };

  const runTest = async () => {
    if (!environmentId || !canTest || !isSaved || testState.kind === "testing") return;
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
    <View className="gap-2.5 px-4 py-3">
      <Text className="text-sm font-medium text-foreground">{label}</Text>
      {isRef ? (
        <Text className="text-xs text-foreground-muted">
          {gt`From a secret provider (edit in web Secrets settings).`}
        </Text>
      ) : (
        <TextInput
          accessibilityLabel={label}
          placeholder={isSaved ? gt`Saved key · enter a new one to replace` : gt`API key`}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          maxLength={4096}
          editable={canWrite && !saving}
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          value={draft}
          onChangeText={setDraft}
          className="rounded-lg bg-input px-3 py-2 text-foreground"
        />
      )}
      <View className="flex-row flex-wrap gap-2">
        {!isRef ? (
          <Button
            label={gt`Save`}
            size="compact"
            tone="primary"
            disabled={!canWrite || saving || trimmed === ""}
            onPress={() => void submit()}
          />
        ) : null}
        {isSaved && !isRef ? (
          <Button
            label={gt`Remove`}
            size="compact"
            tone="secondary"
            disabled={!canWrite || saving}
            onPress={() => {
              setTestState({ kind: "idle" });
              void onSave("");
            }}
          />
        ) : null}
        <Button
          label={testState.kind === "testing" ? gt`Testing…` : gt`Test`}
          size="compact"
          tone="secondary"
          disabled={
            !environmentId || !isSaved || !canTest || saving || testState.kind === "testing"
          }
          onPress={() => void runTest()}
        />
      </View>
      {testState.kind === "ok" ? (
        <Text className="text-xs text-foreground-muted">
          {gt`Works · ${{ model: testState.model }} · ${{ ms: testState.ms }} ms`}
        </Text>
      ) : testState.kind === "error" ? (
        <Text className="text-xs text-danger-foreground">{testState.message}</Text>
      ) : null}
    </View>
  );
}

export function SettingsDecisionEngineRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();

  const displayTargets = resolveMobileSettingsTargets(selectedTargets, null);
  const reference = displayTargets[0] ?? null;
  const environmentId: EnvironmentId | null = reference?.environment.environmentId ?? null;
  const canWriteSettings =
    displayTargets.length > 0 &&
    displayTargets.every((target) => writableEnvironments.has(target.environment.environmentId));
  const canTest = useAtomValue(
    serverEnvironment.decideDecisionEngine.permissionAtom(environmentId),
  );

  const settings = reference?.settings.decisionEngine ?? DEFAULT_DECISION_ENGINE_SETTINGS;
  const [saving, setSaving] = useState(false);

  const savePatch = async (patch: DecisionEngineSettingsPatch) => {
    if (!canWriteSettings || displayTargets.length === 0 || saving) return;
    setSaving(true);
    await writeSettings(
      displayTargets,
      displayTargets.map((target) => ({
        environmentId: target.environment.environmentId,
        patch: { decisionEngine: patch },
      })),
    ).finally(() => setSaving(false));
  };

  return (
    <SettingsScreen title={gt`Decision Engine`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        <SettingsSection
          title={gt`Primary engine`}
          footer={gt`Answers yes/no, multiple-choice, and scored questions for T3 Code features. Jev switches to Gemini when it runs out of quota, if both keys are set.`}
        >
          <ListChoiceRow
            label={gt`Jev (Gemini fallback)`}
            selected={settings.engine === "jev"}
            disabled={!canWriteSettings || saving}
            onPress={() => void savePatch({ engine: "jev" })}
          />
          <ListChoiceRow
            label={gt`Gemini`}
            selected={settings.engine === "gemini"}
            disabled={!canWriteSettings || saving}
            onPress={() => void savePatch({ engine: "gemini" })}
          />
        </SettingsSection>

        <SettingsSection
          title={gt`Tasks`}
          footer={gt`Marks the tasks a new message is about as in progress, checks agents' "I finished this" claims, and catches duplicate tasks. Sends the message and task text to the engine. When off, tasks wait for your confirmation instead.`}
        >
          <SettingsSwitchRow
            label={gt`Use for task tracking`}
            value={settings.taskTracking}
            disabled={!canWriteSettings || saving}
            onValueChange={(enabled) => void savePatch({ taskTracking: enabled })}
          />
        </SettingsSection>

        <SettingsSection
          title={gt`API keys`}
          footer={gt`Stored in this environment's secret store and sent directly to Jev or Gemini.`}
        >
          <MobileDecisionKeyBlock
            environmentId={environmentId}
            engine="jev"
            label={gt`Jev API key`}
            savedValue={settings.jevKey}
            canWrite={canWriteSettings}
            canTest={canTest}
            saving={saving}
            onSave={(jevKey) => savePatch({ jevKey })}
          />
          <MobileDecisionKeyBlock
            environmentId={environmentId}
            engine="gemini"
            label={gt`Gemini API key`}
            savedValue={settings.geminiKey}
            canWrite={canWriteSettings}
            canTest={canTest}
            saving={saving}
            onSave={(geminiKey) => savePatch({ geminiKey })}
          />
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
