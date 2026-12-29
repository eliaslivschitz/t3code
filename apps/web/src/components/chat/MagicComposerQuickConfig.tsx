import { useStudioOpener } from "../studio/StudioWorkspace";
import { useAtomValue } from "@effect/atom-react";
import { magicComposerSettingsFor } from "@t3tools/client-runtime/state/magic-composer";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MagicComposerSettingsPatch } from "@t3tools/contracts/magicComposer";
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
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/**
 * The rules that hold for this chat, inside the composer details panel. The quick choices change
 * the general rules, so they stand still where the chat or its project has rules of its own.
 */
export function MagicComposerQuickConfig({
  environmentId,
  projectId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | undefined;
  /** Null for a draft, which has no rules of its own yet. */
  readonly threadId: ThreadId | null;
}) {
  const gt = useGT();
  const openInChat = useStudioOpener();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const thread = useQuietThreadShell(threadId === null ? null : { environmentId, threadId });
  const settings = magicComposerSettingsFor(config, {
    projectId,
    threadOverride: thread?.magicComposerOverride,
  });
  const hasOwnRules = settings !== config?.settings;
  const canUpdate =
    useAtomValue(magicComposerSync.machinesAtom).some(
      (machine) => machine.environmentId === environmentId,
    ) && !hasOwnRules;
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
  const at =
    config?.environment.capabilities.magicComposerScopes !== true
      ? undefined
      : threadId !== null
        ? `thread:${threadId}`
        : projectId && `project:${projectId}`;
  const place = { env: environmentId, at: at ?? "all" };

  return (
    <div className="space-y-2 border-b border-border pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-2xs font-medium text-muted-foreground">
          {hasOwnRules ? gt`Magic Composer · Own rules here` : gt`Magic Composer · Defaults`}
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
                    openInChat({ feature: "magic", ...place })
                  )
                    event.preventDefault();
                }}
                to="/studio/{-$feature}"
                params={{ feature: "magic" }}
                search={place}
              />
            }
          >
            {at === undefined
              ? gt`Open studio`
              : threadId === null
                ? gt`Rules for this project`
                : gt`Rules for this chat`}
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
