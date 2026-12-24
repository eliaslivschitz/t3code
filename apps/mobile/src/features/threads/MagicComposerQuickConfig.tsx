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
import { appAtomRegistry } from "../../state/atom-registry";
import { magicComposerSync } from "../../state/magicComposerSync";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasStudio, openStudioAt } from "../studio/openStudio";

/** The user's quick defaults inside the composer's wand long-press panel. */
export function MagicComposerQuickConfig(props: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettings;
  readonly onOpenCanvas: () => void;
}) {
  const gt = useGT();
  const { environmentId, mc } = props;
  const canUpdate = useAtomValue(magicComposerSync.machinesAtom).some(
    (machine) => machine.environmentId === environmentId,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const stages = mc.pipeline ?? ["engine"];
  const allowed = mc.allowedDestinations;
  const save = (patch: MagicComposerSettingsPatch) => {
    if (!canUpdate) return;
    for (const target of magicComposerSync.saveTargets(appAtomRegistry, environmentId)) {
      void updateSettings({ environmentId: target, input: { patch: { magicComposer: patch } } });
    }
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
        return gt`Verify pass`;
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

  const activeDestinations =
    allowed === undefined
      ? gt`All destinations`
      : allowed.length === 0
        ? gt`No destinations`
        : MAGIC_COMPOSER_DESTINATION_KINDS.filter((kind) => allowed.includes(kind))
            .map(destinationLabel)
            .join(", ");
  const agentModelMissing = mc.agentModelSelection == null;

  return (
    <View className="mb-2.5 gap-2 border-b border-border-subtle pb-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text numberOfLines={1} className="flex-1 text-2xs font-t3-medium text-foreground-muted">
          {gt`Magic Composer · Defaults`}
        </Text>
        {hasStudio() ? (
          <Button
            size="compact"
            tone="text"
            label={gt`Open studio`}
            onPress={() => openStudioAt({ feature: "magic", env: environmentId })}
          />
        ) : null}
        <Button
          size="compact"
          tone="text"
          label={gt`All settings →`}
          onPress={props.onOpenCanvas}
        />
      </View>

      {mc.flow === undefined ? (
        <>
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
                disabled={
                  !canUpdate || (agentModelMissing && new Set<string>(preset.stages).has("agent"))
                }
                onPress={() => save({ pipeline: [...preset.stages] })}
              />
            ))}
          </ScrollView>
          {agentModelMissing ? (
            <Text className="text-2xs text-foreground-muted">{gt`Set agent model in Settings`}</Text>
          ) : null}

          <Button
            size="compact"
            tone={mc.requireConfirmation === true ? "primary" : "secondary"}
            label={
              mc.requireConfirmation === true ? gt`Always confirm: On` : gt`Always confirm: Off`
            }
            disabled={!canUpdate}
            onPress={() => save({ requireConfirmation: mc.requireConfirmation !== true })}
          />
        </>
      ) : null}
      <Text className="text-2xs text-foreground-muted">
        {mc.flow === undefined
          ? gt`Destinations: ${{ destinations: activeDestinations }} · Runs on its own above ${{ percent: Math.round(mc.autoConfidence * 100) }}%`
          : gt`Destinations: ${{ destinations: activeDestinations }} · Your messages go the way you drew in the studio`}
      </Text>
    </View>
  );
}
