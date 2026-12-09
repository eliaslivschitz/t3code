import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  ThreadId,
  type EnvironmentId,
  type MagicComposerAssessResult,
  type MagicComposerSettings,
  type MagicComposerSplitMode,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

const CONFIDENCE_PERCENT_OPTIONS = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95] as const;

function formatLatencyMs(latencyMs: number): string {
  return ` · ${Math.round(latencyMs)} ms`;
}

function formatErrorMessage(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

export function SettingsMagicComposerRouteScreen() {
  const gt = useGT();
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

  const mc: MagicComposerSettings =
    reference?.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer;

  const [panel, setPanel] = useState<"splitMode" | "minConfidence" | null>(null);
  const [saving, setSaving] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState(mc.instructions);
  const [prevInstructions, setPrevInstructions] = useState(mc.instructions);
  if (prevInstructions !== mc.instructions) {
    setPrevInstructions(mc.instructions);
    setInstructionsDraft(mc.instructions);
  }

  const [testPrompt, setTestPrompt] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<MagicComposerAssessResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const canAssess = useAtomValue(magicComposerEnvironment.assess.permissionAtom(environmentId));
  const runAssess = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });

  const saveMcPatch = async (patch: Partial<MagicComposerSettings>) => {
    if (!canWriteSettings || displayTargets.length === 0 || saving) return;
    setSaving(true);
    try {
      await writeSettings(
        displayTargets,
        displayTargets.map((target) => ({
          environmentId: target.environment.environmentId,
          patch: { magicComposer: patch },
        })),
      );
    } finally {
      setSaving(false);
    }
  };

  const runTryIt = async () => {
    const trimmed = testPrompt.trim();
    if (!environmentId || trimmed.length === 0 || testBusy || !canAssess) return;
    setTestBusy(true);
    setTestError(null);
    try {
      const outcome = await runAssess({
        environmentId,
        input: {
          text: trimmed,
          target: { kind: "existing", threadId: ThreadId.make("dry-run") },
          dryRun: true,
        },
      });
      if (outcome._tag === "Success") {
        setTestResult(outcome.value);
      } else {
        setTestResult(null);
        setTestError(formatErrorMessage(outcome.cause));
      }
    } finally {
      setTestBusy(false);
    }
  };

  const splitModeLabel = (mode: MagicComposerSplitMode) =>
    mode === "confirm" ? gt`Ask to confirm` : gt`Off (never split)`;

  const instructionsDirty = instructionsDraft !== mc.instructions;

  return (
    <SettingsScreen title={gt`Magic Composer`} menus={[environmentMenu]}>
      <ScrollView contentContainerClassName="gap-4 pb-8">
        <SettingsSection
          title={gt`Magic Composer`}
          footer={gt`Checks a message for separate topics before it goes to an existing thread. On a new draft it can suggest a project and a model.`}
        >
          <SettingsSwitchRow
            label={gt`Pre-send split check`}
            value={mc.enabled}
            disabled={!canWriteSettings || saving}
            onValueChange={(enabled) => void saveMcPatch({ enabled })}
          />
          <SettingsSwitchRow
            label={gt`New-thread live fill`}
            value={mc.newThreadEnabled}
            disabled={!canWriteSettings || saving}
            onValueChange={(newThreadEnabled) => void saveMcPatch({ newThreadEnabled })}
          />
          <ListRow
            label={gt`Split behavior`}
            detail={splitModeLabel(mc.splitMode)}
            disabled={!canWriteSettings || saving}
            onPress={() => setPanel("splitMode")}
          />
          <ListRow
            label={gt`Minimum confidence`}
            detail={`${Math.round(mc.minConfidence * 100)}%`}
            disabled={!canWriteSettings || saving}
            onPress={() => setPanel("minConfidence")}
          />
        </SettingsSection>

        <SettingsSection title={gt`Routing instructions`}>
          <View className="gap-2 px-4 py-3">
            <AppTextInput
              multiline
              numberOfLines={4}
              maxLength={MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}
              value={instructionsDraft}
              onChangeText={setInstructionsDraft}
              placeholder={gt`Optional guidance for the Decision Engine…`}
              className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <View className="flex-row items-center justify-between">
              <Text className="text-2xs text-foreground-muted">
                {`${instructionsDraft.length} / ${MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS}`}
              </Text>
              <View className="flex-row items-center gap-2">
                {instructionsDirty ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Revert`}
                    onPress={() => setInstructionsDraft(mc.instructions)}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="primary"
                  label={gt`Save`}
                  disabled={!instructionsDirty || !canWriteSettings || saving}
                  onPress={() => void saveMcPatch({ instructions: instructionsDraft })}
                />
              </View>
            </View>
          </View>
        </SettingsSection>

        <SettingsSection title={gt`Try it`}>
          <View className="gap-2.5 px-4 py-3">
            <AppTextInput
              multiline
              numberOfLines={3}
              textAlignVertical="top"
              value={testPrompt}
              onChangeText={setTestPrompt}
              placeholder={gt`Paste a multi-topic prompt to preview how Magic Composer evaluates it…`}
              className="min-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <View className="flex-row items-center justify-between gap-2">
              <Text className="flex-1 text-2xs text-foreground-muted">
                {gt`This preview never creates a thread or sends a message.`}
              </Text>
              <Button
                size="compact"
                tone="primary"
                label={testBusy ? gt`Checking…` : gt`Preview`}
                disabled={
                  testBusy || testPrompt.trim().length === 0 || environmentId === null || !canAssess
                }
                onPress={() => void runTryIt()}
              />
            </View>
            {testError ? <Text className="text-xs text-destructive">{testError}</Text> : null}
            {testResult ? (
              <View className="gap-1.5 rounded-xl border border-border-subtle bg-screen px-3 py-2.5">
                <Text className="text-xs font-t3-medium text-foreground">
                  {testResult.outcome === "propose"
                    ? gt`Would propose a split (${{ count: testResult.segments.length }} topics)`
                    : gt`Would send as-is`}
                </Text>
                <Text className="text-2xs text-foreground-muted">
                  {testResult.confidence !== undefined
                    ? `${Math.round(testResult.confidence * 100)}%`
                    : testResult.reason === "not_configured"
                      ? gt`Set a Decision Engine key in Settings → Decision Engine.`
                      : (testResult.reason ?? "")}
                  {formatLatencyMs(testResult.latencyMs)}
                  {testResult.engine ? ` · ${testResult.engine}` : ""}
                </Text>
                {testResult.segments.map((segment) => (
                  <Text key={segment.id} className="text-xs text-foreground-muted">
                    {`• ${segment.title}`}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        </SettingsSection>
      </ScrollView>

      {panel !== null ? (
        <Sheet
          title={panel === "splitMode" ? gt`Split behavior` : gt`Minimum confidence`}
          onClose={() => setPanel(null)}
        >
          {panel === "splitMode" ? (
            <>
              <ListChoiceRow
                label={splitModeLabel("confirm")}
                selected={mc.splitMode === "confirm"}
                onPress={() => {
                  void saveMcPatch({ splitMode: "confirm" });
                  setPanel(null);
                }}
              />
              <ListChoiceRow
                label={splitModeLabel("off")}
                selected={mc.splitMode === "off"}
                onPress={() => {
                  void saveMcPatch({ splitMode: "off" });
                  setPanel(null);
                }}
              />
            </>
          ) : (
            CONFIDENCE_PERCENT_OPTIONS.map((pct) => (
              <ListChoiceRow
                key={pct}
                label={`${pct}%`}
                selected={Math.round(mc.minConfidence * 100) === pct}
                onPress={() => {
                  void saveMcPatch({ minConfidence: pct / 100 });
                  setPanel(null);
                }}
              />
            ))
          )}
        </Sheet>
      ) : null}
    </SettingsScreen>
  );
}
