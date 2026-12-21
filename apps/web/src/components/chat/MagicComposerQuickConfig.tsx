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

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/** Quick pipeline, loop preset, destination, and gate controls inside the composer details panel. */
export function MagicComposerQuickConfig({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const mc = settings?.magicComposer;
  if (!mc) return null;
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

  return (
    <div className="space-y-2 border-b border-border pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-2xs font-medium text-muted-foreground">
          {gt`Pipeline`}:{" "}
          {stages.map((stage) => (stage === "agent" ? gt`Agent` : gt`Engine`)).join(" → ")} →{" "}
          {gt`Gate`}
        </span>
        <Button size="xs" variant="ghost" render={<Link to="/settings/magic-composer" />}>
          <Settings2Icon className="mr-1 size-3" />
          {gt`Edit canvas`}
        </Button>
      </div>

      <div className="flex flex-wrap gap-1">
        {MAGIC_COMPOSER_PIPELINE_PRESETS.map((preset) => (
          <Button
            key={preset.id}
            size="xs"
            variant={isSameMagicPipeline(stages, preset.stages) ? "default" : "secondary"}
            disabled={!canUpdate}
            onClick={() => save({ pipeline: [...preset.stages] })}
          >
            {presetLabel(preset.id)}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => {
          const enabled = allowed === undefined || allowed.includes(kind);
          return (
            <Button
              key={kind}
              size="xs"
              variant={enabled ? "secondary" : "ghost"}
              disabled={!canUpdate}
              aria-pressed={enabled}
              onClick={() => toggleDestination(kind)}
            >
              {destinationLabel(kind)}
            </Button>
          );
        })}
        <Button
          size="xs"
          variant={mc.requireConfirmation === true ? "default" : "outline"}
          disabled={!canUpdate}
          onClick={() => save({ requireConfirmation: mc.requireConfirmation !== true })}
        >
          {mc.requireConfirmation === true ? gt`Confirm: On` : gt`Confirm: Auto`}
        </Button>
        <Button
          size="xs"
          variant={mc.onNoDecision === "hold" ? "default" : "outline"}
          disabled={!canUpdate}
          onClick={() => save({ onNoDecision: mc.onNoDecision === "hold" ? "continue" : "hold" })}
        >
          {mc.onNoDecision === "hold" ? gt`No decision: Hold` : gt`No decision: Continue`}
        </Button>
      </div>
    </div>
  );
}
