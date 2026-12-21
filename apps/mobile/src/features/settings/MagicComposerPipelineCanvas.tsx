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
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { Sheet } from "../../components/ui/Sheet";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const ThemedPath = withUniwind(Path);
const CONFIDENCE_PERCENT_OPTIONS = [
  0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100,
] as const;
const UNDO_MS_OPTIONS = [0, 3_000, 6_000, 10_000, 15_000, 30_000] as const;
/** Destinations that open a new thread, so automatic routing needs a rotation model. */
const NEW_THREAD_DESTINATIONS: ReadonlySet<MagicComposerDestinationKind> = new Set([
  "new",
  "fork",
  "sideChat",
]);

type SheetName =
  | "agentModel"
  | "confidence"
  | "confirmation"
  | "undoMs"
  | "undoAction"
  | "noDecision"
  | "dependency";

interface Choice {
  readonly label: string;
  readonly selected: boolean;
  readonly patch: MagicComposerSettingsPatch;
}

function stageKeys(stages: ReadonlyArray<MagicComposerStageKind>): ReadonlyArray<string> {
  const seen = new Map<MagicComposerStageKind, number>();
  return stages.map((stage) => {
    const count = (seen.get(stage) ?? 0) + 1;
    seen.set(stage, count);
    return `${stage}-${count}`;
  });
}

function FlowArrow(props: { readonly loop?: boolean }) {
  const strokeClassName = props.loop ? "text-primary" : "text-foreground-muted";
  return (
    <Svg width={28} height={24} viewBox="0 0 28 24">
      <ThemedPath
        d={props.loop ? "M 2 12 C 9 2, 19 22, 23 12" : "M 2 12 L 23 12"}
        fill="none"
        colorClassName={strokeClassName}
        stroke="currentColor"
        strokeWidth={1.75}
        strokeDasharray={props.loop ? "3,2.5" : undefined}
        strokeLinecap="round"
      />
      <ThemedPath
        d="M 19 8 L 24.5 12 L 19 16"
        fill="none"
        colorClassName={strokeClassName}
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** The one editor for stages, the fast agent model, the policy gate, and destinations. */
export function MagicComposerPipelineCanvas(props: {
  readonly mc: MagicComposerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly save: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const { mc, save, disabled } = props;
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [inspector, setInspector] = useState<"stage" | "gate" | "destinations">("stage");
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const pipelineUnset = mc.pipeline === undefined;
  const stages: ReadonlyArray<MagicComposerStageKind> = mc.pipeline ?? ["engine"];
  const keys = stageKeys(stages);
  const allowed = mc.allowedDestinations;
  const activeIndex = Math.min(selectedIndex, Math.max(0, stages.length - 1));
  const activeStage = stages[activeIndex] ?? "engine";
  const agentSelection = mc.agentModelSelection ?? null;
  const agentModelMissing = stages.includes("agent") && agentSelection === null;
  const hasRotation = mc.modelRotation.length > 0;
  const autoPercent = Math.round(mc.autoConfidence * 100);
  const defaultAutoPercent = Math.round(DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence * 100);
  const enabledModels = props.providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        instanceId: provider.instanceId,
        model: model.slug,
        label: `${provider.displayName ?? provider.instanceId} · ${model.name}`,
      })),
    );

  const persistPipeline = (next: ReadonlyArray<MagicComposerStageKind>) => {
    if (next.length === 0) save({ pipeline: null });
    else save({ pipeline: [...next] });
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

  const toggleDestination = (kind: MagicComposerDestinationKind) => {
    if (disabled) return;
    const current = allowed ?? MAGIC_COMPOSER_DESTINATION_KINDS;
    const checked = !current.includes(kind);
    const next = checked
      ? MAGIC_COMPOSER_DESTINATION_KINDS.filter(
          (candidate) => candidate === kind || current.includes(candidate),
        )
      : current.filter((candidate) => candidate !== kind);
    save({ allowedDestinations: next });
  };

  const moveStage = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= stages.length) return;
    const next = [...stages];
    const current = next[index];
    const swap = next[target];
    if (current === undefined || swap === undefined) return;
    next[index] = swap;
    next[target] = current;
    persistPipeline(next);
    setSelectedIndex(target);
  };

  const swapStage = (index: number) => {
    persistPipeline(
      stages.map((stage, i) => (i === index ? (stage === "engine" ? "agent" : "engine") : stage)),
    );
  };

  const duplicateStage = (index: number) => {
    const stage = stages[index];
    if (stage === undefined) return;
    persistPipeline([...stages.slice(0, index + 1), stage, ...stages.slice(index + 1)]);
    setSelectedIndex(index + 1);
  };

  const removeStage = (index: number) => {
    persistPipeline(stages.filter((_, i) => i !== index));
    setSelectedIndex(Math.max(0, index - 1));
  };

  const confirmationLabel =
    mc.requireConfirmation === undefined
      ? gt`Default (Auto)`
      : mc.requireConfirmation
        ? gt`Always confirm`
        : gt`Auto when confident`;
  const undoMsLabel =
    mc.undoMs === undefined
      ? gt`Default`
      : mc.undoMs === 0
        ? gt`0s (no timer)`
        : `${Math.round(mc.undoMs / 1000)}s`;
  const undoActionLabel =
    mc.undoAction === undefined
      ? gt`Default`
      : mc.undoAction === "keepDraft"
        ? gt`Keep draft`
        : gt`Send here`;
  const noDecisionLabel =
    mc.onNoDecision === undefined
      ? gt`Default`
      : mc.onNoDecision === "hold"
        ? gt`Hold in composer`
        : gt`Continue here`;
  const dependencyLabel =
    mc.onDependency === undefined
      ? gt`Default`
      : mc.onDependency === "hold"
        ? gt`Hold`
        : mc.onDependency === "together"
          ? gt`Keep together`
          : gt`Ask to review`;
  const agentModelLabel =
    agentSelection === null
      ? gt`Unset / none`
      : (enabledModels.find(
          (candidate) =>
            candidate.instanceId === agentSelection.instanceId &&
            candidate.model === agentSelection.model,
        )?.label ?? agentSelection.model);

  const sheets: Record<
    SheetName,
    { readonly title: string; readonly description?: string; readonly choices: Choice[] }
  > = {
    agentModel: {
      title: gt`Fast agent model`,
      choices: [
        {
          label: gt`Unset / none`,
          selected: agentSelection === null,
          patch: { agentModelSelection: null },
        },
        ...enabledModels.map((candidate) => {
          const next: ModelSelection = {
            instanceId: candidate.instanceId,
            model: candidate.model,
          };
          return {
            label: candidate.label,
            selected:
              agentSelection?.instanceId === candidate.instanceId &&
              agentSelection.model === candidate.model,
            patch: { agentModelSelection: next },
          };
        }),
      ],
    },
    confidence: {
      title: gt`Run on its own above`,
      choices: [
        {
          label: gt`Default (${{ percent: defaultAutoPercent }}%)`,
          selected: false,
          patch: { autoConfidence: DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence },
        },
        ...CONFIDENCE_PERCENT_OPTIONS.map((percent) => ({
          label: `${percent}%`,
          selected: autoPercent === percent,
          patch: { autoConfidence: percent / 100 },
        })),
      ],
    },
    confirmation: {
      title: gt`Require confirmation`,
      choices: [
        {
          label: gt`Default (Auto)`,
          selected: mc.requireConfirmation === undefined,
          patch: { requireConfirmation: null },
        },
        {
          label: gt`Auto when confident`,
          selected: mc.requireConfirmation === false,
          patch: { requireConfirmation: false },
        },
        {
          label: gt`Always confirm`,
          selected: mc.requireConfirmation === true,
          patch: { requireConfirmation: true },
        },
      ],
    },
    undoMs: {
      title: gt`Undo window`,
      choices: [
        { label: gt`Default`, selected: mc.undoMs === undefined, patch: { undoMs: null } },
        ...UNDO_MS_OPTIONS.map((undoMs) => ({
          label: undoMs === 0 ? gt`0s (no timer)` : `${undoMs / 1000}s`,
          selected: mc.undoMs === undoMs,
          patch: { undoMs },
        })),
      ],
    },
    undoAction: {
      title: gt`Undo action`,
      choices: [
        { label: gt`Default`, selected: mc.undoAction === undefined, patch: { undoAction: null } },
        {
          label: gt`Send here`,
          selected: mc.undoAction === "sendHere",
          patch: { undoAction: "sendHere" },
        },
        {
          label: gt`Keep draft`,
          selected: mc.undoAction === "keepDraft",
          patch: { undoAction: "keepDraft" },
        },
      ],
    },
    noDecision: {
      title: gt`On no decision`,
      description: gt`Default stops and asks rather than silently continuing.`,
      choices: [
        {
          label: gt`Default`,
          selected: mc.onNoDecision === undefined,
          patch: { onNoDecision: null },
        },
        {
          label: gt`Hold in composer`,
          selected: mc.onNoDecision === "hold",
          patch: { onNoDecision: "hold" },
        },
        {
          label: gt`Continue here`,
          selected: mc.onNoDecision === "continue",
          patch: { onNoDecision: "continue" },
        },
      ],
    },
    dependency: {
      title: gt`On dependent tasks`,
      description: gt`Default runs plain sequences and asks when a task needs another's result or a condition.`,
      choices: [
        {
          label: gt`Default`,
          selected: mc.onDependency === undefined,
          patch: { onDependency: null },
        },
        { label: gt`Hold`, selected: mc.onDependency === "hold", patch: { onDependency: "hold" } },
        {
          label: gt`Keep together`,
          selected: mc.onDependency === "together",
          patch: { onDependency: "together" },
        },
        {
          label: gt`Ask to review`,
          selected: mc.onDependency === "review",
          patch: { onDependency: "review" },
        },
      ],
    },
  };
  const openSheet = sheet === null ? null : sheets[sheet];
  const selectStage = (index: number) => {
    setSelectedIndex(index);
    setInspector("stage");
  };

  return (
    <>
      <View className="gap-3 px-4 py-3">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 6 }}
        >
          {MAGIC_COMPOSER_PIPELINE_PRESETS.map((preset) => {
            const active = isSameMagicPipeline(stages, preset.stages);
            return (
              <Button
                key={preset.id}
                size="compact"
                tone={active ? "primary" : "secondary"}
                label={presetLabel(preset.id)}
                disabled={disabled}
                onPress={() => {
                  persistPipeline(preset.stages);
                  selectStage(0);
                }}
              />
            );
          })}
        </ScrollView>

        {isSameMagicPipeline(stages, ["engine", "agent", "engine"]) ? (
          <Text className="text-2xs text-foreground-muted">
            {gt`Verify pass runs Engine, then Agent, then Engine once, in order. It does not loop.`}
          </Text>
        ) : null}
        {agentModelMissing ? (
          <Text className="text-xs text-warning-foreground">
            {gt`Choose a fast agent model for Agent stages to run`}
          </Text>
        ) : null}

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="rounded-xl border border-border-subtle bg-screen"
          contentContainerStyle={{ alignItems: "center", gap: 4, padding: 12 }}
        >
          <View className="items-center rounded-xl border border-border bg-grouped-card px-3 py-2">
            <Text className="text-2xs uppercase text-foreground-muted">{gt`Input`}</Text>
            <Text className="text-xs font-t3-medium text-foreground">{gt`Message`}</Text>
          </View>

          <FlowArrow />

          {stages.map((stage, index) => {
            const isSelected = inspector === "stage" && index === activeIndex;
            const isRepeated = stages.indexOf(stage) !== index;
            return (
              <View key={keys[index]} className="flex-row items-center gap-1">
                {index > 0 ? <FlowArrow loop={isRepeated} /> : null}
                <Pressable
                  disabled={disabled}
                  onPress={() => selectStage(index)}
                  className={`min-w-28 rounded-xl border bg-grouped-card px-3 py-2 ${
                    isSelected ? "border-primary" : "border-border"
                  }`}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="text-xs font-t3-medium text-foreground">
                      {stage === "engine" ? gt`Engine` : gt`Agent`}
                    </Text>
                    <Text className="text-2xs text-foreground-muted">{`${index + 1}`}</Text>
                  </View>
                  <Text numberOfLines={1} className="text-2xs text-foreground-muted">
                    {stage === "engine"
                      ? pipelineUnset
                        ? gt`Default`
                        : gt`Route`
                      : (agentSelection?.model ?? gt`No model picked`)}
                  </Text>
                  {isRepeated ? (
                    <Text className="mt-0.5 text-2xs font-t3-medium text-primary">
                      {gt`Second pass`}
                    </Text>
                  ) : null}
                </Pressable>
              </View>
            );
          })}

          <FlowArrow />

          <Pressable
            onPress={() => setInspector("gate")}
            className={`min-w-24 rounded-xl border bg-grouped-card px-3 py-2 ${
              inspector === "gate" ? "border-primary" : "border-border"
            }`}
          >
            <Text className="text-xs font-t3-medium text-foreground">{gt`Gate`}</Text>
            <Text className="text-2xs text-foreground-muted">{`${autoPercent}%`}</Text>
            <Text className="text-2xs text-foreground-muted">{confirmationLabel}</Text>
          </Pressable>

          <Svg width={24} height={116} viewBox="0 0 24 116">
            {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind, idx) => {
              const enabled = allowed === undefined || allowed.includes(kind);
              const y = 12 + idx * 23;
              return (
                <ThemedPath
                  key={kind}
                  d={`M 0 58 C 12 58, 12 ${y}, 24 ${y}`}
                  fill="none"
                  colorClassName={enabled ? "text-primary" : "text-foreground-muted"}
                  stroke="currentColor"
                  strokeOpacity={enabled ? 0.85 : 0.3}
                  strokeWidth={enabled ? 1.5 : 1}
                  strokeDasharray={enabled ? undefined : "3,2.5"}
                />
              );
            })}
          </Svg>

          <View className="gap-1">
            {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => {
              const enabled = allowed === undefined || allowed.includes(kind);
              return (
                <Pressable
                  key={kind}
                  disabled={disabled}
                  onPress={() => {
                    toggleDestination(kind);
                    setInspector("destinations");
                  }}
                  className={`rounded-md border px-2 py-0.5 ${
                    enabled ? "border-primary bg-primary/10" : "border-border-subtle opacity-50"
                  } ${!hasRotation && NEW_THREAD_DESTINATIONS.has(kind) ? "opacity-50" : ""}`}
                >
                  <Text className="text-2xs font-t3-medium text-foreground">
                    {destinationLabel(kind)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
        {hasRotation ? null : (
          <Text className="text-2xs text-foreground-muted">
            {gt`Add a model below to enable automatic new-thread routing`}
          </Text>
        )}

        {inspector === "stage" ? (
          <View className="gap-2 rounded-xl border border-border-subtle bg-screen px-3 py-2.5">
            <Text className="text-xs font-t3-medium text-foreground">
              {gt`Stage ${{ number: activeIndex + 1 }}`}:{" "}
              {activeStage === "engine" ? gt`Decision Engine` : gt`Fast agent`}
            </Text>
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Button
                size="compact"
                tone="secondary"
                label={activeStage === "engine" ? gt`To Agent` : gt`To Engine`}
                disabled={disabled}
                onPress={() => swapStage(activeIndex)}
              />
              <Button
                size="compact"
                tone="secondary"
                label={gt`Run again`}
                disabled={disabled}
                onPress={() => duplicateStage(activeIndex)}
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Left`}
                disabled={disabled || activeIndex === 0}
                onPress={() => moveStage(activeIndex, -1)}
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Right`}
                disabled={disabled || activeIndex >= stages.length - 1}
                onPress={() => moveStage(activeIndex, 1)}
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Remove`}
                disabled={disabled || (pipelineUnset && stages.length <= 1)}
                onPress={() => removeStage(activeIndex)}
              />
            </View>
          </View>
        ) : null}

        <View className="flex-row flex-wrap items-center gap-1.5">
          <Button
            size="compact"
            tone="secondary"
            label={gt`+ Engine`}
            disabled={disabled}
            onPress={() => {
              const next: MagicComposerStageKind[] = [...stages, "engine"];
              persistPipeline(next);
              selectStage(next.length - 1);
            }}
          />
          <Button
            size="compact"
            tone="secondary"
            label={gt`+ Agent`}
            disabled={disabled}
            onPress={() => {
              const next: MagicComposerStageKind[] = [...stages, "agent"];
              persistPipeline(next);
              selectStage(next.length - 1);
            }}
          />
          {pipelineUnset ? null : (
            <Button
              size="compact"
              tone="text"
              label={gt`Reset`}
              disabled={disabled}
              onPress={() => save({ pipeline: null })}
            />
          )}
        </View>
      </View>

      {inspector === "stage" ? (
        <ListRow
          label={gt`Fast agent model`}
          description={
            agentModelMissing ? gt`Choose a fast agent model for Agent stages to run` : undefined
          }
          detail={agentModelLabel}
          disabled={disabled}
          onPress={() => setSheet("agentModel")}
        />
      ) : inspector === "gate" ? (
        <>
          <ListRow
            label={gt`Run on its own above`}
            detail={`${autoPercent}%`}
            disabled={disabled}
            onPress={() => setSheet("confidence")}
          />
          <ListRow
            label={gt`Require confirmation`}
            detail={confirmationLabel}
            disabled={disabled}
            onPress={() => setSheet("confirmation")}
          />
          <ListRow
            label={gt`Undo window`}
            detail={undoMsLabel}
            disabled={disabled}
            onPress={() => setSheet("undoMs")}
          />
          <ListRow
            label={gt`Undo action`}
            detail={undoActionLabel}
            disabled={disabled}
            onPress={() => setSheet("undoAction")}
          />
          <ListRow
            label={gt`On no decision`}
            detail={noDecisionLabel}
            disabled={disabled}
            onPress={() => setSheet("noDecision")}
          />
          <ListRow
            label={gt`On dependent tasks`}
            detail={dependencyLabel}
            disabled={disabled}
            onPress={() => setSheet("dependency")}
          />
        </>
      ) : (
        <>
          {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => (
            <SettingsSwitchRow
              key={kind}
              label={
                kind === "here"
                  ? gt`Allow staying here`
                  : kind === "thread"
                    ? gt`Allow existing threads`
                    : kind === "sideChat"
                      ? gt`Allow side chats`
                      : kind === "new"
                        ? gt`Allow new threads`
                        : gt`Allow forks`
              }
              subtitle={
                !hasRotation && NEW_THREAD_DESTINATIONS.has(kind)
                  ? gt`Add a model below to enable automatic new-thread routing`
                  : undefined
              }
              value={allowed === undefined || allowed.includes(kind)}
              disabled={disabled}
              onValueChange={() => toggleDestination(kind)}
            />
          ))}
          <ListRow
            label={gt`Reset all`}
            detail={allowed === undefined ? gt`All allowed` : `${allowed.length}`}
            disabled={disabled || allowed === undefined}
            onPress={() => save({ allowedDestinations: null })}
          />
        </>
      )}

      {openSheet ? (
        <Sheet title={openSheet.title} onClose={() => setSheet(null)}>
          {openSheet.description ? (
            <Text className="px-4 pb-2 text-xs text-foreground-muted">{openSheet.description}</Text>
          ) : null}
          {openSheet.choices.map((choice) => (
            <ListChoiceRow
              key={choice.label}
              label={choice.label}
              selected={choice.selected}
              onPress={() => {
                save(choice.patch);
                setSheet(null);
              }}
            />
          ))}
        </Sheet>
      ) : null}
    </>
  );
}
