import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  MagicComposerSettings,
  MagicComposerSettingsPatch,
} from "@t3tools/contracts";
import {
  isSameMagicPipeline,
  MAGIC_COMPOSER_DESTINATION_KINDS,
  MAGIC_COMPOSER_PIPELINE_PRESETS,
  type MagicComposerDestinationKind,
  type MagicComposerPipelinePresetId,
} from "@t3tools/shared/magicComposer";
import { useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Compact quick-config controls inside the composer's wand long-press panel. */
export function MagicComposerQuickConfig(props: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettings;
  readonly onOpenCanvas: () => void;
}) {
  const gt = useGT();
  const { environmentId, mc } = props;
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const stages = mc.pipeline ?? ["engine"];
  const allowed = mc.allowedDestinations;
  const save = (patch: MagicComposerSettingsPatch) => {
    if (!canUpdate) return;
    void updateSettings({ environmentId, input: { patch: { magicComposer: patch } } });
  };

  const presetLabel = (id: MagicComposerPipelinePresetId) => {
    switch (id) {
      case "basic":
        return gt`Basic`;
      case "engine-agent":
        return gt`Engine → Agent`;
      case "agent-engine":
        return gt`Agent → Engine`;
      case "loop-verify":
        return gt`Loop`;
    }
  };

  const destinationLabel = (kind: MagicComposerDestinationKind) => {
    switch (kind) {
      case "here":
        return gt`Here`;
      case "thread":
        return gt`Thread`;
      case "sideChat":
        return gt`Side chat`;
      case "fork":
        return gt`Fork`;
      case "new":
        return gt`New`;
    }
  };

  const toggleDestination = (kind: MagicComposerDestinationKind) => {
    const current = allowed ?? MAGIC_COMPOSER_DESTINATION_KINDS;
    const checked = !current.includes(kind);
    const next = checked
      ? MAGIC_COMPOSER_DESTINATION_KINDS.filter(
          (candidate) => candidate === kind || current.includes(candidate),
        )
      : current.filter((candidate) => candidate !== kind);
    save({ allowedDestinations: next });
  };

  const flowLabel = stages.map((stage) => (stage === "agent" ? gt`Agent` : gt`Engine`)).join(" → ");

  return (
    <View className="mb-2.5 gap-2 border-b border-border-subtle pb-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text numberOfLines={1} className="flex-1 text-2xs font-t3-medium text-foreground-muted">
          {`${gt`Pipeline`}: ${flowLabel} → ${gt`Gate`}`}
        </Text>
        <Button size="compact" tone="text" label={gt`Edit canvas`} onPress={props.onOpenCanvas} />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 6 }}
      >
        {MAGIC_COMPOSER_PIPELINE_PRESETS.map((preset) => (
          <Button
            key={preset.id}
            size="compact"
            tone={isSameMagicPipeline(stages, preset.stages) ? "primary" : "secondary"}
            label={presetLabel(preset.id)}
            disabled={!canUpdate}
            onPress={() => save({ pipeline: [...preset.stages] })}
          />
        ))}
      </ScrollView>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 6 }}
      >
        {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => {
          const enabled = allowed === undefined || allowed.includes(kind);
          return (
            <Button
              key={kind}
              size="compact"
              tone={enabled ? "primary" : "text"}
              label={destinationLabel(kind)}
              disabled={!canUpdate}
              onPress={() => toggleDestination(kind)}
            />
          );
        })}
      </ScrollView>

      <View className="flex-row flex-wrap items-center gap-1.5">
        <Button
          size="compact"
          tone={mc.requireConfirmation === true ? "primary" : "secondary"}
          label={mc.requireConfirmation === true ? gt`Confirm: On` : gt`Confirm: Auto`}
          disabled={!canUpdate}
          onPress={() => save({ requireConfirmation: mc.requireConfirmation !== true })}
        />
        <Button
          size="compact"
          tone={mc.onNoDecision === "hold" ? "primary" : "secondary"}
          label={mc.onNoDecision === "hold" ? gt`No decision: Hold` : gt`No decision: Continue`}
          disabled={!canUpdate}
          onPress={() => save({ onNoDecision: mc.onNoDecision === "hold" ? "continue" : "hold" })}
        />
      </View>
    </View>
  );
}
