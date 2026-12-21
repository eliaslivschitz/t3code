import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { ActivityIndicator, Pressable, TextInput, View } from "react-native";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import type { CameraAiSettings } from "./cameraAiSettings";
import { CameraSheet, Segmented, SheetSection, SheetToggle } from "./CameraSheet";
import type {
  CameraAiEffect,
  CameraAiLiveMode,
  CameraAiLiveState,
  CameraAiModelInfo,
  CameraAiModelProgress,
  CameraAiState,
} from "./nativeCamera";

const MASK_EFFECTS: ReadonlyArray<{
  value: CameraAiEffect;
  model: "selfie" | "depth_v2" | "depth_v3";
}> = [
  { value: "subjectBlur", model: "selfie" },
  { value: "subjectPop", model: "selfie" },
  { value: "subjectStudio", model: "selfie" },
  { value: "depthBokeh", model: "depth_v2" },
  { value: "depthSpotlight", model: "depth_v2" },
  { value: "depthMap", model: "depth_v2" },
];

const STRENGTH_STEPS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.3, label: "30%" },
  { value: 0.6, label: "60%" },
  { value: 0.8, label: "80%" },
  { value: 1.0, label: "100%" },
];

const THREE_LEVELS: ReadonlyArray<{ value: number; key: "low" | "mid" | "high" }> = [
  { value: 0.25, key: "low" },
  { value: 0.55, key: "mid" },
  { value: 0.9, key: "high" },
];

function formatModelSize(sizeMb: number): string {
  return sizeMb >= 1000 ? `${(sizeMb / 1024).toFixed(1)} GB` : `${sizeMb.toFixed(1)} MB`;
}

function progressPercent(
  progress: CameraAiModelProgress | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!progress) return null;
  if (progress.phase === "extract") return gt`Unzipping…`;
  if (progress.bytesTotal <= 0) return gt`Downloading…`;
  return `${Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100))}%`;
}

function nearestStep(value: number, steps: ReadonlyArray<{ value: number }>): number {
  return steps.reduce((best, step) =>
    Math.abs(step.value - value) < Math.abs(best.value - value) ? step : best,
  ).value;
}

export function CameraAiLabSheet(props: {
  readonly state: CameraAiState;
  readonly settings: CameraAiSettings;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly progress: Record<string, CameraAiModelProgress>;
  readonly liveState: CameraAiLiveState | null;
  readonly canStylize: boolean;
  readonly stylizing: boolean;
  readonly upscaling: boolean;
  readonly bottomInset: number;
  readonly onUpdateSettings: (patch: Partial<CameraAiSettings>) => void;
  readonly onEffect: (effect: CameraAiEffect, strength: number) => void;
  readonly onLiveMode: (mode: CameraAiLiveMode) => void;
  readonly onResetConversation: () => void;
  readonly onDownloadModel: (id: string) => void;
  readonly onDeleteModel: (id: string) => void;
  readonly onAskNow: (audioSeconds: number, promptOverride?: string) => void;
  readonly onStylizeShot: () => void;
  readonly onUpscaleShot: () => void;
  readonly onToggleFaceDetect: (enabled: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const s = props.settings;
  const shaderEffects: ReadonlyArray<{ value: CameraAiEffect; label: string }> = [
    { value: "none", label: gt`Off` },
    { value: "night", label: gt`Night` },
    { value: "film", label: gt`Film` },
    { value: "edge", label: gt`Sketch` },
  ];
  const levelLabels = THREE_LEVELS.map((step) => ({
    value: step.value,
    label: step.key === "low" ? gt`Low` : step.key === "mid" ? gt`Mid` : gt`High`,
  }));
  const maskLabel = (effect: CameraAiEffect) => {
    switch (effect) {
      case "subjectBlur":
        return gt`Person Blur`;
      case "subjectPop":
        return gt`Person B&W`;
      case "subjectStudio":
        return gt`Studio BG`;
      case "depthBokeh":
        return gt`Depth Bokeh`;
      case "depthSpotlight":
        return gt`Spotlight`;
      default:
        return gt`Depth Map`;
    }
  };
  const modelMap = new Map(props.models.map((m) => [m.id, m]));
  const esrganReady = modelMap.get("esrgan")?.ready === true;
  const faceReady = modelMap.get("face")?.ready === true;

  const chooseMaskEffect = (
    effect: CameraAiEffect,
    preferredModel: "selfie" | "depth_v2" | "depth_v3",
  ) => {
    const modelId = preferredModel === "selfie" ? "selfie" : s.depthModelId;
    const ready = modelMap.get(modelId)?.ready === true;
    void Haptics.selectionAsync();
    if (!ready) {
      props.onDownloadModel(modelId);
      return;
    }
    props.onEffect(effect, s.strength);
  };

  return (
    <CameraSheet
      title={gt`AI Lab · Fold 8 NPU`}
      closeLabel={gt`Close AI Lab`}
      bottomInset={props.bottomInset}
      onClose={props.onClose}
    >
      <SheetSection
        title={gt`Filters & night boost`}
        detail={props.state.luma < 0.19 ? gt`Low light` : null}
      >
        <Segmented
          options={shaderEffects}
          value={
            shaderEffects.some((e) => e.value === props.state.effect)
              ? props.state.effect
              : undefined
          }
          onChange={(next) => {
            void Haptics.selectionAsync();
            props.onEffect(next, s.strength);
          }}
        />
        <AppText className="text-xs text-white/55">{gt`Effect strength`}</AppText>
        <Segmented
          options={STRENGTH_STEPS}
          value={nearestStep(s.strength, STRENGTH_STEPS)}
          onChange={(next) => {
            props.onUpdateSettings({ strength: next });
            props.onEffect(props.state.effect, next);
          }}
        />
        <AppText className="text-xs text-white/55">{gt`Night denoise smoothing`}</AppText>
        <Segmented
          options={levelLabels}
          value={nearestStep(s.nightDenoise, THREE_LEVELS)}
          onChange={(next) => props.onUpdateSettings({ nightDenoise: next })}
        />
        <SheetToggle
          label={gt`Auto-enable Night in dark rooms`}
          detail={gt`Turns on Night Boost automatically when a vision model detects low light`}
          value={s.autoNight}
          onChange={(next) => props.onUpdateSettings({ autoNight: next })}
        />
      </SheetSection>

      <SheetSection
        title={gt`Person cutout & depth`}
        detail={
          props.state.visionBackend !== "off"
            ? `${props.state.visionBackend}${props.state.visionLatencyMs > 0 ? ` · ${Math.round(props.state.visionLatencyMs)} ms` : ""}`
            : null
        }
      >
        <Segmented
          options={[
            { value: "depth_v2", label: gt`Depth V2` },
            { value: "depth_v3", label: gt`Depth V3` },
          ]}
          value={s.depthModelId}
          onChange={(next) => props.onUpdateSettings({ depthModelId: next })}
        />
        <View className="flex-row flex-wrap gap-2">
          {MASK_EFFECTS.map((item) => {
            const needed = item.model === "selfie" ? "selfie" : s.depthModelId;
            const info = modelMap.get(needed);
            const active = props.state.effect === item.value;
            const ready = info?.ready === true;
            const prog = progressPercent(props.progress[needed], gt);
            return (
              <Pressable
                key={item.value}
                accessibilityRole="button"
                onPress={() => chooseMaskEffect(item.value, item.model)}
                className="min-w-[30%] flex-1 items-center rounded-xl px-2 py-2.5 active:opacity-80"
                style={{
                  backgroundColor: active ? "rgba(255,255,255,0.95)" : "rgba(255,255,255,0.1)",
                }}
              >
                <AppText
                  className={
                    active ? "text-xs font-semibold text-black" : "text-xs font-semibold text-white"
                  }
                  numberOfLines={1}
                >
                  {maskLabel(item.value)}
                </AppText>
                <AppText
                  className={active ? "text-[10px] text-black/70" : "text-[10px] text-white/60"}
                  numberOfLines={1}
                >
                  {prog ?? (ready ? gt`Ready` : gt`Download`)}
                </AppText>
              </Pressable>
            );
          })}
        </View>
        <AppText className="text-xs text-white/55">{gt`Edge feather`}</AppText>
        <Segmented
          options={levelLabels}
          value={nearestStep(s.maskFeather, THREE_LEVELS)}
          onChange={(next) => props.onUpdateSettings({ maskFeather: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Bokeh blur radius`}</AppText>
        <Segmented
          options={levelLabels}
          value={nearestStep(s.blurRadius, THREE_LEVELS)}
          onChange={(next) => props.onUpdateSettings({ blurRadius: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Mask refresh rate`}</AppText>
        <Segmented
          options={[
            { value: 60, label: gt`Fast` },
            { value: 120, label: gt`Balanced` },
            { value: 250, label: gt`Battery` },
          ]}
          value={s.visionIntervalMs}
          onChange={(next) => props.onUpdateSettings({ visionIntervalMs: next })}
        />
        <SheetToggle
          label={gt`Invert mask / depth`}
          detail={gt`Swap foreground and background if near/far looks reversed`}
          value={s.invertMask}
          onChange={(next) => props.onUpdateSettings({ invertMask: next })}
        />
      </SheetSection>

      <SheetSection
        title={gt`Gemma 4 Live & FastVLM`}
        detail={props.liveState?.state ?? props.state.liveState}
      >
        <Segmented
          options={[
            { value: "off", label: gt`Off` },
            { value: "fastvlm", label: gt`FastVLM` },
            { value: "gemma4", label: gt`Gemma 4` },
            { value: "combo", label: gt`Combo` },
          ]}
          value={props.state.liveMode}
          onChange={(next) => {
            void Haptics.selectionAsync();
            props.onLiveMode(next);
          }}
        />
        <AppText className="text-xs text-white/55">{gt`Reply output`}</AppText>
        <Segmented
          options={[
            { value: "bubble", label: gt`Bubble` },
            { value: "tts", label: gt`Voice` },
            { value: "both", label: gt`Both` },
          ]}
          value={s.outputMode}
          onChange={(next) => props.onUpdateSettings({ outputMode: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Bubble stay duration`}</AppText>
        <Segmented
          options={[
            { value: 4, label: "4s" },
            { value: 8, label: "8s" },
            { value: 15, label: "15s" },
            { value: 0, label: gt`Stay` },
          ]}
          value={s.bubbleHoldSec}
          onChange={(next) => props.onUpdateSettings({ bubbleHoldSec: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Response language`}</AppText>
        <Segmented
          options={[
            { value: "auto", label: gt`Auto` },
            { value: "he", label: gt`עברית` },
            { value: "en", label: gt`English` },
          ]}
          value={s.language}
          onChange={(next) => props.onUpdateSettings({ language: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Custom prompt (optional)`}</AppText>
        <TextInput
          value={s.customPrompt}
          onChangeText={(text) => props.onUpdateSettings({ customPrompt: text })}
          placeholder={gt`e.g. Read any text in view or critique framing`}
          placeholderTextColor="rgba(255,255,255,0.35)"
          className="rounded-xl bg-white/10 px-3 py-2.5 text-sm text-white"
        />
        <View className="flex-row flex-wrap gap-2">
          {[
            { label: gt`Describe`, text: "" },
            { label: gt`OCR`, text: gt`Read all visible text accurately.` },
            { label: gt`Director`, text: gt`Give one quick framing or lighting tip.` },
          ].map((preset) => (
            <Pressable
              key={preset.label}
              accessibilityRole="button"
              onPress={() => props.onUpdateSettings({ customPrompt: preset.text })}
              className="rounded-full bg-white/10 px-3 py-1.5 active:opacity-75"
            >
              <AppText className="text-xs font-semibold text-white">{preset.label}</AppText>
            </Pressable>
          ))}
        </View>
        <AppText className="text-xs text-white/55">{gt`Voice listen window`}</AppText>
        <Segmented
          options={[
            { value: 2, label: "2s" },
            { value: 4, label: "4s" },
            { value: 6, label: "6s" },
            { value: 8, label: "8s" },
          ]}
          value={s.voiceSeconds}
          onChange={(next) => props.onUpdateSettings({ voiceSeconds: next })}
        />
        <AppText className="text-xs text-white/55">{gt`FastVLM scout interval`}</AppText>
        <Segmented
          options={[
            { value: 2000, label: "2s" },
            { value: 3500, label: "3.5s" },
            { value: 6000, label: "6s" },
            { value: 10000, label: "10s" },
          ]}
          value={s.scoutIntervalMs}
          onChange={(next) => props.onUpdateSettings({ scoutIntervalMs: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Max reply length (tokens)`}</AppText>
        <Segmented
          options={[
            { value: 64, label: "64" },
            { value: 160, label: "160" },
            { value: 320, label: "320" },
          ]}
          value={s.maxOutputTokens}
          onChange={(next) => props.onUpdateSettings({ maxOutputTokens: next })}
        />
        <AppText className="text-xs text-white/55">{gt`FastVLM backend`}</AppText>
        <Segmented
          options={[
            { value: "npu", label: "NPU" },
            { value: "gpu", label: "GPU" },
            { value: "cpu", label: "CPU" },
          ]}
          value={s.fastVlmBackend}
          onChange={(next) => props.onUpdateSettings({ fastVlmBackend: next })}
        />
        <AppText className="text-xs text-white/55">{gt`Gemma 4 backend`}</AppText>
        <Segmented
          options={[
            { value: "gpu", label: "GPU" },
            { value: "cpu", label: "CPU" },
          ]}
          value={s.gemmaBackend}
          onChange={(next) => props.onUpdateSettings({ gemmaBackend: next })}
        />
        <SheetToggle
          label={gt`Keep conversation memory`}
          detail={gt`Remember earlier camera questions in Gemma 4 until cleared`}
          value={s.keepMemory}
          onChange={(next) => props.onUpdateSettings({ keepMemory: next })}
        />
        {props.state.liveMode !== "off" ? (
          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              onPress={() => props.onAskNow(0)}
              className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-white/15 py-2.5 active:opacity-80"
            >
              <AppSymbol name="eye" size={16} tintColor="white" />
              <AppText className="font-semibold text-white">{gt`Describe view`}</AppText>
            </Pressable>
            {props.state.liveMode === "gemma4" || props.state.liveMode === "combo" ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => props.onAskNow(s.voiceSeconds)}
                className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-white py-2.5 active:opacity-80"
              >
                <AppSymbol name="mic" size={16} tintColor="black" />
                <AppText className="font-semibold text-black">{gt`Ask by voice`}</AppText>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {s.keepMemory && props.state.liveMode !== "off" ? (
          <Pressable
            accessibilityRole="button"
            onPress={props.onResetConversation}
            className="items-center rounded-xl bg-white/10 py-2 active:opacity-75"
          >
            <AppText className="text-xs font-semibold text-white">{gt`Clear Gemma 4 chat memory`}</AppText>
          </Pressable>
        ) : null}
      </SheetSection>

      <SheetSection title={gt`Enhancement, SD & sidecar`}>
        <AppText className="text-xs text-white/55">{gt`SD prompt source`}</AppText>
        <Segmented
          options={[
            { value: "live", label: gt`Live caption` },
            { value: "custom", label: gt`Custom` },
          ]}
          value={s.sdPromptSource}
          onChange={(next) => props.onUpdateSettings({ sdPromptSource: next })}
        />
        {s.sdPromptSource === "custom" ? (
          <TextInput
            value={s.sdCustomPrompt}
            onChangeText={(text) => props.onUpdateSettings({ sdCustomPrompt: text })}
            placeholder={gt`Prompt for SD generation`}
            placeholderTextColor="rgba(255,255,255,0.35)"
            className="rounded-xl bg-white/10 px-3 py-2.5 text-sm text-white"
          />
        ) : null}
        <AppText className="text-xs text-white/55">{gt`SD steps`}</AppText>
        <Segmented
          options={[
            { value: 8, label: "8" },
            { value: 12, label: "12" },
            { value: 20, label: "20" },
          ]}
          value={s.sdSteps}
          onChange={(next) => props.onUpdateSettings({ sdSteps: next })}
        />
        <View className="flex-row gap-2">
          <Pressable
            accessibilityRole="button"
            disabled={props.stylizing}
            onPress={props.onStylizeShot}
            className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-white/15 py-2.5 active:opacity-80"
            style={{ opacity: props.stylizing ? 0.6 : 1 }}
          >
            {props.stylizing ? (
              <ActivityIndicator color="white" size="small" />
            ) : (
              <AppSymbol name="wand.and.stars" size={16} tintColor="white" />
            )}
            <AppText className="text-xs font-semibold text-white">
              {props.canStylize ? gt`Stylize (SD)` : gt`Snapshot`}
            </AppText>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={props.upscaling}
            onPress={() => (esrganReady ? props.onUpscaleShot() : props.onDownloadModel("esrgan"))}
            className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-white/15 py-2.5 active:opacity-80"
            style={{ opacity: props.upscaling ? 0.6 : 1 }}
          >
            {props.upscaling ? (
              <ActivityIndicator color="white" size="small" />
            ) : (
              <AppSymbol name="arrow.up.left.and.arrow.down.right" size={15} tintColor="white" />
            )}
            <AppText className="text-xs font-semibold text-white">
              {esrganReady ? gt`Upscale x4` : gt`Get ESRGAN`}
            </AppText>
          </Pressable>
        </View>
        <SheetToggle
          label={gt`Face counter sidecar`}
          detail={
            faceReady
              ? gt`Runs MediaPipe Face Detection for take metadata`
              : gt`Downloads MediaPipe Face Detection (0.7 MB)`
          }
          value={props.state.visionModel === "face"}
          onChange={(enabled) =>
            enabled && !faceReady
              ? props.onDownloadModel("face")
              : props.onToggleFaceDetect(enabled)
          }
        />
        <SheetToggle
          label={gt`Save AI sidecar with takes`}
          detail={gt`Stores effect, face count, and live notes as JSON next to each take`}
          value={s.sidecarEnabled}
          onChange={(next) => props.onUpdateSettings({ sidecarEnabled: next })}
        />
        <SheetToggle
          label={gt`Show live telemetry pill`}
          detail={gt`Displays active backend, latency ms, brightness, and face count`}
          value={s.showDebugStats}
          onChange={(next) => props.onUpdateSettings({ showDebugStats: next })}
        />
      </SheetSection>

      <SheetSection title={gt`On-device models`}>
        <View className="gap-2">
          {props.models.map((model) => {
            const prog = progressPercent(props.progress[model.id], gt);
            const busy = model.downloading || prog !== null;
            return (
              <View
                key={model.id}
                className="flex-row items-center gap-3 rounded-xl bg-white/5 px-3 py-2.5"
              >
                <View className="flex-1 gap-0.5">
                  <AppText className="font-semibold text-white" numberOfLines={1}>
                    {model.name}
                  </AppText>
                  <AppText className="text-xs text-white/60" numberOfLines={2}>
                    {`${model.backend} · ${formatModelSize(model.sizeMb)}${model.runnableNow ? "" : " · download only"}`}
                  </AppText>
                </View>
                {busy ? (
                  <View className="rounded-full bg-white/15 px-3 py-1.5">
                    <AppText className="text-xs font-semibold text-white">{prog ?? "…"}</AppText>
                  </View>
                ) : model.ready ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => props.onDeleteModel(model.id)}
                    className="rounded-full bg-white/15 px-3 py-1.5 active:opacity-75"
                  >
                    <AppText className="text-xs font-semibold text-white">{gt`Delete`}</AppText>
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => props.onDownloadModel(model.id)}
                    className="rounded-full bg-white px-3 py-1.5 active:opacity-75"
                  >
                    <AppText className="text-xs font-semibold text-black">{gt`Get`}</AppText>
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
      </SheetSection>
    </CameraSheet>
  );
}
