import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MagicComposerSettings,
  MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";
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

/** The rules that hold for this chat, inside the composer's wand long-press panel. */
export function MagicComposerQuickConfig(props: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettings;
  /** The chat or its project has rules of its own, so the quick choices would change nothing here. */
  readonly hasOwnRules: boolean;
  /** The canvas of this chat's rules, or of its project's for a draft. Older servers have neither. */
  readonly scope: `thread:${string}` | `project:${string}` | undefined;
  readonly anchor: VoicePopupAnchor;
  readonly onClose: () => void;
  readonly onDetails: () => void;
  readonly onOpenCanvas: () => void;
}) {
  const gt = useGT();
  const { environmentId, mc } = props;
  const canUpdate =
    useAtomValue(magicComposerSync.machinesAtom).some(
      (machine) => machine.environmentId === environmentId,
    ) && !props.hasOwnRules;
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

  const openRules = () =>
    openStudioAt({
      feature: "magic",
      env: environmentId,
      at: props.scope ?? "all",
    });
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
          <PopupSectionLabel>
            {props.hasOwnRules
              ? gt`Magic Composer · Own rules here`
              : gt`Magic Composer · Defaults`}
          </PopupSectionLabel>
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
          {props.scope && hasStudio() ? (
            <PopupRow
              label={
                props.scope.startsWith("thread:")
                  ? gt`Rules for this chat`
                  : gt`Rules for this project`
              }
              icon="wand.and.stars"
              onPress={() => act(openRules)}
            />
          ) : null}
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
          {!props.scope && hasStudio() ? (
            <PopupRow
              label={gt`Open studio`}
              icon="wand.and.stars"
              onPress={() => act(openRules)}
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
