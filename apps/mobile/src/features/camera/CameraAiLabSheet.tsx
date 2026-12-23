import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, TextInput, ToastAndroid, View } from "react-native";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import type { CameraAiSettings } from "./cameraAiSettings";
import { cameraErrorsToSend } from "./cameraErrorCaptureLogic";
import { CameraErrorLog, useCameraErrors } from "./CameraErrorLog";
import {
  liveModels,
  maskModelFor,
  NODE_SPECS,
  type CameraAiChoice,
  type CameraAiEngine,
  type ComputeBackend,
  type MaskEffect,
  type VisionModelId,
  type VisionRun,
} from "./cameraPipelinesLogic";
import {
  CameraSheet,
  Segmented,
  SheetButton,
  SheetField,
  SheetSection,
  SheetTabs,
  SheetToggle,
  type CameraDock,
} from "./CameraSheet";
import type {
  CameraAiEffect,
  CameraAiLiveMode,
  CameraAiLiveState,
  CameraAiModelInfo,
  CameraAiModelProgress,
  CameraAiVisionModel,
} from "./nativeCamera";
import type { CameraAiShots } from "./useCameraAiShot";

export type CameraAiTab = "filters" | "cutout" | "live" | "enhance" | "models" | "errors";

const MASK_EFFECTS = [
  "subjectBlur",
  "subjectPop",
  "subjectStudio",
  "depthBokeh",
  "depthSpotlight",
  "depthMap",
] as const satisfies ReadonlyArray<MaskEffect>;

export const STRENGTH_STEPS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.3, label: "30%" },
  { value: 0.6, label: "60%" },
  { value: 0.8, label: "80%" },
  { value: 1.0, label: "100%" },
];

export function useLevelOptions(): ReadonlyArray<{ value: number; label: string }> {
  const gt = useGT();
  return [
    { value: 0.25, label: gt`Low` },
    { value: 0.55, label: gt`Mid` },
    { value: 0.9, label: gt`High` },
  ];
}

export function useMaskRateOptions(): ReadonlyArray<{ value: number; label: string }> {
  const gt = useGT();
  return [
    { value: 60, label: gt`Fast` },
    { value: 120, label: gt`Balanced` },
    { value: 250, label: gt`Battery` },
  ];
}

export function useMaskLabel(): (effect: MaskEffect) => string {
  const gt = useGT();
  const labels: Record<MaskEffect, string> = {
    subjectBlur: gt`Person Blur`,
    subjectPop: gt`Person B&W`,
    subjectStudio: gt`Studio BG`,
    depthBokeh: gt`Depth Bokeh`,
    depthSpotlight: gt`Spotlight`,
    depthMap: gt`Depth Map`,
  };
  return (effect) => labels[effect];
}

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

export function ProcessorChoice<Backend extends ComputeBackend>(props: {
  readonly options: ReadonlyArray<Backend>;
  readonly value: Backend;
  readonly onChange: (value: Backend) => void;
}) {
  return (
    <Segmented
      options={props.options.map((value) => ({ value, label: value.toUpperCase() }))}
      value={props.value}
      onChange={(value) => {
        void Haptics.selectionAsync();
        props.onChange(value);
      }}
    />
  );
}

/** Which vision models are still starting, or run on another processor than was asked for. */
export function VisionStatus(props: {
  readonly wanted: ReadonlyArray<VisionRun>;
  readonly models: ReadonlyArray<CameraAiVisionModel>;
}) {
  const gt = useGT();
  const label = useVisionModelLabel();
  return props.wanted.map(({ id, backend }) => {
    const known = props.models.find((model) => model.id === id);
    if (known?.backend === backend) return null;
    const model = label(id);
    const processor = backend.toUpperCase();
    return (
      <AppText key={id} className="text-xs text-amber-200">
        {known?.backend && known.wanted === backend
          ? gt`${{ model }} runs on the ${{ other: known.backend.toUpperCase() }}. The ${{ processor }} did not take it.`
          : gt`${{ model }} is starting on the ${{ processor }}. The first time can take half a minute.`}
      </AppText>
    );
  });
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

function formatModelSize(sizeMb: number): string {
  return sizeMb >= 1000 ? `${(sizeMb / 1024).toFixed(1)} GB` : `${sizeMb.toFixed(1)} MB`;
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

export function nearestStep(value: number, steps: ReadonlyArray<{ value: number }>): number {
  return steps.reduce((best, step) =>
    Math.abs(step.value - value) < Math.abs(best.value - value) ? step : best,
  ).value;
}

export function CameraAiLabSheet(props: {
  readonly tab: CameraAiTab;
  readonly onTab: (tab: CameraAiTab) => void;
  /** What runs now; the pipelines decide it while any of them is on. */
  readonly engine: CameraAiEngine;
  readonly choice: CameraAiChoice;
  readonly pipelineNames: ReadonlyArray<string>;
  readonly visionModels: ReadonlyArray<CameraAiVisionModel>;
  readonly luma: number;
  readonly settings: CameraAiSettings;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly progress: Record<string, CameraAiModelProgress>;
  readonly liveState: CameraAiLiveState | null;
  /** Starts listening, or stops it; null while nothing can hear. */
  readonly onVoice: (() => void) | null;
  readonly shots: CameraAiShots;
  readonly dock: CameraDock;
  readonly onUpdateSettings: (patch: Partial<CameraAiSettings>) => void;
  readonly onChoose: (patch: Partial<CameraAiChoice>) => void;
  readonly onStopPipelines: () => void;
  readonly onResetConversation: () => void;
  readonly onDownloadModel: (id: string) => void;
  readonly onDeleteModel: (id: string) => void;
  readonly onDescribe: () => void;
  readonly onOpenCanvas: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { records } = useCameraErrors();
  const { engine, settings } = props;
  const pipelinesOn = props.pipelineNames.length > 0;
  // A choice that still downloads its model is not in the engine yet; Night in the dark is only there.
  const effect =
    pipelinesOn || props.choice.effect === "none" ? engine.effect : props.choice.effect;
  const maskOn = maskModelFor(effect, settings) !== null;
  const missing = new Set(props.models.filter((model) => !model.ready).map((model) => model.id));

  return (
    <CameraSheet
      title={gt`AI Lab`}
      closeLabel={gt`Close AI Lab`}
      dock={props.dock}
      onClose={props.onClose}
      action={
        <SheetButton
          label={gt`Canvas`}
          icon="point.3.connected.trianglepath.dotted"
          tone={pipelinesOn ? "active" : "plain"}
          onPress={props.onOpenCanvas}
        />
      }
      tabs={
        <SheetTabs
          value={props.tab}
          onChange={props.onTab}
          tabs={[
            { value: "filters", label: gt`Filters`, on: effect !== "none" && !maskOn },
            { value: "cutout", label: gt`Cutout`, on: maskOn },
            { value: "live", label: gt`Live`, on: engine.liveMode !== "off" },
            { value: "enhance", label: gt`Photo` },
            { value: "models", label: gt`Models` },
            {
              value: "errors",
              label: records.length > 0 ? gt`Errors ${{ count: records.length }}` : gt`Errors`,
              alert: cameraErrorsToSend(records).length > 0,
            },
          ]}
        />
      }
    >
      {pipelinesOn && props.tab !== "models" && props.tab !== "errors" ? (
        <View className="mt-2 flex-row items-center gap-3 rounded-xl bg-white/10 py-2 pl-3 pr-2">
          <AppText className="flex-1 text-sm text-white/85">
            {gt`Running from the canvas: ${{ names: props.pipelineNames.join(", ") }}. Changing what runs here stops them.`}
          </AppText>
          <SheetButton label={gt`Stop`} icon="stop.fill" onPress={props.onStopPipelines} />
        </View>
      ) : null}
      {props.tab === "filters" ? <FiltersTab {...props} effect={effect} /> : null}
      {props.tab === "cutout" ? <CutoutTab {...props} effect={effect} missing={missing} /> : null}
      {props.tab === "live" ? <LiveTab {...props} missing={missing} /> : null}
      {props.tab === "enhance" ? <PhotoTab {...props} missing={missing} /> : null}
      {props.tab === "models" ? <ModelsTab {...props} /> : null}
      {props.tab === "errors" ? <CameraErrorLog /> : null}
    </CameraSheet>
  );
}

type TabProps = Parameters<typeof CameraAiLabSheet>[0];

function FiltersTab(props: TabProps & { readonly effect: CameraAiEffect }) {
  const gt = useGT();
  const levels = useLevelOptions();
  const { settings } = props;
  const filters: ReadonlyArray<{ value: CameraAiEffect; label: string }> = [
    { value: "none", label: gt`Off` },
    { value: "night", label: gt`Night` },
    { value: "film", label: gt`Film` },
    { value: "edge", label: gt`Sketch` },
  ];
  return (
    <SheetSection
      title={gt`Filters & night boost`}
      detail={props.luma < 0.19 ? gt`Low light` : null}
    >
      <Segmented
        options={filters}
        value={props.effect}
        onChange={(effect) => {
          void Haptics.selectionAsync();
          props.onChoose({ effect });
        }}
      />
      <SheetField label={gt`Effect strength`}>
        <Segmented
          options={STRENGTH_STEPS}
          value={nearestStep(settings.strength, STRENGTH_STEPS)}
          onChange={(strength) => props.onUpdateSettings({ strength })}
        />
      </SheetField>
      <SheetField label={gt`Night denoise smoothing`}>
        <Segmented
          options={levels}
          value={nearestStep(settings.nightDenoise, levels)}
          onChange={(nightDenoise) => props.onUpdateSettings({ nightDenoise })}
        />
      </SheetField>
      <SheetToggle
        label={gt`Turn on Night in dark rooms`}
        detail={gt`Works while a cutout or face model is on, since that is what sees the dark`}
        value={settings.autoNight}
        onChange={(autoNight) => props.onUpdateSettings({ autoNight })}
      />
    </SheetSection>
  );
}

function CutoutTab(
  props: TabProps & {
    readonly effect: CameraAiEffect;
    readonly missing: ReadonlySet<string>;
  },
) {
  const gt = useGT();
  const levels = useLevelOptions();
  const rates = useMaskRateOptions();
  const maskLabel = useMaskLabel();
  const { settings } = props;
  const shown =
    props.visionModels.find((model) => model.id === props.engine.maskModelId) ??
    props.visionModels[0];
  const download = (modelId: string | null) => {
    if (modelId && props.missing.has(modelId) && !props.progress[modelId]) {
      props.onDownloadModel(modelId);
    }
  };
  return (
    <SheetSection
      title={gt`Person cutout & depth`}
      detail={
        shown?.backend
          ? `${shown.backend.toUpperCase()}${shown.latencyMs > 0 ? ` · ${Math.round(shown.latencyMs)} ms` : ""}`
          : null
      }
    >
      <View className="flex-row flex-wrap gap-2">
        {MASK_EFFECTS.map((effect) => {
          const modelId = maskModelFor(effect, settings);
          const active = props.effect === effect;
          return (
            <Pressable
              key={effect}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => {
                void Haptics.selectionAsync();
                if (!active) download(modelId);
                props.onChoose({ effect: active ? "none" : effect });
              }}
              className="min-w-[30%] flex-1 items-center rounded-xl px-2 py-2.5 active:opacity-80"
              style={{
                backgroundColor: active ? "rgba(255,255,255,0.95)" : "rgba(255,255,255,0.1)",
              }}
            >
              <AppText
                className={
                  active ? "text-sm font-semibold text-black" : "text-sm font-semibold text-white"
                }
                numberOfLines={1}
              >
                {maskLabel(effect)}
              </AppText>
              <AppText
                className={active ? "text-xs text-black/70" : "text-xs text-white/60"}
                numberOfLines={1}
              >
                {downloadProgress(props.progress[modelId ?? ""], gt) ??
                  (modelId && props.missing.has(modelId)
                    ? gt`Download`
                    : active
                      ? gt`Tap to turn off`
                      : gt`Ready`)}
              </AppText>
            </Pressable>
          );
        })}
      </View>
      <SheetField label={gt`Depth model`}>
        <Segmented
          options={[
            { value: "depth_v2", label: gt`Depth V2` },
            { value: "depth_v3", label: gt`Depth V3` },
          ]}
          value={settings.depthModelId}
          onChange={(depthModelId) => {
            download(depthModelId);
            props.onUpdateSettings({ depthModelId });
          }}
        />
      </SheetField>
      <SheetField label={gt`Processor for the cutout and the face count`}>
        <ProcessorChoice
          options={NODE_SPECS.vision_model.backends}
          value={settings.visionBackend}
          onChange={(visionBackend) => props.onUpdateSettings({ visionBackend })}
        />
      </SheetField>
      <VisionStatus wanted={props.engine.visionModels} models={props.visionModels} />
      <SheetField label={gt`Edge feather`}>
        <Segmented
          options={levels}
          value={nearestStep(settings.maskFeather, levels)}
          onChange={(maskFeather) => props.onUpdateSettings({ maskFeather })}
        />
      </SheetField>
      <SheetField label={gt`Bokeh blur radius`}>
        <Segmented
          options={levels}
          value={nearestStep(settings.blurRadius, levels)}
          onChange={(blurRadius) => props.onUpdateSettings({ blurRadius })}
        />
      </SheetField>
      <SheetField label={gt`Mask refresh rate`}>
        <Segmented
          options={rates}
          value={nearestStep(settings.visionIntervalMs, rates)}
          onChange={(visionIntervalMs) => props.onUpdateSettings({ visionIntervalMs })}
        />
      </SheetField>
      <SheetToggle
        label={gt`Invert mask / depth`}
        detail={gt`Swap foreground and background if near/far looks reversed`}
        value={settings.invertMask}
        onChange={(invertMask) => props.onUpdateSettings({ invertMask })}
      />
      <SheetToggle
        label={gt`Count faces`}
        detail={gt`Saved with the take. The model is 2.5 MB.`}
        value={
          props.pipelineNames.length > 0
            ? props.engine.visionModels.some((model) => model.id === "face")
            : props.choice.countFaces
        }
        onChange={(countFaces) => {
          if (countFaces) download("face");
          props.onChoose({ countFaces });
        }}
      />
    </SheetSection>
  );
}

function LiveTab(props: TabProps & { readonly missing: ReadonlySet<string> }) {
  const gt = useGT();
  const { settings, engine, liveState } = props;
  const canRun = (liveMode: CameraAiLiveMode, withSettings: CameraAiSettings) => {
    if (!liveModels(liveMode, withSettings).some((modelId) => props.missing.has(modelId))) {
      return true;
    }
    ToastAndroid.show(gt`Download the model first.`, ToastAndroid.SHORT);
    props.onTab("models");
    return false;
  };
  const chooseMode = (liveMode: CameraAiLiveMode) => {
    void Haptics.selectionAsync();
    if (canRun(liveMode, settings)) props.onChoose({ liveMode });
  };
  return (
    <SheetSection
      title={gt`Gemma 4 Live & FastVLM`}
      detail={engine.liveMode === "off" ? null : liveState?.state}
    >
      <Segmented
        options={[
          { value: "off", label: gt`Off` },
          { value: "fastvlm", label: gt`FastVLM` },
          { value: "gemma4", label: gt`Gemma 4` },
          { value: "combo", label: gt`Combo` },
        ]}
        value={engine.liveMode}
        onChange={chooseMode}
      />
      {engine.liveMode !== "off" ? (
        <View className="flex-row flex-wrap gap-2">
          <SheetButton
            label={gt`Describe view`}
            icon="eye"
            tone="primary"
            onPress={props.onDescribe}
          />
          {props.onVoice ? (
            <SheetButton
              label={liveState?.state === "listening" ? gt`Stop listening` : gt`Ask by voice`}
              icon="mic"
              tone="primary"
              onPress={props.onVoice}
            />
          ) : null}
          {engine.settings.keepMemory ? (
            <SheetButton label={gt`Clear memory`} onPress={props.onResetConversation} />
          ) : null}
        </View>
      ) : null}
      <SheetField label={gt`Custom prompt (optional)`}>
        <PromptInput
          value={settings.customPrompt}
          placeholder={gt`e.g. Read any text in view or critique framing`}
          onChange={(customPrompt) => props.onUpdateSettings({ customPrompt })}
        />
      </SheetField>
      <View className="flex-row flex-wrap gap-2">
        {[
          { label: gt`Describe`, text: "" },
          { label: gt`OCR`, text: gt`Read all visible text accurately.` },
          { label: gt`Director`, text: gt`Give one quick framing or lighting tip.` },
        ].map((preset) => (
          <SheetButton
            key={preset.label}
            label={preset.label}
            onPress={() => props.onUpdateSettings({ customPrompt: preset.text })}
          />
        ))}
      </View>
      <SheetField label={gt`Reply output`}>
        <Segmented
          options={[
            { value: "bubble", label: gt`Bubble` },
            { value: "tts", label: gt`Voice` },
            { value: "both", label: gt`Both` },
          ]}
          value={settings.outputMode}
          onChange={(outputMode) => props.onUpdateSettings({ outputMode })}
        />
      </SheetField>
      <SheetField label={gt`Response language`}>
        <LanguageChoice
          value={settings.language}
          onChange={(language) => props.onUpdateSettings({ language })}
        />
      </SheetField>
      <SheetField label={gt`Bubble stay duration`}>
        <Segmented
          options={[
            { value: 4, label: "4s" },
            { value: 8, label: "8s" },
            { value: 15, label: "15s" },
            { value: 0, label: gt`Stay` },
          ]}
          value={settings.bubbleHoldSec}
          onChange={(bubbleHoldSec) => props.onUpdateSettings({ bubbleHoldSec })}
        />
      </SheetField>
      <SheetField label={gt`Voice listen window`}>
        <VoiceWindowChoice
          value={settings.voiceSeconds}
          onChange={(voiceSeconds) => props.onUpdateSettings({ voiceSeconds })}
        />
      </SheetField>
      <SheetField label={gt`FastVLM scout interval`}>
        <ScoutIntervalChoice
          value={settings.scoutIntervalMs}
          onChange={(scoutIntervalMs) => props.onUpdateSettings({ scoutIntervalMs })}
        />
      </SheetField>
      <SheetField label={gt`Max reply length (tokens)`}>
        <ReplyLengthChoice
          value={settings.maxOutputTokens}
          onChange={(maxOutputTokens) => props.onUpdateSettings({ maxOutputTokens })}
        />
      </SheetField>
      <SheetField label={gt`FastVLM processor`}>
        <ProcessorChoice
          options={NODE_SPECS.fastvlm.backends}
          value={settings.fastVlmBackend}
          onChange={(fastVlmBackend) => {
            // The NPU has its own file, so the one that runs now may not be enough.
            if (canRun(props.choice.liveMode, { ...settings, fastVlmBackend })) {
              props.onUpdateSettings({ fastVlmBackend });
            }
          }}
        />
      </SheetField>
      <SheetField label={gt`Gemma 4 processor`}>
        <ProcessorChoice
          options={["gpu", "cpu"]}
          value={settings.gemmaBackend}
          onChange={(gemmaBackend) => props.onUpdateSettings({ gemmaBackend })}
        />
      </SheetField>
      <SheetToggle
        label={gt`Keep conversation memory`}
        detail={gt`Remember earlier camera questions in Gemma 4 until cleared`}
        value={settings.keepMemory}
        onChange={(keepMemory) => props.onUpdateSettings({ keepMemory })}
      />
      <SheetToggle
        label={gt`Save AI notes with takes`}
        detail={gt`Stores the effect, face count and live notes as JSON next to each take`}
        value={settings.sidecarEnabled}
        onChange={(sidecarEnabled) => props.onUpdateSettings({ sidecarEnabled })}
      />
      <SheetToggle
        label={gt`Show timings on the picture`}
        detail={gt`Adds the time each model takes and the brightness to what the picture says is running`}
        value={settings.showDebugStats}
        onChange={(showDebugStats) => props.onUpdateSettings({ showDebugStats })}
      />
    </SheetSection>
  );
}

export function PromptInput(props: {
  readonly value: string;
  readonly placeholder: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <TextInput
      value={props.value}
      onChangeText={props.onChange}
      placeholder={props.placeholder}
      placeholderTextColor="rgba(255,255,255,0.35)"
      className="rounded-xl bg-white/10 px-3 py-2.5 text-sm text-white"
    />
  );
}

export function LanguageChoice(props: {
  readonly value: CameraAiSettings["language"];
  readonly onChange: (value: CameraAiSettings["language"]) => void;
}) {
  const gt = useGT();
  return (
    <Segmented
      options={[
        { value: "auto", label: gt`Auto` },
        { value: "he", label: gt`עברית` },
        { value: "en", label: gt`English` },
      ]}
      value={props.value}
      onChange={props.onChange}
    />
  );
}

export function ScoutIntervalChoice(props: {
  readonly value: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <Segmented
      options={[
        { value: 2000, label: "2s" },
        { value: 3500, label: "3.5s" },
        { value: 6000, label: "6s" },
        { value: 10000, label: "10s" },
      ]}
      value={props.value}
      onChange={props.onChange}
    />
  );
}

export function VoiceWindowChoice(props: {
  readonly value: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <Segmented
      options={[
        { value: 2, label: "2s" },
        { value: 4, label: "4s" },
        { value: 6, label: "6s" },
        { value: 8, label: "8s" },
      ]}
      value={props.value}
      onChange={props.onChange}
    />
  );
}

const REPLY_LENGTHS = [
  { value: 64, label: "64" },
  { value: 160, label: "160" },
  { value: 320, label: "320" },
];

export function ReplyLengthChoice(props: {
  readonly value: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <Segmented
      options={REPLY_LENGTHS}
      value={nearestStep(props.value, REPLY_LENGTHS)}
      onChange={props.onChange}
    />
  );
}

function PhotoTab(props: TabProps & { readonly missing: ReadonlySet<string> }) {
  const gt = useGT();
  const { settings, shots } = props;
  const { painter } = shots;
  const painterProgress =
    painter !== null && typeof painter === "object" ? downloadProgress(painter, gt) : null;
  const upscaleMissing = props.missing.has("esrgan");
  const upscaleProgress = downloadProgress(props.progress.esrgan, gt);
  return (
    <SheetSection title={gt`Snapshot from the camera`}>
      <View className="flex-row gap-2">
        <ShotButton
          label={upscaleProgress ?? (upscaleMissing ? gt`Get ESRGAN` : gt`AI zoom ×4`)}
          busy={(shots.shot?.kind === "zoom" && !shots.shot.result) || upscaleProgress !== null}
          disabled={shots.shot !== null || shots.painting}
          onPress={() => (upscaleMissing ? props.onDownloadModel("esrgan") : shots.zoomIn())}
          icon={<AppSymbol name="arrow.up.left.and.arrow.down.right" size={15} tintColor="white" />}
        />
        {painter !== null ? (
          <ShotButton
            label={
              painterProgress ?? (painter === "missing" ? gt`Get SD (836 MB)` : gt`Paint (SD)`)
            }
            busy={shots.painting || painterProgress !== null}
            disabled={
              painter === "ready" &&
              (shots.shot !== null || shots.words === null || shots.paintingWaits)
            }
            onPress={painter === "missing" ? shots.getPainter : shots.paint}
            icon={<AppSymbol name="wand.and.stars" size={16} tintColor="white" />}
          />
        ) : null}
      </View>
      <AppText className="text-xs text-white/60">
        {painter !== null
          ? gt`The zoom redraws the framed middle of the picture four times larger. SD paints a new picture from words; it does not look at this one.`
          : gt`The zoom redraws the framed middle of the picture four times larger.`}
      </AppText>
      {painter !== null ? (
        <>
          <SheetField label={gt`SD prompt source`}>
            <Segmented
              options={[
                { value: "live", label: gt`Live caption` },
                { value: "custom", label: gt`Custom` },
              ]}
              value={settings.sdPromptSource}
              onChange={(sdPromptSource) => props.onUpdateSettings({ sdPromptSource })}
            />
          </SheetField>
          {settings.sdPromptSource === "custom" ? (
            <PromptInput
              value={settings.sdCustomPrompt}
              placeholder={gt`Prompt for SD generation`}
              onChange={(sdCustomPrompt) => props.onUpdateSettings({ sdCustomPrompt })}
            />
          ) : null}
          {shots.words === null || shots.paintingWaits ? (
            <AppText className="text-xs text-amber-200">
              {shots.paintingWaits
                ? gt`SD can paint when the recording ends.`
                : gt`SD understands only English words.`}
            </AppText>
          ) : null}
          <SheetField label={gt`SD steps`}>
            <Segmented
              options={[
                { value: 8, label: "8" },
                { value: 12, label: "12" },
                { value: 20, label: "20" },
              ]}
              value={settings.sdSteps}
              onChange={(sdSteps) => props.onUpdateSettings({ sdSteps })}
            />
          </SheetField>
        </>
      ) : null}
    </SheetSection>
  );
}

function ShotButton(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const disabled = props.busy || props.disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy: props.busy, disabled }}
      disabled={disabled}
      onPress={props.onPress}
      className="h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-white/15 active:opacity-80"
      style={{ opacity: disabled ? 0.6 : 1 }}
    >
      {props.busy ? <ActivityIndicator color="white" size="small" /> : props.icon}
      <AppText className="text-sm font-semibold text-white">{props.label}</AppText>
    </Pressable>
  );
}

function ModelsTab(props: TabProps) {
  const gt = useGT();
  return (
    <SheetSection title={gt`On-device models`}>
      {props.models.map((model) => {
        const progress = downloadProgress(props.progress[model.id], gt);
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
                {[
                  model.backend,
                  formatModelSize(model.sizeMb),
                  ...(model.runnableNow ? [] : [gt`Download only`]),
                ].join(" · ")}
              </AppText>
            </View>
            {model.downloading || progress !== null ? (
              <AppText className="text-sm font-semibold text-white">{progress ?? "…"}</AppText>
            ) : model.ready ? (
              <SheetButton label={gt`Delete`} onPress={() => props.onDeleteModel(model.id)} />
            ) : (
              <SheetButton
                label={gt`Get`}
                tone="primary"
                onPress={() => props.onDownloadModel(model.id)}
              />
            )}
          </View>
        );
      })}
    </SheetSection>
  );
}
