import type {
  MagicComposerSettings,
  MagicComposerSettingsPatch,
  ModelSelection,
  ServerProvider,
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type SelectedNode =
  | { readonly kind: "stage"; readonly index: number }
  | { readonly kind: "gate" }
  | { readonly kind: "destinations" };

const UNSET = "__unset__";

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
  const [selected, setSelected] = useState<SelectedNode>({ kind: "stage", index: 0 });
  const pipelineUnset = mc.pipeline === undefined;
  const stages: ReadonlyArray<MagicComposerStageKind> = mc.pipeline ?? ["engine"];
  const keys = stageKeys(stages);
  const allowed = mc.allowedDestinations;
  const hasLoop = stages.length > 1 && new Set(stages).size < stages.length;
  const agentSelection = mc.agentModelSelection ?? null;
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
        return gt`Verify loop`;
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

  const gateSummary = [
    `${Math.round(mc.autoConfidence * 100)}%`,
    mc.requireConfirmation === true
      ? gt`Confirm`
      : mc.requireConfirmation === false
        ? gt`Auto`
        : gt`Default`,
    mc.onNoDecision === "hold" ? gt`Hold` : mc.onNoDecision === "continue" ? gt`Continue` : null,
  ]
    .filter(Boolean)
    .join(" · ");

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
                          {gt`Loop pass`}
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
                <span>{gt`Repeated stages refine the previous pass before the policy gate.`}</span>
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

      {activeStage !== undefined && activeStageIndex !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-foreground">
              {gt`Stage ${{ number: activeStageIndex + 1 }}`}:{" "}
              {activeStage === "engine" ? gt`Decision Engine` : gt`Fast agent`}
            </span>
            <Button size="xs" variant="secondary" onClick={() => swapStageType(activeStageIndex)}>
              <Repeat2Icon className="mr-1 size-3" />
              {activeStage === "engine" ? gt`Switch to Agent` : gt`Switch to Engine`}
            </Button>
            {activeStage === "agent" ? (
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
                <SelectTrigger aria-label={gt`Fast agent model`} className="w-52" size="sm">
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
            ) : null}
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
              aria-label={gt`Duplicate stage as loop`}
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
      ) : safeSelected.kind === "gate" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-xs">
          <span className="font-medium text-foreground">{gt`Policy gate`}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant={mc.requireConfirmation === true ? "default" : "secondary"}
              onClick={() =>
                updateMc({
                  requireConfirmation: mc.requireConfirmation !== true,
                })
              }
            >
              {mc.requireConfirmation === true ? gt`Always confirm` : gt`Auto when confident`}
            </Button>
            <Button
              size="xs"
              variant={mc.onNoDecision === "hold" ? "default" : "secondary"}
              onClick={() =>
                updateMc({ onNoDecision: mc.onNoDecision === "hold" ? "continue" : "hold" })
              }
            >
              {mc.onNoDecision === "hold" ? gt`No decision: Hold` : gt`No decision: Continue`}
            </Button>
            <Button
              size="xs"
              variant={mc.onDependency === "review" ? "default" : "secondary"}
              onClick={() =>
                updateMc({
                  onDependency:
                    mc.onDependency === "review"
                      ? "together"
                      : mc.onDependency === "together"
                        ? "hold"
                        : "review",
                })
              }
            >
              {mc.onDependency === "hold"
                ? gt`Deps: Hold`
                : mc.onDependency === "together"
                  ? gt`Deps: Keep together`
                  : gt`Deps: Review`}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-xs">
          <span className="text-muted-foreground">
            {gt`Tap any destination on the canvas to allow or block it, including Side chat for quick tangents.`}
          </span>
          {allowed !== undefined ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => updateMc({ allowedDestinations: null })}
            >
              {gt`Allow all`}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
