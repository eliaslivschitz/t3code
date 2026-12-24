import {
  addNode,
  builtInPipeline,
  compilePipelines,
  createPipeline,
  duplicatePipeline,
  maskEffectsFor,
  NODE_SPECS,
  NODE_TYPES,
  removeNode,
  requiredModel,
  toggleWire,
  wireStream,
  type CameraAiPipeline,
  type CameraAiSettings,
  type PipelineNode,
  type PipelineNodeConfig,
  type PipelineNodeType,
  type PipelinePlan,
  type SkippedNode,
  type StreamKind,
  type VisionModelId,
} from "@t3tools/client-runtime/camera/pipelines";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Alert, Pressable, View, type ScrollViewInstance } from "react-native";
import Svg, { Path } from "react-native-svg";

import { AppText } from "../../components/ui/AppText";
import { openStudioAt } from "../studio/openStudio";
import {
  downloadProgress,
  LanguageChoice,
  nearestStep,
  ProcessorChoice,
  PromptInput,
  ReplyLengthChoice,
  ScoutIntervalChoice,
  STRENGTH_STEPS,
  useLevelOptions,
  useMaskLabel,
  useMaskRateOptions,
  useVisionModelLabel,
  VisionStatus,
  VoiceWindowChoice,
} from "./CameraAiLabSheet";
import { CAMERA_COLORS } from "./CameraControls";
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
import type { CameraAiModelInfo, CameraAiModelProgress, CameraAiVisionModel } from "./nativeCamera";

const VISION_MODELS: ReadonlyArray<VisionModelId> = ["selfie", "depth_v2", "depth_v3", "face"];

const NODE_HEIGHT = 48;
const ROW_HEIGHT = 60;
const COLUMN_GAP = 28;
const CANVAS_PADDING = 10;

const STREAM_COLORS: Record<StreamKind, string> = {
  video: "#7CE8FF",
  filter: "#FF8FB1",
  audio: "#FFD60A",
  mask: "#DA8FFF",
  text: "#5CE08C",
  meta: "#FF9F0A",
};

/** Chains of camera, sound, models and outputs; the ones that are started run side by side. */
export function CameraPipelineCanvasSheet(props: {
  readonly pipelines: ReadonlyArray<CameraAiPipeline>;
  readonly activeIds: ReadonlyArray<string>;
  /** What the started pipelines run; null while none is. */
  readonly plan: PipelinePlan | null;
  readonly settings: CameraAiSettings;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly progress: Record<string, CameraAiModelProgress>;
  readonly isModelMissing: (modelId: string) => boolean;
  /** Why the phone could not run the effect that came as code. */
  readonly effectProblem: string | null;
  readonly visionModels: ReadonlyArray<CameraAiVisionModel>;
  readonly dock: CameraDock;
  readonly onSave: (pipeline: CameraAiPipeline) => void;
  readonly onDelete: (id: string) => void;
  readonly onToggle: (id: string) => void;
  readonly canAsk: boolean;
  readonly listening: boolean;
  readonly onDescribe: () => void;
  /** Starts listening, or stops it; null while nothing can hear. */
  readonly onVoice: (() => void) | null;
  readonly onDownloadModel: (modelId: string) => void;
  readonly onOpenLab: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const visionLabel = useVisionModelLabel();
  const [selectedId, setSelectedId] = useState(props.activeIds[0] ?? props.pipelines[0]?.id);
  const [selectedType, setSelectedType] = useState<PipelineNodeType | null>(null);
  const [adding, setAdding] = useState(false);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const canvasTopRef = useRef(0);
  const revealRef = useRef(false);
  const pipeline = props.pipelines.find((item) => item.id === selectedId) ?? props.pipelines[0];
  if (!pipeline) return null;

  const active = props.activeIds.includes(pipeline.id);
  // A stopped pipeline shows what would keep it from running on its own.
  const plan =
    active && props.plan
      ? props.plan
      : compilePipelines([pipeline], [pipeline.id], props.settings, (modelId) =>
          props.isModelMissing(modelId) ? "no-model" : null,
        );
  const skipped = plan.skipped.filter((item) => item.pipelineId === pipeline.id);
  const running = new Set(
    active
      ? plan.running.filter((item) => item.pipelineId === pipeline.id).map((item) => item.type)
      : [],
  );
  const selected = pipeline.nodes.find((item) => item.type === selectedType) ?? null;
  const absent = NODE_TYPES.filter((type) => !pipeline.nodes.some((item) => item.type === type));
  const preset = builtInPipeline(pipeline.id);

  const nameOf = (id: string | undefined) =>
    props.pipelines.find((item) => item.id === id)?.name ?? "";
  const why = (item: SkippedNode) => {
    const node = NODE_SPECS[item.type].label;
    switch (item.reason) {
      case "no-camera":
        return gt`${{ node }} gets no picture. Connect the camera to it.`;
      case "no-output":
        return gt`${{ node }} leads nowhere. Connect it to an output.`;
      case "no-effect":
        if (item.type === "shader_effect") {
          return gt`This effect has no code yet. Ask an agent in a chat to write it.`;
        }
        return gt`${{ node }} changes nothing. Pick what it does to the picture, or connect it to Take notes.`;
      case "waiting":
        return gt`${{ node }} waits for Gemma 4, the only step it is connected to.`;
      case "no-model":
        return gt`${{ node }} needs its model on the phone.`;
      case "failed":
        if (item.type === "shader_effect") {
          return gt`${{ node }} cannot run: ${{ problem: props.effectProblem ?? "" }}`;
        }
        return gt`${{ node }} did not start. Stop and start the pipeline to try again.`;
      case "picture-taken":
        return gt`${{ node }} waits: the picture takes one effect, and ${{
          name:
            item.holderId === item.pipelineId
              ? NODE_SPECS.shader_effect.label
              : nameOf(item.holderId),
        }} has it.`;
      case "busy":
        return gt`${{ node }} waits: ${{ name: nameOf(item.holderId) }} started first and uses it.`;
    }
  };
  /** Where a vision model really runs; "…" while it is starting. */
  const visionProcessor = (modelId: string | null) =>
    props.visionModels.find((model) => model.id === modelId)?.backend?.toUpperCase() ?? "…";
  const select = (id: string | undefined) => {
    setSelectedId(id);
    setSelectedType(null);
    setAdding(false);
  };
  const append = (created: CameraAiPipeline) => {
    props.onSave(created);
    select(created.id);
  };
  const remove = () => {
    if (active) props.onToggle(pipeline.id);
    props.onDelete(pipeline.id);
    select(props.pipelines[0]?.id);
  };
  const askToRemove = () =>
    Alert.alert(gt`Delete this pipeline?`, pipeline.name, [
      { text: gt`Cancel`, style: "cancel" },
      { text: gt`Delete`, style: "destructive", onPress: remove },
    ]);

  return (
    <CameraSheet
      title={gt`AI Canvas`}
      closeLabel={gt`Close AI Canvas`}
      dock={props.dock}
      contentRef={scrollRef}
      onClose={props.onClose}
      action={<SheetButton label={gt`AI Lab`} icon="wand.and.stars" onPress={props.onOpenLab} />}
      tabs={
        <SheetTabs
          value={pipeline.id}
          onChange={select}
          tabs={props.pipelines.map((item) => ({
            value: item.id,
            label: item.name,
            on: props.activeIds.includes(item.id),
          }))}
        />
      }
    >
      <View className="flex-row flex-wrap gap-2 pt-2">
        <SheetButton
          label={active ? gt`Stop` : gt`Start`}
          icon={active ? "stop.fill" : "play.fill"}
          tone={active ? "active" : "primary"}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onToggle(pipeline.id);
          }}
        />
        {absent.length > 0 ? (
          <SheetButton
            label={adding ? gt`Cancel` : gt`Add a step`}
            onPress={() => setAdding(!adding)}
          />
        ) : null}
        <SheetButton
          label={gt`New`}
          icon="plus"
          onPress={() => append(createPipeline(props.pipelines))}
        />
        <SheetButton label={gt`Duplicate`} onPress={() => append(duplicatePipeline(pipeline))} />
        {!preset ? (
          <SheetButton label={gt`Delete`} tone="danger" onPress={askToRemove} />
        ) : preset !== pipeline ? (
          <SheetButton label={gt`Reset`} onPress={() => props.onSave(preset)} />
        ) : null}
        <SheetButton
          label={gt`Open studio`}
          onPress={() => openStudioAt({ feature: "camera", at: pipeline.id })}
        />
      </View>

      {adding ? (
        <View className="mt-2 flex-row flex-wrap gap-2 rounded-xl bg-white/5 p-2">
          {absent.map((type) => (
            <SheetButton
              key={type}
              label={NODE_SPECS[type].label}
              onPress={() => {
                props.onSave(addNode(pipeline, type));
                setSelectedType(type);
                setAdding(false);
              }}
            />
          ))}
        </View>
      ) : null}

      {props.plan && props.plan.running.length > 0 ? (
        <AppText className="pt-2 text-xs text-white/70">
          {gt`Running now: ${{
            steps: [
              ...props.plan.visionModels.map(
                ({ id }) => `${visionLabel(id)} (${visionProcessor(id)})`,
              ),
              ...props.plan.running
                .filter((item) => item.type !== "vision_model")
                .map((item) => `${NODE_SPECS[item.type].label} (${item.backend.toUpperCase()})`),
            ].join(", "),
          }}`}
        </AppText>
      ) : null}
      {props.plan ? (
        <VisionStatus wanted={props.plan.visionModels} models={props.visionModels} />
      ) : null}
      {props.plan && props.canAsk ? (
        <View className="flex-row gap-2 pt-2">
          <SheetButton
            label={gt`Describe view`}
            icon="eye"
            tone="primary"
            onPress={props.onDescribe}
          />
          {props.onVoice ? (
            <SheetButton
              label={props.listening ? gt`Stop listening` : gt`Ask by voice`}
              icon="mic"
              tone="primary"
              onPress={props.onVoice}
            />
          ) : null}
        </View>
      ) : null}
      {skipped.map((item) => (
        <View key={item.type} className="mt-2 flex-row items-center gap-2">
          <AppText className="flex-1 text-sm text-amber-200">{why(item)}</AppText>
          {item.modelId ? <ModelDownload {...props} modelId={item.modelId} /> : null}
        </View>
      ))}

      <PipelineCanvas
        onTop={(top) => {
          canvasTopRef.current = top;
        }}
        pipeline={pipeline}
        selectedType={selected?.type ?? null}
        badge={(item) => {
          if (item.type === "vision_model" && running.has(item.type)) {
            return visionProcessor(requiredModel(item));
          }
          return NODE_SPECS[item.type].column === 1 ? item.backend.toUpperCase() : null;
        }}
        isRunning={(type) => running.has(type)}
        isBlocked={(type) => skipped.some((item) => item.type === type)}
        onSelect={(type) => {
          void Haptics.selectionAsync();
          setSelectedType(type === selectedType ? null : type);
          revealRef.current = type !== selectedType;
        }}
      />

      {selected ? (
        <View
          key={selected.type}
          onLayout={() => {
            // The panel is short: the canvas moves to its top, which brings the settings into view.
            if (revealRef.current) scrollRef.current?.scrollTo({ y: canvasTopRef.current });
            revealRef.current = false;
          }}
        >
          <NodeSettings
            node={selected}
            settings={props.settings}
            connections={
              <Connections
                pipeline={pipeline}
                type={selected.type}
                onToggle={(other) => {
                  const next = toggleWire(pipeline, selected.type, other);
                  if (next) props.onSave(next);
                }}
              />
            }
            onChange={(patch) =>
              props.onSave({
                ...pipeline,
                nodes: pipeline.nodes.map((item) =>
                  item.type === selected.type ? { ...item, ...patch } : item,
                ),
              })
            }
            onRemove={() => {
              props.onSave(removeNode(pipeline, selected.type));
              setSelectedType(null);
            }}
          />
        </View>
      ) : (
        <View className="gap-3 pt-3">
          <AppText className="text-sm text-white/60">
            {gt`Tap a step to change its settings and what it is connected to.`}
          </AppText>
          {preset ? null : (
            <SheetField label={gt`Pipeline name`}>
              <PromptInput
                value={pipeline.name}
                placeholder={gt`Pipeline name`}
                onChange={(name) => props.onSave({ ...pipeline, name })}
              />
            </SheetField>
          )}
        </View>
      )}
    </CameraSheet>
  );
}

function ModelDownload(props: {
  readonly modelId: string;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly progress: Record<string, CameraAiModelProgress>;
  readonly onDownloadModel: (modelId: string) => void;
}) {
  const gt = useGT();
  const model = props.models.find((item) => item.id === props.modelId);
  const progress = downloadProgress(props.progress[props.modelId], gt);
  if (progress !== null || model?.downloading) {
    return <AppText className="text-sm font-semibold text-white">{progress ?? "…"}</AppText>;
  }
  return (
    <SheetButton
      label={gt`Download`}
      tone="primary"
      onPress={() => props.onDownloadModel(props.modelId)}
    />
  );
}

interface NodeBox {
  readonly x: number;
  readonly y: number;
}

/** Inputs on the left, models in the middle, outputs on the right, each column centred. */
function layoutNodes(pipeline: CameraAiPipeline, nodeWidth: number) {
  const columns = [0, 1, 2].map((column) =>
    NODE_TYPES.filter(
      (type) =>
        NODE_SPECS[type].column === column && pipeline.nodes.some((item) => item.type === type),
    ),
  );
  const rows = Math.max(1, ...columns.map((column) => column.length));
  const boxes = new Map<PipelineNodeType, NodeBox>();
  columns.forEach((column, index) =>
    column.forEach((type, row) =>
      boxes.set(type, {
        x: CANVAS_PADDING + index * (nodeWidth + COLUMN_GAP),
        y: CANVAS_PADDING + (row + (rows - column.length) / 2) * ROW_HEIGHT,
      }),
    ),
  );
  return { boxes, height: rows * ROW_HEIGHT - (ROW_HEIGHT - NODE_HEIGHT) + CANVAS_PADDING * 2 };
}

function wirePath(from: NodeBox, to: NodeBox, nodeWidth: number): string {
  const startX = from.x + nodeWidth;
  const startY = from.y + NODE_HEIGHT / 2;
  const endY = to.y + NODE_HEIGHT / 2;
  // Two steps in one column are joined around their right side.
  if (from.x === to.x) {
    const bend = startX + COLUMN_GAP * 0.8;
    return `M ${startX} ${startY} C ${bend} ${startY}, ${bend} ${endY}, ${startX} ${endY}`;
  }
  const bend = Math.max(COLUMN_GAP, (to.x - startX) * 0.5);
  return `M ${startX} ${startY} C ${startX + bend} ${startY}, ${to.x - bend} ${endY}, ${to.x} ${endY}`;
}

function PipelineCanvas(props: {
  readonly onTop: (top: number) => void;
  readonly pipeline: CameraAiPipeline;
  readonly selectedType: PipelineNodeType | null;
  readonly badge: (node: PipelineNode) => string | null;
  readonly isRunning: (type: PipelineNodeType) => boolean;
  readonly isBlocked: (type: PipelineNodeType) => boolean;
  readonly onSelect: (type: PipelineNodeType) => void;
}) {
  const [width, setWidth] = useState(0);
  const nodeWidth = Math.floor((width - CANVAS_PADDING * 2 - COLUMN_GAP * 2) / 3);
  const { boxes, height } = layoutNodes(props.pipeline, nodeWidth);
  const enabled = new Set(
    props.pipeline.nodes.filter((item) => item.enabled).map((item) => item.type),
  );
  return (
    <View
      className="mt-3 overflow-hidden rounded-2xl bg-[#0b0d12]"
      // The wires are drawn left to right, so the steps stay in that order in Hebrew too.
      style={{ height, direction: "ltr" }}
      onLayout={(event) => {
        setWidth(event.nativeEvent.layout.width);
        props.onTop(event.nativeEvent.layout.y);
      }}
    >
      {width > 0 ? (
        <>
          <Svg width={width} height={height} style={{ position: "absolute" }}>
            {props.pipeline.wires.map((wire) => {
              const from = boxes.get(wire.from);
              const to = boxes.get(wire.to);
              const stream = wireStream(wire.from, wire.to);
              if (!from || !to || !stream) return null;
              const live = enabled.has(wire.from) && enabled.has(wire.to);
              return (
                <Path
                  key={`${wire.from}-${wire.to}`}
                  d={wirePath(from, to, nodeWidth)}
                  stroke={STREAM_COLORS[stream]}
                  strokeOpacity={live ? 0.9 : 0.25}
                  strokeWidth={2}
                  fill="none"
                />
              );
            })}
          </Svg>
          {props.pipeline.nodes.map((item) => {
            const box = boxes.get(item.type);
            if (!box) return null;
            const selected = item.type === props.selectedType;
            const badge = props.badge(item);
            return (
              <Pressable
                key={item.type}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: !item.enabled }}
                onPress={() => props.onSelect(item.type)}
                className="absolute justify-center rounded-xl px-2 active:opacity-80"
                style={{
                  left: box.x,
                  top: box.y,
                  width: nodeWidth,
                  height: NODE_HEIGHT,
                  borderWidth: selected ? 2 : 1,
                  borderColor: selected
                    ? "white"
                    : props.isBlocked(item.type)
                      ? CAMERA_COLORS.warn
                      : props.isRunning(item.type)
                        ? CAMERA_COLORS.ok
                        : "rgba(255,255,255,0.2)",
                  backgroundColor: "#1a1e28",
                }}
              >
                <AppText
                  className="text-xs font-semibold text-white"
                  style={{ opacity: item.enabled ? 1 : 0.4 }}
                  numberOfLines={1}
                >
                  {NODE_SPECS[item.type].label}
                </AppText>
                {badge ? (
                  <AppText className="text-[11px] text-white/60" numberOfLines={1}>
                    {badge}
                  </AppText>
                ) : null}
              </Pressable>
            );
          })}
        </>
      ) : null}
    </View>
  );
}

/** Every step this one can be joined to; a lit one is connected. */
function Connections(props: {
  readonly pipeline: CameraAiPipeline;
  readonly type: PipelineNodeType;
  readonly onToggle: (type: PipelineNodeType) => void;
}) {
  const gt = useGT();
  const streams: Record<StreamKind, string> = {
    video: gt`picture`,
    filter: gt`filter`,
    audio: gt`sound`,
    mask: gt`cutout`,
    text: gt`text`,
    meta: gt`face count`,
  };
  const options = props.pipeline.nodes.flatMap((item) => {
    const out = wireStream(props.type, item.type);
    const stream = out ?? wireStream(item.type, props.type);
    return stream && item.type !== props.type
      ? [{ type: item.type, out: out !== null, stream }]
      : [];
  });
  if (options.length === 0) return null;
  return (
    <SheetField label={gt`Connected to`}>
      <View className="flex-row flex-wrap gap-2">
        {options.map((option) => {
          const [from, to] = option.out ? [props.type, option.type] : [option.type, props.type];
          const on = props.pipeline.wires.some((wire) => wire.from === from && wire.to === to);
          return (
            <Pressable
              key={option.type}
              accessibilityRole="switch"
              accessibilityState={{ checked: on }}
              onPress={() => props.onToggle(option.type)}
              className="h-9 flex-row items-center gap-1.5 rounded-full px-3 active:opacity-70"
              style={{ backgroundColor: on ? "rgba(255,255,255,0.92)" : "rgba(255,255,255,0.1)" }}
            >
              <View
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: STREAM_COLORS[option.stream] }}
              />
              <AppText className={on ? "text-sm font-semibold text-black" : "text-sm text-white"}>
                {`${option.out ? "→" : "←"} ${NODE_SPECS[option.type].label} · ${streams[option.stream]}`}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </SheetField>
  );
}

function NodeSettings(props: {
  readonly node: PipelineNode;
  readonly settings: CameraAiSettings;
  readonly connections: ReactNode;
  readonly onChange: (patch: Partial<PipelineNode>) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { node, settings } = props;
  const spec = NODE_SPECS[node.type];
  const configure = (patch: PipelineNodeConfig) =>
    props.onChange({ config: { ...node.config, ...patch } });
  return (
    <SheetSection title={spec.label}>
      {props.connections}
      {spec.backends.length > 1 ? (
        <SheetField label={gt`Processor`}>
          <ProcessorChoice
            options={spec.backends}
            value={node.backend}
            onChange={(backend) => props.onChange({ backend })}
          />
        </SheetField>
      ) : null}
      {node.type === "shader_effect" ? (
        <FilterConfig config={node.config} settings={settings} onChange={configure} />
      ) : null}
      {node.type === "vision_model" ? (
        <VisionConfig node={node} settings={settings} onChange={configure} />
      ) : null}
      {node.type === "fastvlm" || node.type === "gemma4" ? (
        <LiveConfig node={node} settings={settings} onChange={configure} />
      ) : null}
      {node.type === "mic_audio" ? (
        <>
          <AppText className="text-xs text-white/60">
            {gt`Gemma 4 listens when you tap Ask. During a take the recording has the microphone.`}
          </AppText>
          <SheetField label={gt`Voice listen window`}>
            <VoiceWindowChoice
              value={node.config.voiceSeconds ?? settings.voiceSeconds}
              onChange={(voiceSeconds) => configure({ voiceSeconds })}
            />
          </SheetField>
        </>
      ) : null}
      {node.type === "tts_out" ? (
        <AppText className="text-xs text-white/60">
          {gt`Speaks the answers to Describe and Ask. FastVLM's own notes stay silent.`}
        </AppText>
      ) : null}
      {node.type === "bubble_out" ? (
        <SheetField label={gt`Bubble stay duration`}>
          <Segmented
            options={[
              { value: 4, label: "4s" },
              { value: 8, label: "8s" },
              { value: 15, label: "15s" },
              { value: 0, label: gt`Stay` },
            ]}
            value={node.config.bubbleHoldSec ?? settings.bubbleHoldSec}
            onChange={(bubbleHoldSec) => configure({ bubbleHoldSec })}
          />
        </SheetField>
      ) : null}
      <SheetToggle
        label={gt`Step is on`}
        value={node.enabled}
        onChange={(enabled) => props.onChange({ enabled })}
      />
      <View className="flex-row">
        <SheetButton label={gt`Remove step`} tone="danger" onPress={props.onRemove} />
      </View>
    </SheetSection>
  );
}

interface ConfigProps {
  readonly settings: CameraAiSettings;
  readonly onChange: (patch: PipelineNodeConfig) => void;
}

function FilterConfig(props: ConfigProps & { readonly config: PipelineNodeConfig }) {
  const gt = useGT();
  const levels = useLevelOptions();
  const { config, settings } = props;
  const filter = config.shaderEffect ?? "night";
  return (
    <>
      <SheetField label={gt`Filter`}>
        <Segmented
          options={[
            { value: "night", label: gt`Night` },
            { value: "film", label: gt`Film` },
            { value: "edge", label: gt`Sketch` },
            { value: "own", label: gt`Your own` },
          ]}
          value={filter}
          onChange={(shaderEffect) => props.onChange({ shaderEffect })}
        />
      </SheetField>
      {filter === "own" ? (
        <AppText className="text-xs text-white/60">
          {gt`Ask an agent in a chat for what the picture should look like. It writes the effect here, and the picture shows it at once.`}
        </AppText>
      ) : null}
      <SheetField label={gt`Effect strength`}>
        <Segmented
          options={STRENGTH_STEPS}
          value={nearestStep(config.strength ?? settings.strength, STRENGTH_STEPS)}
          onChange={(strength) => props.onChange({ strength })}
        />
      </SheetField>
      {filter === "night" ? (
        <SheetField label={gt`Night denoise smoothing`}>
          <Segmented
            options={levels}
            value={nearestStep(config.nightDenoise ?? settings.nightDenoise, levels)}
            onChange={(nightDenoise) => props.onChange({ nightDenoise })}
          />
        </SheetField>
      ) : null}
    </>
  );
}

function VisionConfig(props: ConfigProps & { readonly node: PipelineNode }) {
  const gt = useGT();
  const levels = useLevelOptions();
  const rates = useMaskRateOptions();
  const maskLabel = useMaskLabel();
  const modelLabel = useVisionModelLabel();
  const { settings } = props;
  const { config } = props.node;
  const modelId = config.visionModelId ?? "selfie";
  const effects = maskEffectsFor(modelId);
  return (
    <>
      <SheetField label={gt`Vision model`}>
        <Segmented
          options={VISION_MODELS.map((value) => ({ value, label: modelLabel(value) }))}
          value={modelId}
          onChange={(visionModelId) => {
            const next = maskEffectsFor(visionModelId);
            props.onChange({
              visionModelId,
              maskEffect: next.find((effect) => effect === config.maskEffect) ?? next[0] ?? "none",
            });
          }}
        />
      </SheetField>
      {effects.length > 0 ? (
        <>
          <SheetField label={gt`What it does to the picture`}>
            <View className="flex-row flex-wrap gap-2">
              {effects.map((effect) => (
                <SheetButton
                  key={effect}
                  label={maskLabel(effect)}
                  tone={config.maskEffect === effect ? "primary" : "plain"}
                  onPress={() => props.onChange({ maskEffect: effect })}
                />
              ))}
              <SheetButton
                label={gt`Nothing`}
                tone={(config.maskEffect ?? "none") === "none" ? "primary" : "plain"}
                onPress={() => props.onChange({ maskEffect: "none" })}
              />
            </View>
          </SheetField>
          <SheetField label={gt`Edge feather`}>
            <Segmented
              options={levels}
              value={nearestStep(config.maskFeather ?? settings.maskFeather, levels)}
              onChange={(maskFeather) => props.onChange({ maskFeather })}
            />
          </SheetField>
          <SheetField label={gt`Bokeh blur radius`}>
            <Segmented
              options={levels}
              value={nearestStep(config.blurRadius ?? settings.blurRadius, levels)}
              onChange={(blurRadius) => props.onChange({ blurRadius })}
            />
          </SheetField>
          <SheetToggle
            label={gt`Invert mask / depth`}
            value={config.invertMask ?? settings.invertMask}
            onChange={(invertMask) => props.onChange({ invertMask })}
          />
        </>
      ) : null}
      <SheetField label={gt`Refresh rate`}>
        <Segmented
          options={rates}
          value={nearestStep(config.visionIntervalMs ?? settings.visionIntervalMs, rates)}
          onChange={(visionIntervalMs) => props.onChange({ visionIntervalMs })}
        />
      </SheetField>
    </>
  );
}

function LiveConfig(props: ConfigProps & { readonly node: PipelineNode }) {
  const gt = useGT();
  const { settings, onChange } = props;
  const { type, config } = props.node;
  return (
    <>
      {type === "fastvlm" ? (
        <AppText className="text-xs text-white/60">
          {gt`The prompt is for Describe. While Gemma 4 runs, its prompt, language and reply length count for both.`}
        </AppText>
      ) : null}
      <SheetField label={gt`Custom prompt (optional)`}>
        <PromptInput
          value={config.prompt ?? ""}
          placeholder={settings.customPrompt || gt`e.g. Read any text in view or critique framing`}
          onChange={(prompt) => onChange({ prompt })}
        />
      </SheetField>
      <SheetField label={gt`Response language`}>
        <LanguageChoice
          value={config.language ?? settings.language}
          onChange={(language) => onChange({ language })}
        />
      </SheetField>
      <SheetField label={gt`Max reply length (tokens)`}>
        <ReplyLengthChoice
          value={config.maxOutputTokens ?? settings.maxOutputTokens}
          onChange={(maxOutputTokens) => onChange({ maxOutputTokens })}
        />
      </SheetField>
      {type === "fastvlm" ? (
        <SheetField label={gt`FastVLM scout interval`}>
          <ScoutIntervalChoice
            value={config.scoutIntervalMs ?? settings.scoutIntervalMs}
            onChange={(scoutIntervalMs) => onChange({ scoutIntervalMs })}
          />
        </SheetField>
      ) : (
        <SheetToggle
          label={gt`Keep conversation memory`}
          value={config.keepMemory ?? settings.keepMemory}
          onChange={(keepMemory) => onChange({ keepMemory })}
        />
      )}
    </>
  );
}
