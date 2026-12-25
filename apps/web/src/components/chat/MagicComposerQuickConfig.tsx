import { useStudioOpener } from "../studio/StudioWorkspace";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, MagicComposerSettingsPatch } from "@t3tools/contracts";
import {
  isSameMagicPipeline,
  MAGIC_COMPOSER_DESTINATION_KINDS,
  MAGIC_COMPOSER_PIPELINE_PRESETS,
  type MagicComposerDestinationKind,
  type MagicComposerPipelinePresetId,
} from "@t3tools/shared/magicComposer";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Settings2Icon } from "lucide-react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { magicComposerSync } from "../../state/magicComposerSync";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/** The user's quick defaults inside the composer details panel. */
export function MagicComposerQuickConfig({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const openInChat = useStudioOpener();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canUpdate = useAtomValue(magicComposerSync.machinesAtom).some(
    (machine) => machine.environmentId === environmentId,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const mc = settings?.magicComposer;
  if (!mc) return null;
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
    <div className="space-y-2 border-b border-border pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-2xs font-medium text-muted-foreground">
          {gt`Magic Composer · Defaults`}
        </span>
        <div className="flex flex-wrap items-center">
          <Button
            size="xs"
            variant="ghost"
            render={
              <Link
                onClick={(event) => {
                  if (
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey &&
                    openInChat({ feature: "magic", env: environmentId })
                  )
                    event.preventDefault();
                }}
                to="/studio/{-$feature}"
                params={{ feature: "magic" }}
                search={{ env: environmentId }}
              />
            }
          >
            {gt`Open studio`}
          </Button>
          <Button size="xs" variant="ghost" render={<Link to="/settings/magic-composer" />}>
            <Settings2Icon className="mr-1 size-3" />
            {gt`All settings →`}
          </Button>
        </div>
      </div>

      {mc.flow === undefined ? (
        <>
          <div className="flex flex-wrap gap-1">
            {MAGIC_COMPOSER_PIPELINE_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                size="xs"
                variant={isSameMagicPipeline(stages, preset.stages) ? "default" : "secondary"}
                disabled={
                  !canUpdate || (agentModelMissing && new Set<string>(preset.stages).has("agent"))
                }
                onClick={() => save({ pipeline: [...preset.stages] })}
              >
                {presetLabel(preset.id)}
              </Button>
            ))}
            <Button
              size="xs"
              variant={mc.requireConfirmation === true ? "default" : "outline"}
              disabled={!canUpdate}
              aria-pressed={mc.requireConfirmation === true}
              onClick={() => save({ requireConfirmation: mc.requireConfirmation !== true })}
            >
              {gt`Always confirm`}
            </Button>
          </div>
          {agentModelMissing ? (
            <p className="text-2xs text-muted-foreground">{gt`Set agent model in Settings`}</p>
          ) : null}
        </>
      ) : null}
      <p className="text-2xs text-muted-foreground">
        {mc.flow === undefined
          ? gt`Destinations: ${{ destinations: activeDestinations }} · Runs on its own above ${{ percent: Math.round(mc.autoConfidence * 100) }}%`
          : gt`Destinations: ${{ destinations: activeDestinations }} · Your messages go the way you drew in the studio`}
      </p>
    </div>
  );
}
