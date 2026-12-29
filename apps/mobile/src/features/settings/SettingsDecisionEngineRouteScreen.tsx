import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { savedApiKey } from "@t3tools/contracts/apiKeys";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_DECISION_ENGINE_SETTINGS,
  decisionEngineTestInput,
  type DecisionEngineName,
  type DecisionEngineSettingsPatch,
} from "@t3tools/contracts/decisionEngine";
import {
  isSecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts/settingsSecretValue";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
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
  readonly onSave: (patch: DecisionEngineSettingsPatch) => Promise<void>;
}) {
  const gt = useGT();
  const { environmentId, engine, label, savedValue, canWrite, canTest, saving, onSave } = props;
  const decide = useAtomCommand(serverEnvironment.decideDecisionEngine, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [testState, setTestState] = useState<EngineTestState>({ kind: "idle" });

  const isRef = isSecretReference(savedValue);
  const isSaved = isRef || savedValue !== "";
  const trimmed = draft.trim();
  const save = (key: string) => onSave(engine === "jev" ? { jevKey: key } : { geminiKey: key });

  const submit = async () => {
    if (!canWrite || saving || trimmed === "") return;
    await save(trimmed);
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
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="text-sm font-medium text-foreground">{label}</Text>
        <Text className="text-xs text-foreground-muted">
          {isRef ? gt`Secret provider` : isSaved ? gt`Configured` : gt`Not set`}
        </Text>
      </View>
      <Text className="text-xs text-foreground-muted">
        {engine === "gemini"
          ? gt`Default. Text, images, audio, video, and PDF.`
          : gt`Fast text-only engine. Falls back to Gemini Decision 2 when needed if both keys are set.`}
      </Text>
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
              void save("");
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
  const navigation = useNavigation();

  const displayTargets = resolveMobileSettingsTargets(selectedTargets, null);
  const reference = displayTargets[0] ?? null;
  const environmentId: EnvironmentId | null = reference?.environment.environmentId ?? null;
  const canWriteSettings =
    displayTargets.length === 1 &&
    displayTargets.length > 0 &&
    displayTargets.every((target) => writableEnvironments.has(target.environment.environmentId));
  const canTest = useAtomValue(
    serverEnvironment.decideDecisionEngine.permissionAtom(environmentId),
  );

  const settings = reference?.settings.decisionEngine ?? DEFAULT_DECISION_ENGINE_SETTINGS;
  const [saving, setSaving] = useState(false);
  const [activeTest, setActiveTest] = useState<EngineTestState>({ kind: "idle" });
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [activeTestEnvironment, setActiveTestEnvironment] = useState<EnvironmentId | null>(null);
  const decide = useAtomCommand(serverEnvironment.decideDecisionEngine, { reportFailure: false });
  const hasPrimaryKey =
    settings.engine === "gemini"
      ? isSecretReference(settings.geminiKey) || settings.geminiKey !== ""
      : isSecretReference(settings.jevKey) || settings.jevKey !== "";

  const savePatch = async (patch: DecisionEngineSettingsPatch) => {
    if (!canWriteSettings || displayTargets.length !== 1 || saving) return;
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
        {displayTargets.length > 1 ? (
          <View className="rounded-xl border border-border-subtle bg-surface px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Pick one environment from the environment filter to view or edit Decision Engine keys and settings.`}</Text>
          </View>
        ) : null}
        {displayTargets.length === 1 ? (
          <View className="flex-row flex-wrap items-center gap-3 rounded-xl border border-border-subtle px-4 py-3">
            <Text className="text-sm text-foreground">
              {hasPrimaryKey
                ? settings.engine === "gemini"
                  ? gt`Ready · Gemini Decision 2`
                  : gt`Ready · Jev`
                : settings.engine === "gemini"
                  ? gt`Needs Gemini API key`
                  : gt`Needs Jev API key`}
            </Text>
            <Button
              label={activeTest.kind === "testing" ? gt`Testing…` : gt`Test as used`}
              size="compact"
              tone="secondary"
              disabled={!hasPrimaryKey || !canTest || activeTest.kind === "testing"}
              onPress={() => {
                if (!environmentId) return;
                setActiveTestEnvironment(environmentId);
                setActiveTest({ kind: "testing" });
                void decide({
                  environmentId,
                  input: decisionEngineTestInput(settings.engine),
                }).then((result) => {
                  if (result._tag === "Success")
                    setActiveTest({
                      kind: "ok",
                      model: result.value.model,
                      ms: Math.round(result.value.ms),
                    });
                  else {
                    const cause = Cause.squash(result.cause);
                    setActiveTest({
                      kind: "error",
                      message: thrownErrorMessage(cause) ?? String(cause),
                    });
                  }
                });
              }}
            />
            {activeTestEnvironment === environmentId && activeTest.kind === "ok" ? (
              <Text className="text-xs text-foreground-muted">{gt`Works · ${{ model: activeTest.model }} · ${{ ms: activeTest.ms }} ms`}</Text>
            ) : activeTestEnvironment === environmentId && activeTest.kind === "error" ? (
              <Text className="text-xs text-danger-foreground">{activeTest.message}</Text>
            ) : null}
          </View>
        ) : null}
        <SettingsSection title={gt`Limits`}>
          <ListActionRow
            label={limitsOpen ? gt`Hide limits` : gt`Show limits`}
            onPress={() => setLimitsOpen(!limitsOpen)}
          />
          {limitsOpen ? (
            <View className="gap-1 px-4 py-3">
              <Text className="text-xs text-foreground-muted">{gt`Gemini Decision 2: 1,000,000 chars · 1,000 questions · 255 options · 32 media blocks`}</Text>
              <Text className="text-xs text-foreground-muted">{gt`Jev: 100,000 chars · 64 questions · 100 options · Text only`}</Text>
            </View>
          ) : null}
        </SettingsSection>
        <SettingsSection
          title={gt`Primary engine`}
          footer={gt`Answers yes/no, multiple-choice, and scored questions for T3 Code features. Gemini uses Gemini Decision 2, including images, audio, video, and PDFs. Jev switches to Gemini Decision 2 when it runs out of quota or the request needs those features, if both keys are set.`}
        >
          <ListChoiceRow
            label={gt`Gemini Decision 2 (Default)`}
            selected={settings.engine === "gemini"}
            disabled={!canWriteSettings || saving}
            onPress={() => void savePatch({ engine: "gemini" })}
          />
          <ListChoiceRow
            label={gt`Jev (Gemini Decision 2 fallback)`}
            selected={settings.engine === "jev"}
            disabled={!canWriteSettings || saving}
            onPress={() => void savePatch({ engine: "jev" })}
          />
        </SettingsSection>
        {displayTargets.length === 1 ? (
          <SettingsSection title={gt`Used by`}>
            <ListActionRow
              label={gt`Magic Composer`}
              detail={
                reference?.settings.magicComposer.enabled ||
                reference?.settings.magicComposer.newThreadEnabled
                  ? gt`Active`
                  : gt`Off`
              }
              onPress={() => navigation.navigate("SettingsMagicComposer")}
            />
            <ListActionRow
              label={gt`Beads Turn Judge`}
              detail={reference?.settings.beads.enabled ? gt`Active` : gt`Off`}
              onPress={() => navigation.navigate("SettingsBeads")}
            />
            <ListActionRow
              label={gt`Stall watchdog`}
              detail={
                Object.values(reference?.settings.stallWatchdog.triggers ?? {}).some(Boolean)
                  ? gt`Active`
                  : gt`Off`
              }
              onPress={() => navigation.navigate("SettingsStallWatchdog")}
            />
            <ListActionRow
              label={gt`Dictation cleanup`}
              detail={gt`Available`}
              onPress={() => navigation.navigate("SettingsVoice")}
            />
            <ListActionRow
              label={gt`Live voice calls`}
              detail={
                reference && savedApiKey(reference.settings, { service: "gemini" }) !== ""
                  ? gt`Active`
                  : gt`Off`
              }
              onPress={() => navigation.navigate("SettingsGeminiLive")}
            />
            <View className="flex-row items-center justify-between gap-3 px-4 py-3">
              <Text className="text-sm text-foreground">{gt`t3_decide agent tool`}</Text>
              <Text className="text-xs text-foreground-muted">
                {hasPrimaryKey ? gt`Available` : gt`Needs primary engine key`}
              </Text>
            </View>
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={gt`API keys`}
          footer={gt`Stored in this environment's secret store and sent directly to Jev or Gemini.`}
        >
          <MobileDecisionKeyBlock
            key={`${environmentId}-gemini`}
            environmentId={environmentId}
            engine="gemini"
            label={gt`Gemini Decision 2 API key`}
            savedValue={settings.geminiKey}
            canWrite={canWriteSettings}
            canTest={canTest}
            saving={saving}
            onSave={savePatch}
          />
          <MobileDecisionKeyBlock
            key={`${environmentId}-jev`}
            environmentId={environmentId}
            engine="jev"
            label={gt`Jev API key`}
            savedValue={settings.jevKey}
            canWrite={canWriteSettings}
            canTest={canTest}
            saving={saving}
            onSave={savePatch}
          />
          <ListActionRow
            label={gt`All API keys`}
            onPress={() => navigation.navigate("SettingsApiKeys")}
          />
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
