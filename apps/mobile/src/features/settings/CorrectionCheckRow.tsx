import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  SPEECH_CORRECTION_THRESHOLDS,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

/** How sure the environment that transcribes must be of a mistake before a model fixes a phrase. */
export function CorrectionCheckRow(props: { readonly environment: EnvironmentPresentation }) {
  const { environmentId, serverConfig } = props.environment;
  const gt = useGT();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "dictation correction check update",
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  if (!serverConfig) return null;

  const threshold = serverConfig.settings.speechCorrectionThreshold;
  const choices: readonly (readonly [number, string])[] = [
    [SPEECH_CORRECTION_THRESHOLDS.always, gt`Fix every phrase`],
    [SPEECH_CORRECTION_THRESHOLDS.doubtful, gt`When a mistake is likely`],
    [SPEECH_CORRECTION_THRESHOLDS.certain, gt`Only a clear mistake`],
  ];
  const locked =
    serverConfig.managedPolicy !== undefined &&
    isManagedSettingPath(serverConfig.managedPolicy, "speechCorrectionThreshold");
  const save = async (speechCorrectionThreshold: number) => {
    setSaving(true);
    const result = await update({
      environmentId,
      input: { patch: { speechCorrectionThreshold } },
    }).finally(() => setSaving(false));
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not save settings`,
      error instanceof Error ? error.message : String(error),
    );
  };

  return (
    <Menu
      title={gt`Check before fixing`}
      actions={choices.map(([value, title]) => ({
        id: String(value),
        title,
        state: value === threshold ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent }) => {
        const next = Number(nativeEvent.event);
        if (next !== threshold) void save(next);
      }}
    >
      <ListRowLayout
        label={gt`Check before fixing`}
        description={gt`How sure the check must be of a mistake before a phrase goes to the model.`}
        disabled={!canWrite || saving || locked}
        accessory={
          <View className="flex-row items-center gap-1">
            <Text className="text-sm text-foreground-muted">
              {choices.find(([value]) => value === threshold)?.[1] ??
                gt`From ${{ percent: Math.round(threshold * 100) }}% likely`}
            </Text>
            <SymbolView name="chevron.down" size={14} />
          </View>
        }
      />
    </Menu>
  );
}
