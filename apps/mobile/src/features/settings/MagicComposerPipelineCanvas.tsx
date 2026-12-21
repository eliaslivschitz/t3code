import type {
  MagicComposerSettings,
  MagicComposerSettingsPatch,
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
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

const ThemedPath = withUniwind(Path);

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

/** Interactive horizontal pipeline canvas with presets, stage loops, gate, and destinations. */
export function MagicComposerPipelineCanvas(props: {
  readonly mc: MagicComposerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly save: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const { mc, save, disabled } = props;
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const pipelineUnset = mc.pipeline === undefined;
  const stages: ReadonlyArray<MagicComposerStageKind> = mc.pipeline ?? ["engine"];
  const keys = stageKeys(stages);
  const allowed = mc.allowedDestinations;
  const activeIndex = Math.min(selectedIndex, Math.max(0, stages.length - 1));
  const activeStage = stages[activeIndex] ?? "engine";
  const agentModel = mc.agentModelSelection?.model;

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
        return gt`Verify loop`;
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

  return (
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
                setSelectedIndex(0);
              }}
            />
          );
        })}
      </ScrollView>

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
          const isSelected = index === activeIndex;
          const isRepeated = stages.indexOf(stage) !== index;
          return (
            <View key={keys[index]} className="flex-row items-center gap-1">
              {index > 0 ? <FlowArrow loop={isRepeated} /> : null}
              <Pressable
                disabled={disabled}
                onPress={() => setSelectedIndex(index)}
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
                    : (agentModel ?? gt`Unset`)}
                </Text>
                {isRepeated ? (
                  <Text className="mt-0.5 text-2xs font-t3-medium text-primary">{gt`Loop`}</Text>
                ) : null}
              </Pressable>
            </View>
          );
        })}

        <FlowArrow />

        <View className="min-w-24 rounded-xl border border-border bg-grouped-card px-3 py-2">
          <Text className="text-xs font-t3-medium text-foreground">{gt`Gate`}</Text>
          <Text className="text-2xs text-foreground-muted">
            {`${Math.round(mc.autoConfidence * 100)}%`}
          </Text>
        </View>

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
                onPress={() => toggleDestination(kind)}
                className={`rounded-md border px-2 py-0.5 ${
                  enabled ? "border-primary bg-primary/10" : "border-border-subtle opacity-50"
                }`}
              >
                <Text className="text-2xs font-t3-medium text-foreground">
                  {destinationLabel(kind)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>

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
            label={gt`Loop`}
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

      <View className="flex-row flex-wrap items-center gap-1.5">
        <Button
          size="compact"
          tone="secondary"
          label={gt`+ Engine`}
          disabled={disabled}
          onPress={() => {
            const next: MagicComposerStageKind[] = [...stages, "engine"];
            persistPipeline(next);
            setSelectedIndex(next.length - 1);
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
            setSelectedIndex(next.length - 1);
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
  );
}
