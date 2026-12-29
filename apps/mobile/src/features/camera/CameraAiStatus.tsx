import type {
  CameraAiLiveMode,
  PipelinePlan,
  VisionModelId,
} from "@t3tools/client-runtime/camera/pipelines";
import { useGT } from "gt-react-native";
import { ActivityIndicator, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { CAMERA_COLORS } from "./CameraControls";
import type {
  CameraAiLiveState,
  CameraAiModelInfo,
  CameraAiModelProgress,
  CameraAiState,
} from "./nativeCamera";

const TABULAR = { fontVariant: ["tabular-nums"] } as const;

export function useVisionModelLabel(): (modelId: VisionModelId) => string {
  const gt = useGT();
  const labels: Record<VisionModelId, string> = {
    selfie: gt`Person`,
    depth_v2: gt`Depth V2`,
    depth_v3: gt`Depth V3`,
    face: gt`Faces`,
  };
  return (modelId) => labels[modelId];
}

/** Names the processor that was asked for too when another one took the model. */
export function processorLabel(
  wanted: string,
  backend: string,
  gt: ReturnType<typeof useGT>,
): string {
  const processor = backend.toUpperCase();
  return backend === wanted
    ? processor
    : gt`${{ processor }}, not ${{ other: wanted.toUpperCase() }}`;
}

export function downloadProgress(
  progress: CameraAiModelProgress | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!progress) return null;
  if (progress.phase === "extract") return gt`Unzipping…`;
  if (progress.bytesTotal <= 0) return gt`Downloading…`;
  return `${Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100))}%`;
}

const LIVE_NAMES: Record<Exclude<CameraAiLiveMode, "off">, string> = {
  fastvlm: "FastVLM",
  gemma4: "Gemma 4",
  combo: "FastVLM + Gemma 4",
};

/** What the AI does to this picture right now. It lies on the picture, never in the recording. */
export function CameraAiStatus(props: {
  readonly engine: PipelinePlan;
  /** The pipeline that changes the picture; `ready` once an effect that came as code shows. */
  readonly picture: { readonly name: string; readonly ready: boolean } | null;
  readonly vision: Pick<CameraAiState, "visionModels" | "faces">;
  readonly liveState: CameraAiLiveState | null;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly downloads: Record<string, CameraAiModelProgress>;
}) {
  const gt = useGT();
  const modelLabel = useVisionModelLabel();
  const { engine, vision, picture } = props;
  const chips: Array<{ readonly key: string; readonly text: string; readonly busy: boolean }> = [];

  const { liveMode } = engine;
  // One chip for a pipeline whose model is what changes the picture.
  const isModelEffect = engine.effect !== "own" && engine.maskModelId !== null;
  if (picture && !isModelEffect) {
    chips.push({ key: "effect", text: picture.name, busy: !picture.ready });
  }
  for (const { id, backend } of engine.visionModels) {
    // One that moves to another processor still answers from the old one.
    const running = vision.visionModels.find(
      (model) => model.id === id && model.wanted === backend,
    );
    const name = isModelEffect && id === engine.maskModelId ? picture?.name : undefined;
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
