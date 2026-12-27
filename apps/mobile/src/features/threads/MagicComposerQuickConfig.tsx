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

import {
  PopupChoiceRow,
  PopupDivider,
  PopupRow,
  PopupSectionLabel,
  VoiceButtonPopup,
  type VoicePopupAnchor,
} from "../voice-input/VoiceButtonPopup";
import { appAtomRegistry } from "../../state/atom-registry";
import { magicComposerSync } from "../../state/magicComposerSync";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasStudio, openStudioAt } from "../studio/openStudio";

/** The user's quick defaults inside the composer's wand long-press panel. */
export function MagicComposerQuickConfig(props: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettings;
  readonly anchor: VoicePopupAnchor;
  readonly onClose: () => void;
  readonly onDetails: () => void;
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

  const act = (run: () => void) => {
    props.onClose();
    run();
  };
  return (
    <VoiceButtonPopup
      anchor={props.anchor}
      title={gt`Magic Composer`}
      onClose={props.onClose}
      renderMain={({ openMore }) => (
        <>
          {mc.flow !== undefined ? (
            <PopupRow
              label={gt`Your messages go the way you drew in the studio`}
              description={gt`Manage your custom pipeline in Settings`}
              icon="checkmark"
              onPress={() => act(props.onOpenCanvas)}
            />
          ) : null}
          <PopupSectionLabel>{gt`Magic Composer · Defaults`}</PopupSectionLabel>
          {MAGIC_COMPOSER_PIPELINE_PRESETS.map((preset) => {
            const needsModel = agentModelMissing && new Set<string>(preset.stages).has("agent");
            return (
              <PopupChoiceRow
                key={preset.id}
                label={presetLabel(preset.id)}
                selected={mc.flow === undefined && isSameMagicPipeline(stages, preset.stages)}
                description={needsModel ? gt`Set agent model in Settings` : undefined}
                disabled={!canUpdate || needsModel || mc.flow !== undefined}
                onPress={() => act(() => save({ pipeline: [...preset.stages] }))}
              />
            );
          })}
          <PopupDivider />
          <PopupRow label={gt`More options`} onPress={openMore} />
        </>
      )}
      renderMore={() => (
        <>
          {mc.flow === undefined ? (
            <PopupRow
              label={
                mc.requireConfirmation === true ? gt`Always confirm: On` : gt`Always confirm: Off`
              }
              disabled={!canUpdate}
              onPress={() => save({ requireConfirmation: mc.requireConfirmation !== true })}
            />
          ) : null}
          <PopupRow
            label={gt`Magic Composer details`}
            description={gt`Destinations: ${{ destinations: activeDestinations }}`}
            onPress={() => act(props.onDetails)}
          />
          {hasStudio() ? (
            <PopupRow
              label={gt`Open studio`}
              icon="wand.and.stars"
              onPress={() => act(() => openStudioAt({ feature: "magic", env: environmentId }))}
            />
          ) : null}
          <PopupRow
            label={gt`All settings →`}
            icon="gearshape"
            onPress={() => act(props.onOpenCanvas)}
          />
        </>
      )}
    />
  );
}
