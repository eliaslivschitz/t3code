import {
  type CameraAiEffect,
  type CameraAiEngine,
  type CameraAiLiveMode,
  type MaskEffect,
} from "@t3tools/client-runtime/camera/pipelines";
import { useGT } from "gt-react-native";
import { ActivityIndicator, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { downloadProgress, useMaskLabel, useVisionModelLabel } from "./CameraAiLabSheet";
import { CAMERA_COLORS } from "./CameraControls";
import type {
  CameraAiLiveState,
  CameraAiModelInfo,
  CameraAiModelProgress,
  CameraAiState,
} from "./nativeCamera";
import { processorLabel } from "./useCameraAiShot";

const TABULAR = { fontVariant: ["tabular-nums"] } as const;

function useEffectLabel(): (effect: Exclude<CameraAiEffect, "none" | "own">) => string {
  const gt = useGT();
  const maskLabel = useMaskLabel();
  return (effect) => {
    if (effect === "night") return gt`Night`;
    if (effect === "film") return gt`Film`;
    if (effect === "edge") return gt`Sketch`;
    return maskLabel(effect satisfies MaskEffect);
  };
}

const LIVE_NAMES: Record<Exclude<CameraAiLiveMode, "off">, string> = {
  fastvlm: "FastVLM",
  gemma4: "Gemma 4",
  combo: "FastVLM + Gemma 4",
};

/** What the AI does to this picture right now. It lies on the picture, never in the recording. */
export function CameraAiStatus(props: {
  readonly engine: CameraAiEngine;
  /** The pipeline that has an effect of its own, which goes by its name; `ready` once it shows. */
  readonly own: { readonly name: string; readonly ready: boolean } | null;
  readonly vision: Pick<CameraAiState, "visionModels" | "luma" | "faces">;
  readonly liveState: CameraAiLiveState | null;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly downloads: Record<string, CameraAiModelProgress>;
  /** Adds the time each model takes and how bright the picture is. */
  readonly details: boolean;
}) {
  const gt = useGT();
  const effectLabel = useEffectLabel();
  const modelLabel = useVisionModelLabel();
  const { engine, vision, details } = props;
  const chips: Array<{ readonly key: string; readonly text: string; readonly busy: boolean }> = [];

  const { liveMode } = engine;
  const effect = engine.effect === "own" ? "none" : engine.effect;
  if (props.own) chips.push({ key: "effect", text: props.own.name, busy: !props.own.ready });
  if (effect !== "none" && engine.maskModelId === null) {
    chips.push({ key: "effect", text: effectLabel(effect), busy: false });
  }
  for (const { id, backend } of engine.visionModels) {
    // One that moves to another processor still answers from the old one.
    const running = vision.visionModels.find(
      (model) => model.id === id && model.wanted === backend,
    );
    const name = id === engine.maskModelId && effect !== "none" ? effectLabel(effect) : null;
    if (!running?.backend) {
      chips.push({
        key: id,
        text: gt`${{ name: name ?? modelLabel(id) }} is starting on the ${{ processor: backend.toUpperCase() }}…`,
        busy: true,
      });
      continue;
    }
    chips.push({
      key: id,
      text: [
        name ?? (id === "face" ? gt`Faces: ${{ count: vision.faces }}` : modelLabel(id)),
        processorLabel(backend, running.backend, gt),
        ...(details && running.latencyMs > 0 ? [`${Math.round(running.latencyMs)} ms`] : []),
      ].join(" · "),
      busy: false,
    });
  }
  if (liveMode !== "off") {
    const name = LIVE_NAMES[liveMode];
    const state = props.liveState?.state;
    chips.push({
      key: "live",
      text:
        state === "loading"
          ? gt`${{ name }} is starting…`
          : state === "thinking"
            ? gt`${{ name }} is looking…`
            : state === "listening"
              ? gt`${{ name }} is listening…`
              : name,
      busy: state === "loading" || state === "thinking",
    });
  }
  for (const { id, name } of props.models) {
    const progress = downloadProgress(props.downloads[id], gt);
    if (progress) chips.push({ key: `get-${id}`, text: `${name} · ${progress}`, busy: true });
  }
  if (details && engine.visionModels.length > 0) {
    chips.push({ key: "luma", text: gt`Light ${{ luma: vision.luma.toFixed(2) }}`, busy: false });
  }
  if (chips.length === 0) return null;
  return (
    <View pointerEvents="none" className="flex-row flex-wrap gap-1.5">
      {chips.map((chip) => (
        <View
          key={chip.key}
          className="h-7 flex-row items-center gap-1.5 rounded-full px-2.5"
          style={{ backgroundColor: CAMERA_COLORS.glass }}
        >
          {chip.busy ? <ActivityIndicator size={12} color={CAMERA_COLORS.active} /> : null}
          <AppText className="text-xs font-semibold text-white" numberOfLines={1} style={TABULAR}>
            {chip.text}
          </AppText>
        </View>
      ))}
    </View>
  );
}
