import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type MagicComposerSettings,
  type MagicComposerSettingsPatch,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  isSameMagicPipeline,
  MAGIC_COMPOSER_DESTINATION_KINDS,
  MAGIC_COMPOSER_PIPELINE_PRESETS,
  type MagicComposerDestinationKind,
  type MagicComposerPipelinePresetId,
  type MagicComposerStageKind,
} from "@t3tools/shared/magicComposer";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BotIcon,
  CopyIcon,
  GitForkIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  Repeat2Icon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { SettingResetButton, SettingsRow, useSettingsSearchTargetId } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type SelectedNode =
  | { readonly kind: "stage"; readonly index: number }
  | { readonly kind: "gate" }
  | { readonly kind: "destinations" };

const UNSET = "__unset__";
const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };
const MAX_UNDO_SECONDS = Math.floor(2_147_483_647 / 1000);
/** Settings search results that live in the gate inspector. */
const GATE_SEARCH_IDS: ReadonlySet<string> = new Set([
  "magic-composer-auto-confidence",
  "magic-composer-require-confirmation",
  "magic-composer-undo-ms",
  "magic-composer-undo-action",
  "magic-composer-on-no-decision",
  "magic-composer-on-dependency",
]);
/** Destinations that open a new thread, so automatic routing needs a rotation model. */
const NEW_THREAD_DESTINATIONS: ReadonlySet<MagicComposerDestinationKind> = new Set([
  "new",
  "fork",
  "sideChat",
]);

function modelKey(entry: { readonly instanceId: string; readonly model: string }): string {
  return `${entry.instanceId}:${entry.model}`;
}

function modelLabel(
  providers: ReadonlyArray<ServerProvider>,
  entry: { readonly instanceId: string; readonly model: string },
): string {
  const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === entry.model);
  return `${provider?.displayName ?? entry.instanceId} · ${model?.name ?? entry.model}`;
}

function stageKeys(stages: ReadonlyArray<MagicComposerStageKind>): ReadonlyArray<string> {
  const seen = new Map<MagicComposerStageKind, number>();
  return stages.map((stage) => {
    const count = (seen.get(stage) ?? 0) + 1;
    seen.set(stage, count);
    return `${stage}-${count}`;
  });
}

function ConnectorArrow({ loop }: { readonly loop?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="32"
      height="24"
      viewBox="0 0 32 24"
      className="shrink-0 overflow-visible text-muted-foreground/70"
    >
      <path
        d={loop ? "M 2 12 C 10 2, 22 22, 27 12" : "M 2 12 L 27 12"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeDasharray={loop ? "3 2.5" : undefined}
        strokeLinecap="round"
      />
      <path
        d="M 22.5 7.5 L 28.5 12 L 22.5 16.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DestinationIcon({ kind }: { readonly kind: MagicComposerDestinationKind }) {
  switch (kind) {
    case "here":
      return <MessageSquareIcon className="size-3.5 shrink-0" />;
    case "thread":
      return <ArrowRightIcon className="size-3.5 shrink-0" />;
    case "sideChat":
      return <MessageSquarePlusIcon className="size-3.5 shrink-0" />;
    case "fork":
      return <GitForkIcon className="size-3.5 shrink-0" />;
    case "new":
      return <PlusIcon className="size-3.5 shrink-0" />;
  }
}

export function MagicComposerPipelineCanvas({
  mc,
  providers,
  updateMc,
}: {
  readonly mc: MagicComposerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly updateMc: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [selected, setSelected] = useState<SelectedNode>({ kind: "stage", index: 0 });
  const searchTargetId = useSettingsSearchTargetId();
  const [seenTargetId, setSeenTargetId] = useState<string | null>(null);
  if (searchTargetId !== seenTargetId) {
    setSeenTargetId(searchTargetId);
    if (searchTargetId !== null && GATE_SEARCH_IDS.has(searchTargetId)) {
      setSelected({ kind: "gate" });
    } else if (searchTargetId === "magic-composer-allowed-destinations") {
      setSelected({ kind: "destinations" });
    } else if (searchTargetId === "magic-composer-agent-model") {
      setSelected({ kind: "stage", index: 0 });
    }
  }
  const pipelineUnset = mc.pipeline === undefined;
  const stages: ReadonlyArray<MagicComposerStageKind> = mc.pipeline ?? ["engine"];
  const keys = stageKeys(stages);
  const allowed = mc.allowedDestinations;
  const hasLoop = stages.length > 1 && new Set(stages).size < stages.length;
  const agentSelection = mc.agentModelSelection ?? null;
  const agentModelMissing = stages.includes("agent") && agentSelection === null;
  const hasRotation = mc.modelRotation.length > 0;
  const undoSeconds = mc.undoMs === undefined ? null : mc.undoMs / 1000;
  const autoPercent = Math.round(mc.autoConfidence * 100);
  const defaultAutoPercent = Math.round(DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence * 100);
  const enabledModels = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        instanceId: provider.instanceId,
        model: model.slug,
      })),
    );

  const safeSelected: SelectedNode =
    selected.kind === "stage" && selected.index >= stages.length
      ? { kind: "stage", index: Math.max(0, stages.length - 1) }
      : selected;

  const persistPipeline = (next: ReadonlyArray<MagicComposerStageKind>) => {
    if (next.length === 0) {
      updateMc({ pipeline: null });
      return;
    }
    updateMc({ pipeline: [...next] });
  };

  const presetLabel = (id: MagicComposerPipelinePresetId) => {
    switch (id) {
      case "basic":
        return gt`Basic (Engine)`;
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
        return gt`This thread`;
      case "thread":
        return gt`Existing thread`;
      case "sideChat":
        return gt`Side chat`;
      case "fork":
        return gt`Fork`;
      case "new":
        return gt`New thread`;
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
    updateMc({ allowedDestinations: next });
  };

  const moveStage = (index: number, delta: number) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= stages.length) return;
    const next = [...stages];
    const current = next[index];
    const swap = next[nextIndex];
    if (current === undefined || swap === undefined) return;
    next[index] = swap;
    next[nextIndex] = current;
    persistPipeline(next);
    setSelected({ kind: "stage", index: nextIndex });
  };

  const swapStageType = (index: number) => {
    const next = stages.map((stage, i) =>
      i === index ? (stage === "engine" ? "agent" : "engine") : stage,
    );
    persistPipeline(next);
  };

  const duplicateStage = (index: number) => {
    const stage = stages[index];
    if (stage === undefined) return;
    const next = [...stages.slice(0, index + 1), stage, ...stages.slice(index + 1)];
    persistPipeline(next);
    setSelected({ kind: "stage", index: index + 1 });
  };

  const removeStage = (index: number) => {
    const next = stages.filter((_, i) => i !== index);
    persistPipeline(next);
    setSelected({ kind: "stage", index: Math.max(0, index - 1) });
  };

  const confirmationLabel =
    mc.requireConfirmation === undefined
      ? gt`Default (Auto)`
      : mc.requireConfirmation
        ? gt`Always confirm`
        : gt`Auto when confident`;
  const onNoDecisionLabel =
    mc.onNoDecision === "hold"
      ? gt`Hold in composer`
      : mc.onNoDecision === "continue"
        ? gt`Continue here`
        : gt`Default`;
  const onDependencyLabel =
    mc.onDependency === "hold"
      ? gt`Hold`
      : mc.onDependency === "together"
        ? gt`Keep together`
        : mc.onDependency === "review"
          ? gt`Ask to review`
          : gt`Default`;
  const undoActionLabel =
    mc.undoAction === "sendHere"
      ? gt`Send here`
      : mc.undoAction === "keepDraft"
        ? gt`Keep draft`
        : gt`Default`;
  const gateSummary = [
    `${autoPercent}%`,
    confirmationLabel,
    gt`No decision: ${{ action: onNoDecisionLabel }}`,
  ].join(" · ");

  const activeStageIndex = safeSelected.kind === "stage" ? safeSelected.index : null;
  const activeStage = activeStageIndex === null ? undefined : stages[activeStageIndex];

  return (
    <div className="space-y-3 px-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {MAGIC_COMPOSER_PIPELINE_PRESETS.map((preset) => {
            const active = isSameMagicPipeline(stages, preset.stages);
            return (
              <Button
                key={preset.id}
                size="xs"
                variant={active ? "default" : "secondary"}
                onClick={() => {
                  persistPipeline(preset.stages);
                  setSelected({ kind: "stage", index: 0 });
                }}
              >
                {presetLabel(preset.id)}
              </Button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              const next: MagicComposerStageKind[] = [...stages, "engine"];
              persistPipeline(next);
              setSelected({ kind: "stage", index: next.length - 1 });
            }}
          >
            <PlusIcon className="mr-1 size-3" />
            {gt`Engine`}
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              const next: MagicComposerStageKind[] = [...stages, "agent"];
              persistPipeline(next);
              setSelected({ kind: "stage", index: next.length - 1 });
            }}
          >
            <PlusIcon className="mr-1 size-3" />
            {gt`Agent`}
          </Button>
          {pipelineUnset ? null : (
            <Button
              size="xs"
              variant="ghost"
              aria-label={gt`Reset pipeline to default`}
              onClick={() => updateMc({ pipeline: null })}
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      {isSameMagicPipeline(stages, ["engine", "agent", "engine"]) ? (
        <p className="text-2xs text-muted-foreground">
          {gt`Verify pass runs Engine, then Agent, then Engine once, in order. It does not loop.`}
        </p>
      ) : null}
      {agentModelMissing ? (
        <p className="text-xs text-warning">{gt`Choose a fast agent model for Agent stages to run`}</p>
      ) : null}

      <div
        className="relative overflow-x-auto rounded-xl border border-border bg-card/60 p-4"
        style={{
          backgroundImage:
            "radial-gradient(color-mix(in srgb, var(--border) 85%, transparent) 1px, transparent 1px)",
          backgroundSize: "16px 16px",
        }}
      >
        <div className="flex min-w-max items-center gap-1">
          <div className="flex shrink-0 flex-col items-center gap-1 rounded-xl border border-border bg-background px-3 py-2.5 shadow-xs">
            <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
              {gt`Input`}
            </span>
            <span className="text-xs font-medium text-foreground">{gt`Message`}</span>
          </div>

          <ConnectorArrow />

          <div className="flex flex-col items-center gap-1.5">
            <div className="flex items-center gap-1">
              {stages.map((stage, index) => {
                const isSelected = safeSelected.kind === "stage" && safeSelected.index === index;
                const isRepeated = stages.indexOf(stage) !== index;
                return (
                  <div key={keys[index]} className="flex items-center gap-1">
                    {index > 0 ? <ConnectorArrow loop={isRepeated} /> : null}
                    <button
                      type="button"
                      onClick={() => setSelected({ kind: "stage", index })}
                      className={cn(
                        "flex min-w-36 flex-col gap-1 rounded-xl border bg-background px-3 py-2.5 text-start shadow-xs transition-colors",
                        isSelected
                          ? "border-primary ring-2 ring-primary/20"
                          : "border-border hover:border-primary/50",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          {stage === "engine" ? (
                            <ZapIcon className="size-3.5 text-primary" />
                          ) : (
                            <BotIcon className="size-3.5 text-info" />
                          )}
                          {stage === "engine" ? gt`Decision Engine` : gt`Fast agent`}
                        </span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground">
                          {index + 1}
                        </span>
                      </div>
                      <span className="truncate text-2xs text-muted-foreground">
                        {stage === "engine"
                          ? pipelineUnset
                            ? gt`Default · Gemini Decision 2`
                            : gt`Split & route`
                          : agentSelection
                            ? agentSelection.model
                            : gt`No model picked`}
                      </span>
                      {isRepeated ? (
                        <span className="inline-flex w-fit items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
                          <Repeat2Icon className="size-3" />
                          {gt`Second pass`}
                        </span>
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
            {hasLoop ? (
              <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <Repeat2Icon className="size-3" />
                <span>{gt`Repeated stages run again, in order, before the policy gate.`}</span>
              </div>
            ) : null}
          </div>

          <ConnectorArrow />

          <button
            type="button"
            onClick={() => setSelected({ kind: "gate" })}
            className={cn(
              "flex min-w-36 shrink-0 flex-col gap-1 rounded-xl border bg-background px-3 py-2.5 text-start shadow-xs transition-colors",
              safeSelected.kind === "gate"
                ? "border-primary ring-2 ring-primary/20"
                : "border-border hover:border-primary/50",
            )}
          >
            <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <ShieldCheckIcon className="size-3.5 text-success" />
              {gt`Policy gate`}
            </span>
            <span className="text-2xs text-muted-foreground">{gateSummary}</span>
          </button>

          <svg
            aria-hidden="true"
            width="36"
            height="160"
            viewBox="0 0 36 160"
            className="shrink-0 overflow-visible"
          >
            {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind, idx) => {
              const enabled = allowed === undefined || allowed.includes(kind);
              const y = 16 + idx * 32;
              return (
                <path
                  key={kind}
                  d={`M 0 80 C 18 80, 18 ${y}, 36 ${y}`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={enabled ? 1.75 : 1.2}
                  strokeDasharray={enabled ? undefined : "3 3"}
                  className={enabled ? "text-primary/70" : "text-muted-foreground/30"}
                />
              );
            })}
          </svg>

          <div className="flex shrink-0 flex-col gap-1.5">
            {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => {
              const enabled = allowed === undefined || allowed.includes(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={enabled}
                  onClick={() => {
                    toggleDestination(kind);
                    setSelected({ kind: "destinations" });
                  }}
                  className={cn(
                    "flex h-6.5 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                    enabled
                      ? "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/15"
                      : "border-dashed border-border bg-background/60 text-muted-foreground hover:border-border/80",
                    !hasRotation && NEW_THREAD_DESTINATIONS.has(kind) && "opacity-50",
                  )}
                >
                  <DestinationIcon kind={kind} />
                  <span>{destinationLabel(kind)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {hasRotation ? null : (
        <p className="text-2xs text-muted-foreground">
          {gt`Add a model below to enable automatic new-thread routing`}
        </p>
      )}

      {activeStage !== undefined && activeStageIndex !== null ? (
        <div className="rounded-xl border border-border bg-muted/30">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-foreground">
                {gt`Stage ${{ number: activeStageIndex + 1 }}`}:{" "}
                {activeStage === "engine" ? gt`Decision Engine` : gt`Fast agent`}
              </span>
              <Button size="xs" variant="secondary" onClick={() => swapStageType(activeStageIndex)}>
                <Repeat2Icon className="mr-1 size-3" />
                {activeStage === "engine" ? gt`Switch to Agent` : gt`Switch to Engine`}
              </Button>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move stage earlier`}
                disabled={activeStageIndex === 0}
                onClick={() => moveStage(activeStageIndex, -1)}
              >
                <ArrowLeftIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move stage later`}
                disabled={activeStageIndex >= stages.length - 1}
                onClick={() => moveStage(activeStageIndex, 1)}
              >
                <ArrowRightIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Run this stage again`}
                onClick={() => duplicateStage(activeStageIndex)}
              >
                <CopyIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove stage`}
                disabled={pipelineUnset && stages.length <= 1}
                onClick={() => removeStage(activeStageIndex)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </div>
          </div>
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-agent-model")}
            description={gt`Model that Agent stages run.`}
            status={
              agentModelMissing ? (
                <span className="text-warning">{gt`Choose a fast agent model for Agent stages to run`}</span>
              ) : null
            }
            resetAction={
              agentSelection ? (
                <SettingResetButton
                  ariaLabel={gt`Clear fast agent model`}
                  onClick={() => updateMc({ agentModelSelection: null })}
                />
              ) : null
            }
            control={
              <Select
                value={agentSelection ? modelKey(agentSelection) : UNSET}
                onValueChange={(value) => {
                  if (value === null || value === UNSET) {
                    updateMc({ agentModelSelection: null });
                    return;
                  }
                  const picked = enabledModels.find((candidate) => modelKey(candidate) === value);
                  if (!picked) return;
                  const next: ModelSelection = {
                    instanceId: picked.instanceId,
                    model: picked.model,
                  };
                  updateMc({ agentModelSelection: next });
                }}
              >
                <SelectTrigger aria-label={gt`Fast agent model`} className="w-56" size="sm">
                  <SelectValue>
                    {agentSelection ? modelLabel(providers, agentSelection) : gt`Pick agent model`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNSET}>{gt`Unset / none`}</SelectItem>
                  {enabledModels.map((candidate) => (
                    <SelectItem key={modelKey(candidate)} value={modelKey(candidate)}>
                      {modelLabel(providers, candidate)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        </div>
      ) : safeSelected.kind === "gate" ? (
        <div className="rounded-xl border border-border bg-muted/30">
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-auto-confidence")}
            description={gt`At or above this confidence, routing runs on its own with a few seconds to undo. Below it, you see a card and choose.`}
            resetAction={
              autoPercent !== defaultAutoPercent ? (
                <SettingResetButton
                  ariaLabel={gt`Reset automatic routing confidence to default`}
                  onClick={() =>
                    updateMc({ autoConfidence: DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence })
                  }
                />
              ) : null
            }
            control={
              <NumberField
                min={0}
                max={100}
                step={1}
                format={NO_GROUPING}
                value={autoPercent}
                onValueCommitted={(next) => {
                  if (typeof next !== "number" || !Number.isFinite(next)) return;
                  updateMc({ autoConfidence: Math.min(100, Math.max(0, Math.round(next))) / 100 });
                }}
              >
                <NumberFieldGroup className="w-20">
                  <NumberFieldInput
                    aria-label={gt`Automatic routing confidence (%)`}
                    onKeyDown={commitNumberFieldOnEnter}
                  />
                </NumberFieldGroup>
              </NumberField>
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-require-confirmation")}
            description={gt`Ask before a routing plan runs.`}
            control={
              <Select
                value={
                  mc.requireConfirmation === undefined
                    ? UNSET
                    : mc.requireConfirmation
                      ? "on"
                      : "off"
                }
                onValueChange={(value) => {
                  if (value === UNSET) updateMc({ requireConfirmation: null });
                  else if (value === "on") updateMc({ requireConfirmation: true });
                  else if (value === "off") updateMc({ requireConfirmation: false });
                }}
              >
                <SelectTrigger aria-label={gt`Require confirmation`} className="w-52" size="sm">
                  <SelectValue>{confirmationLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNSET}>{gt`Default (Auto)`}</SelectItem>
                  <SelectItem value="off">{gt`Auto when confident`}</SelectItem>
                  <SelectItem value="on">{gt`Always confirm`}</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-undo-ms")}
            description={gt`Seconds to wait before an automatic route runs. 0 shows no timer. Empty uses the default.`}
            resetAction={
              mc.undoMs === undefined ? null : (
                <SettingResetButton
                  ariaLabel={gt`Reset undo window`}
                  onClick={() => updateMc({ undoMs: null })}
                />
              )
            }
            control={
              <NumberField
                min={0}
                max={MAX_UNDO_SECONDS}
                step={1}
                format={NO_GROUPING}
                value={undoSeconds}
                onValueCommitted={(next) => {
                  if (typeof next !== "number" || !Number.isFinite(next)) return;
                  const seconds = Math.min(MAX_UNDO_SECONDS, Math.max(0, Math.round(next)));
                  updateMc({ undoMs: seconds * 1000 });
                }}
              >
                <NumberFieldGroup className="w-20">
                  <NumberFieldInput
                    aria-label={gt`Undo window (seconds)`}
                    onKeyDown={commitNumberFieldOnEnter}
                  />
                </NumberFieldGroup>
              </NumberField>
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-undo-action")}
            description={gt`What Undo does during the automatic countdown.`}
            control={
              <Select
                value={mc.undoAction ?? UNSET}
                onValueChange={(value) => {
                  if (value === UNSET) updateMc({ undoAction: null });
                  else if (value === "sendHere" || value === "keepDraft") {
                    updateMc({ undoAction: value });
                  }
                }}
              >
                <SelectTrigger aria-label={gt`Undo action`} className="w-40" size="sm">
                  <SelectValue>{undoActionLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNSET}>{gt`Default`}</SelectItem>
                  <SelectItem value="sendHere">{gt`Send here`}</SelectItem>
                  <SelectItem value="keepDraft">{gt`Keep draft`}</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-on-no-decision")}
            description={gt`When Magic Composer cannot decide where the prompt belongs. Default stops and asks rather than silently continuing.`}
            control={
              <Select
                value={mc.onNoDecision ?? UNSET}
                onValueChange={(value) => {
                  if (value === UNSET) updateMc({ onNoDecision: null });
                  else if (value === "hold" || value === "continue") {
                    updateMc({ onNoDecision: value });
                  }
                }}
              >
                <SelectTrigger aria-label={gt`On no decision`} className="w-44" size="sm">
                  <SelectValue>{onNoDecisionLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNSET}>{gt`Default`}</SelectItem>
                  <SelectItem value="hold">{gt`Hold in composer`}</SelectItem>
                  <SelectItem value="continue">{gt`Continue here`}</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-on-dependency")}
            description={gt`When tasks in one prompt depend on each other. Default runs plain sequences and asks when a task needs another's result or a condition.`}
            control={
              <Select
                value={mc.onDependency ?? UNSET}
                onValueChange={(value) => {
                  if (value === UNSET) updateMc({ onDependency: null });
                  else if (value === "hold" || value === "together" || value === "review") {
                    updateMc({ onDependency: value });
                  }
                }}
              >
                <SelectTrigger aria-label={gt`On dependent tasks`} className="w-44" size="sm">
                  <SelectValue>{onDependencyLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNSET}>{gt`Default`}</SelectItem>
                  <SelectItem value="hold">{gt`Hold`}</SelectItem>
                  <SelectItem value="together">{gt`Keep together`}</SelectItem>
                  <SelectItem value="review">{gt`Ask to review`}</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-muted/30">
          <SettingsRow
            serverScoped
            settingKeys={["magicComposer"]}
            {...searchableSetting("magic-composer-allowed-destinations")}
            description={
              allowed === undefined
                ? gt`All destinations are allowed. Uncheck one to block it.`
                : allowed.length === 0
                  ? gt`No destinations are allowed.`
                  : gt`Only the checked destinations may receive routed work.`
            }
            resetAction={
              allowed === undefined ? null : (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => updateMc({ allowedDestinations: null })}
                >
                  {gt`Reset all`}
                </Button>
              )
            }
          />
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 pb-3">
            {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => (
              <label
                key={kind}
                className={cn(
                  "flex items-center gap-2 text-sm",
                  !hasRotation && NEW_THREAD_DESTINATIONS.has(kind) && "opacity-50",
                )}
              >
                <Checkbox
                  checked={allowed === undefined || allowed.includes(kind)}
                  onCheckedChange={() => toggleDestination(kind)}
                />
                {destinationLabel(kind)}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
