/* oxlint-disable t3code/no-untranslated-copy -- preset and model names are saved inside the user's pipelines */
import type { CameraAiSettings } from "./cameraAiSettings";
import type { CameraAiEffect, CameraAiLiveMode } from "./nativeCamera";

export type ComputeBackend = "npu" | "gpu" | "cpu";
export type StreamKind = "video" | "filter" | "audio" | "mask" | "text" | "meta";
export type VisionModelId = "selfie" | "depth_v2" | "depth_v3" | "face";
export type ShaderEffect = "night" | "film" | "edge";
export type MaskEffect = Exclude<CameraAiEffect, ShaderEffect | "none">;

export type PipelineNodeType =
  | "camera_video"
  | "mic_audio"
  | "shader_effect"
  | "vision_model"
  | "fastvlm"
  | "gemma4"
  | "preview_out"
  | "bubble_out"
  | "tts_out"
  | "sidecar_out";

/** Unset fields follow the AI Lab settings. */
export interface PipelineNodeConfig {
  readonly shaderEffect?: ShaderEffect;
  readonly strength?: number;
  readonly nightDenoise?: number;
  readonly visionModelId?: VisionModelId;
  readonly maskEffect?: MaskEffect | "none";
  readonly maskFeather?: number;
  readonly blurRadius?: number;
  readonly invertMask?: boolean;
  readonly visionIntervalMs?: number;
  readonly prompt?: string;
  readonly language?: CameraAiSettings["language"];
  readonly maxOutputTokens?: number;
  readonly scoutIntervalMs?: number;
  readonly keepMemory?: boolean;
  readonly voiceSeconds?: number;
  readonly bubbleHoldSec?: number;
}

/** A pipeline holds at most one node of each type, so the type is also the node's id. */
export interface PipelineNode {
  readonly type: PipelineNodeType;
  readonly enabled: boolean;
  readonly backend: ComputeBackend;
  readonly config: PipelineNodeConfig;
}

export interface PipelineWire {
  readonly from: PipelineNodeType;
  readonly to: PipelineNodeType;
}

export interface CameraAiPipeline {
  readonly id: string;
  readonly name: string;
  readonly nodes: ReadonlyArray<PipelineNode>;
  readonly wires: ReadonlyArray<PipelineWire>;
}

export interface NodeSpec {
  readonly label: string;
  readonly column: 0 | 1 | 2;
  readonly inputs: ReadonlyArray<StreamKind>;
  readonly outputs: ReadonlyArray<StreamKind>;
  /** What the user may pick, best first. Empty: the phone picks the processor by itself. */
  readonly backends: ReadonlyArray<ComputeBackend>;
}

export const NODE_SPECS: Record<PipelineNodeType, NodeSpec> = {
  camera_video: { label: "Camera", column: 0, inputs: [], outputs: ["video"], backends: ["gpu"] },
  mic_audio: { label: "Microphone", column: 0, inputs: [], outputs: ["audio"], backends: ["cpu"] },
  shader_effect: {
    label: "Filter",
    column: 1,
    inputs: ["video"],
    // Only the picture gets a filter; the models always see what the camera sees.
    outputs: ["filter"],
    backends: ["gpu"],
  },
  vision_model: {
    label: "Vision",
    column: 1,
    inputs: ["video"],
    outputs: ["mask", "meta"],
    backends: [],
  },
  fastvlm: {
    label: "FastVLM",
    column: 1,
    inputs: ["video"],
    outputs: ["text"],
    backends: ["npu", "gpu", "cpu"],
  },
  gemma4: {
    label: "Gemma 4",
    column: 1,
    inputs: ["video", "audio", "text"],
    outputs: ["text"],
    backends: ["gpu", "cpu"],
  },
  preview_out: {
    label: "Picture",
    column: 2,
    inputs: ["mask", "filter", "video"],
    outputs: [],
    backends: ["gpu"],
  },
  bubble_out: { label: "Bubble", column: 2, inputs: ["text"], outputs: [], backends: ["cpu"] },
  tts_out: { label: "Voice", column: 2, inputs: ["text"], outputs: [], backends: ["cpu"] },
  sidecar_out: {
    label: "Take notes",
    column: 2,
    inputs: ["text", "meta"],
    outputs: [],
    backends: ["cpu"],
  },
};

export const NODE_TYPES = Object.keys(NODE_SPECS) as ReadonlyArray<PipelineNodeType>;

const SELFIE_MASKS = ["subjectBlur", "subjectPop", "subjectStudio"] as const;
const DEPTH_MASKS = ["depthBokeh", "depthSpotlight", "depthMap"] as const;

/** What the camera engine is told to run, whether it was chosen by hand or by the pipelines. */
export interface CameraAiEngine {
  readonly settings: CameraAiSettings;
  readonly effect: CameraAiEffect;
  readonly visionModelId: VisionModelId | null;
  readonly liveMode: CameraAiLiveMode;
}

/** What the user turned on in the AI Lab. */
export interface CameraAiChoice {
  readonly effect: CameraAiEffect;
  readonly countFaces: boolean;
  readonly liveMode: CameraAiLiveMode;
}

export function maskModelFor(
  effect: CameraAiEffect,
  settings: CameraAiSettings,
): VisionModelId | null {
  if (SELFIE_MASKS.some((mask) => mask === effect)) return "selfie";
  return DEPTH_MASKS.some((mask) => mask === effect) ? settings.depthModelId : null;
}

export const LIVE_MODELS: Record<CameraAiLiveMode, ReadonlyArray<string>> = {
  off: [],
  fastvlm: ["fastvlm"],
  gemma4: ["gemma4"],
  combo: ["fastvlm", "gemma4"],
};

/** The choice that is left once a model is deleted, or could not be downloaded or started. */
export function choiceWithoutModel(
  choice: CameraAiChoice,
  modelId: string,
  settings: CameraAiSettings,
): CameraAiChoice {
  return {
    effect: maskModelFor(choice.effect, settings) === modelId ? "none" : choice.effect,
    countFaces: choice.countFaces && modelId !== "face",
    liveMode: LIVE_MODELS[choice.liveMode].includes(modelId) ? "off" : choice.liveMode,
  };
}

/** An effect whose model is still downloading waits for it and then turns on. */
export function engineForChoice(
  choice: CameraAiChoice,
  settings: CameraAiSettings,
  isModelMissing: (modelId: string) => boolean,
): CameraAiEngine {
  const wanted =
    maskModelFor(choice.effect, settings) ?? (choice.countFaces ? ("face" as const) : null);
  const missing = wanted !== null && isModelMissing(wanted);
  return {
    settings,
    effect: missing && wanted !== "face" ? "none" : choice.effect,
    visionModelId: missing ? null : wanted,
    liveMode: choice.liveMode,
  };
}

/** A person mask cannot drive a depth effect, or the other way round. */
export function maskEffectsFor(modelId: VisionModelId): ReadonlyArray<MaskEffect> {
  if (modelId === "face") return [];
  return modelId === "selfie" ? SELFIE_MASKS : DEPTH_MASKS;
}

const DEFAULT_CONFIG: Partial<Record<PipelineNodeType, PipelineNodeConfig>> = {
  shader_effect: { shaderEffect: "night" },
  vision_model: { visionModelId: "selfie", maskEffect: "subjectBlur" },
};

function node(
  type: PipelineNodeType,
  config: PipelineNodeConfig = DEFAULT_CONFIG[type] ?? {},
): PipelineNode {
  return { type, enabled: true, backend: NODE_SPECS[type].backends[0] ?? "npu", config };
}

function wires(
  ...pairs: ReadonlyArray<readonly [PipelineNodeType, PipelineNodeType]>
): ReadonlyArray<PipelineWire> {
  return pairs.map(([from, to]) => ({ from, to }));
}

export const BUILT_IN_PIPELINES: ReadonlyArray<CameraAiPipeline> = [
  {
    id: "builtin-portrait",
    name: "Portrait blur",
    nodes: [
      node("camera_video"),
      node("vision_model", { visionModelId: "selfie", maskEffect: "subjectBlur" }),
      node("preview_out"),
      node("sidecar_out"),
    ],
    wires: wires(
      ["camera_video", "vision_model"],
      ["vision_model", "preview_out"],
      ["vision_model", "sidecar_out"],
    ),
  },
  {
    id: "builtin-depth",
    name: "Cinema depth",
    nodes: [
      node("camera_video"),
      node("vision_model", {
        visionModelId: "depth_v2",
        maskEffect: "depthBokeh",
        blurRadius: 0.75,
        visionIntervalMs: 120,
      }),
      node("preview_out"),
      node("sidecar_out"),
    ],
    wires: wires(
      ["camera_video", "vision_model"],
      ["vision_model", "preview_out"],
      ["vision_model", "sidecar_out"],
    ),
  },
  {
    id: "builtin-night",
    name: "Night boost",
    nodes: [
      node("camera_video"),
      node("shader_effect", { shaderEffect: "night", strength: 0.75 }),
      node("preview_out"),
    ],
    wires: wires(["camera_video", "shader_effect"], ["shader_effect", "preview_out"]),
  },
  {
    id: "builtin-creator",
    name: "Film + face count",
    nodes: [
      node("camera_video"),
      node("shader_effect", { shaderEffect: "film", strength: 0.65 }),
      node("vision_model", { visionModelId: "face", maskEffect: "none", visionIntervalMs: 180 }),
      node("preview_out"),
      node("sidecar_out"),
    ],
    wires: wires(
      ["camera_video", "shader_effect"],
      ["camera_video", "vision_model"],
      ["shader_effect", "preview_out"],
      ["vision_model", "sidecar_out"],
    ),
  },
  {
    id: "builtin-scout",
    name: "Live scout",
    nodes: [
      node("camera_video"),
      node("fastvlm", { language: "he", maxOutputTokens: 96, scoutIntervalMs: 3500 }),
      node("bubble_out"),
      node("sidecar_out"),
    ],
    wires: wires(
      ["camera_video", "fastvlm"],
      ["fastvlm", "bubble_out"],
      ["fastvlm", "sidecar_out"],
    ),
  },
  {
    id: "builtin-director",
    name: "Voice director",
    nodes: [
      node("camera_video"),
      node("mic_audio"),
      node("fastvlm", { scoutIntervalMs: 3500 }),
      node("gemma4", {
        language: "he",
        keepMemory: true,
        prompt: "Give one quick framing or lighting tip.",
      }),
      node("bubble_out"),
      node("tts_out"),
      node("sidecar_out"),
    ],
    wires: wires(
      ["camera_video", "fastvlm"],
      ["camera_video", "gemma4"],
      ["mic_audio", "gemma4"],
      ["fastvlm", "gemma4"],
      ["gemma4", "bubble_out"],
      ["gemma4", "tts_out"],
      ["gemma4", "sidecar_out"],
    ),
  },
];

const BUILT_IN_BY_ID = new Map(BUILT_IN_PIPELINES.map((pipeline) => [pipeline.id, pipeline]));

export function builtInPipeline(id: string): CameraAiPipeline | undefined {
  return BUILT_IN_BY_ID.get(id);
}

export function wireStream(from: PipelineNodeType, to: PipelineNodeType): StreamKind | null {
  const inputs = NODE_SPECS[to].inputs;
  return NODE_SPECS[from].outputs.find((stream) => inputs.includes(stream)) ?? null;
}

function isPipeline(value: unknown): value is CameraAiPipeline {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<CameraAiPipeline>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    Array.isArray(candidate.nodes) &&
    Array.isArray(candidate.wires)
  );
}

/** Saved pipelines may come from an app version with other nodes; what this one cannot run is dropped. */
export function restorePipelines(saved: unknown): ReadonlyArray<CameraAiPipeline> {
  const known = (Array.isArray(saved) ? saved.filter(isPipeline) : []).map((pipeline) => {
    const nodes = pipeline.nodes.filter((item) => Object.hasOwn(NODE_SPECS, item.type));
    const types = new Set(nodes.map((item) => item.type));
    return {
      ...pipeline,
      nodes,
      wires: pipeline.wires.filter(
        (wire) => types.has(wire.from) && types.has(wire.to) && wireStream(wire.from, wire.to),
      ),
    };
  });
  const byId = new Map(known.map((pipeline) => [pipeline.id, pipeline]));
  return [
    ...BUILT_IN_PIPELINES.map((preset) => byId.get(preset.id) ?? preset),
    ...known.filter((pipeline) => !builtInPipeline(pipeline.id)),
  ];
}

/** What is worth saving: the user's own pipelines and the presets they changed. */
export function pipelinesToSave(
  pipelines: ReadonlyArray<CameraAiPipeline>,
): ReadonlyArray<CameraAiPipeline> {
  return pipelines.filter((pipeline) => builtInPipeline(pipeline.id) !== pipeline);
}

/** The phone runs one of each at a time; the pipeline that was started first keeps it. */
type Slot = "picture" | "vision" | "fastvlm" | "gemma4";

export type ModelProblem = "no-model" | "failed";
export type SkipReason =
  | ModelProblem
  | "no-camera"
  | "no-output"
  /** Wired to the picture, but set to change nothing in it. */
  | "no-effect"
  /** Its text goes only to Gemma, and Gemma does not run here. */
  | "waiting"
  | "busy";

export interface PipelineNodeRef {
  readonly pipelineId: string;
  readonly type: PipelineNodeType;
}

export interface RunningNode extends PipelineNodeRef {
  /** Null while the phone picks the processor by itself. */
  readonly backend: ComputeBackend | null;
}

export interface SkippedNode extends PipelineNodeRef {
  readonly reason: SkipReason;
  readonly modelId?: string;
  /** The started pipeline that already uses this part of the phone. */
  readonly holderId?: string;
}

export interface PipelinePlan extends CameraAiEngine {
  /** Which models the bubble shows, as observations name them. */
  readonly bubbleSources: ReadonlyArray<string>;
  /** The microphone is wired into Gemma, so it can be asked by voice. */
  readonly voice: boolean;
  readonly running: ReadonlyArray<RunningNode>;
  readonly skipped: ReadonlyArray<SkippedNode>;
}

export function requiredModel(item: PipelineNode): string | null {
  if (item.type === "vision_model") return item.config.visionModelId ?? "selfie";
  return item.type === "fastvlm" || item.type === "gemma4" ? item.type : null;
}

/** Gemma is settled before FastVLM, whose text may go only to Gemma. */
const RUN_ORDER = [
  "shader_effect",
  "vision_model",
  "gemma4",
  "fastvlm",
] as const satisfies ReadonlyArray<PipelineNodeType>;

/** Turns the started pipelines into the one configuration the camera engine can run. */
export function compilePipelines(
  pipelines: ReadonlyArray<CameraAiPipeline>,
  activeIds: ReadonlyArray<string>,
  base: CameraAiSettings,
  problemOf: (modelId: string) => ModelProblem | null = () => null,
): PipelinePlan {
  const running: RunningNode[] = [];
  const skipped: SkippedNode[] = [];
  const taken = new Map<Slot, string>();
  const overrides: Partial<CameraAiSettings>[] = [];
  const bubbleSources: string[] = [];
  let effect: CameraAiEffect = "none";
  let visionModelId: VisionModelId | null = null;
  let voice = false;
  let sidecarEnabled = false;
  const answers: Partial<Record<"fastvlm" | "gemma4", Partial<CameraAiSettings>>> = {};
  const spoken = new Set<PipelineNodeType>();

  for (const id of activeIds) {
    const pipeline = pipelines.find((candidate) => candidate.id === id);
    if (!pipeline) continue;
    const nodes = new Map(
      pipeline.nodes.filter((item) => item.enabled).map((item) => [item.type, item]),
    );
    const wired = (from: PipelineNodeType, to: PipelineNodeType) =>
      nodes.has(from) &&
      nodes.has(to) &&
      pipeline.wires.some((wire) => wire.from === from && wire.to === to);

    for (const type of RUN_ORDER) {
      const item = nodes.get(type);
      if (!item) continue;
      const { config } = item;
      const modelId = requiredModel(item);
      const problem = modelId ? problemOf(modelId) : null;
      const mask =
        type === "vision_model" && wired(type, "preview_out")
          ? maskEffectsFor(config.visionModelId ?? "selfie").find(
              (candidate) => candidate === config.maskEffect,
            )
          : undefined;
      const outputs = (["preview_out", "bubble_out", "tts_out", "sidecar_out"] as const).filter(
        (to) => wired(type, to) && (to !== "preview_out" || type === "shader_effect" || mask),
      );
      const toGemma = type === "fastvlm" && wired("fastvlm", "gemma4");
      const slots: ReadonlyArray<Slot> =
        type === "shader_effect"
          ? ["picture"]
          : type === "vision_model"
            ? mask
              ? ["vision", "picture"]
              : ["vision"]
            : [type];
      const holderId = slots.map((slot) => taken.get(slot)).find((holder) => holder !== undefined);

      const reason: SkipReason | null = !wired("camera_video", type)
        ? "no-camera"
        : outputs.length === 0 && !(toGemma && taken.get("gemma4") === id)
          ? toGemma
            ? "waiting"
            : wired(type, "preview_out")
              ? "no-effect"
              : "no-output"
          : holderId !== undefined
            ? "busy"
            : problem;
      if (reason) {
        skipped.push({
          pipelineId: id,
          type,
          reason,
          ...(reason === "busy" ? { holderId } : {}),
          ...(reason === "no-model" && modelId ? { modelId } : {}),
        });
        continue;
      }

      for (const slot of slots) taken.set(slot, id);
      if (outputs.includes("sidecar_out")) sidecarEnabled = true;
      if (outputs.includes("tts_out")) spoken.add(type);
      if (outputs.includes("bubble_out")) {
        bubbleSources.push(type);
        const hold = nodes.get("bubble_out")?.config.bubbleHoldSec;
        if (hold !== undefined) overrides.push({ bubbleHoldSec: hold });
      }
      const {
        shaderEffect,
        visionModelId: _model,
        maskEffect: _mask,
        prompt,
        bubbleHoldSec: _hold,
        voiceSeconds: _seconds,
        ...tuning
      } = config;
      overrides.push(tuning);
      if (type === "shader_effect") effect = shaderEffect ?? "night";
      if (type === "vision_model") {
        visionModelId = config.visionModelId ?? "selfie";
        if (mask) effect = mask;
      }
      if (type === "fastvlm" || type === "gemma4") {
        answers[type] = {
          customPrompt: prompt || base.customPrompt,
          language: config.language ?? base.language,
          maxOutputTokens: config.maxOutputTokens ?? base.maxOutputTokens,
        };
        overrides.push(
          type === "fastvlm"
            ? { fastVlmBackend: item.backend }
            : { gemmaBackend: item.backend === "cpu" ? "cpu" : "gpu" },
        );
      }
      if (type === "gemma4" && wired("mic_audio", "gemma4")) {
        voice = true;
        const seconds = nodes.get("mic_audio")?.config.voiceSeconds;
        if (seconds !== undefined) overrides.push({ voiceSeconds: seconds });
      }
      running.push({
        pipelineId: id,
        type,
        backend: NODE_SPECS[type].backends.length > 0 ? item.backend : null,
      });
    }
  }

  const fast = taken.has("fastvlm");
  const gemma = taken.has("gemma4");
  // One prompt, language, reply length and voice serve both models; the one that is asked sets them.
  const answering = gemma ? "gemma4" : "fastvlm";
  return {
    settings: {
      ...[...overrides, answers[answering] ?? {}].reduce<CameraAiSettings>(
        (all, own) => Object.assign(all, own),
        { ...base },
      ),
      ...(running.length > 0 ? { sidecarEnabled, autoNight: false } : {}),
      ...(fast || gemma
        ? {
            outputMode: !spoken.has(answering)
              ? "bubble"
              : bubbleSources.length > 0
                ? "both"
                : "tts",
          }
        : {}),
    },
    effect,
    visionModelId,
    liveMode: fast && gemma ? "combo" : fast ? "fastvlm" : gemma ? "gemma4" : "off",
    bubbleSources,
    voice,
    running,
    skipped,
  };
}

function nextId(pipelines: ReadonlyArray<CameraAiPipeline>): { id: string; number: number } {
  const ids = new Set(pipelines.map((pipeline) => pipeline.id));
  let number = 1;
  while (ids.has(`custom-${number}`)) number += 1;
  return { id: `custom-${number}`, number };
}

export function createPipeline(pipelines: ReadonlyArray<CameraAiPipeline>): CameraAiPipeline {
  const { id, number } = nextId(pipelines);
  return {
    id,
    name: `Pipeline ${number}`,
    nodes: [node("camera_video"), node("preview_out")],
    wires: wires(["camera_video", "preview_out"]),
  };
}

export function duplicatePipeline(
  source: CameraAiPipeline,
  pipelines: ReadonlyArray<CameraAiPipeline>,
): CameraAiPipeline {
  return { ...source, id: nextId(pipelines).id, name: `${source.name} copy` };
}

/** Adds the node already wired to everything it fits, so it works before any wire is drawn. */
export function addNode(pipeline: CameraAiPipeline, type: PipelineNodeType): CameraAiPipeline {
  if (pipeline.nodes.some((item) => item.type === type)) return pipeline;
  const added = pipeline.nodes.flatMap((item): PipelineWire[] => {
    if (wireStream(item.type, type)) return [{ from: item.type, to: type }];
    return wireStream(type, item.type) ? [{ from: type, to: item.type }] : [];
  });
  return {
    ...pipeline,
    nodes: [...pipeline.nodes, node(type)],
    wires: [...pipeline.wires, ...added],
  };
}

export function removeNode(pipeline: CameraAiPipeline, type: PipelineNodeType): CameraAiPipeline {
  return {
    ...pipeline,
    nodes: pipeline.nodes.filter((item) => item.type !== type),
    wires: pipeline.wires.filter((wire) => wire.from !== type && wire.to !== type),
  };
}

/** Connects or disconnects two nodes in whichever direction fits; null when they cannot connect. */
export function toggleWire(
  pipeline: CameraAiPipeline,
  first: PipelineNodeType,
  second: PipelineNodeType,
): CameraAiPipeline | null {
  if (first === second) return null;
  const wire = wireStream(first, second)
    ? { from: first, to: second }
    : wireStream(second, first)
      ? { from: second, to: first }
      : null;
  if (!wire) return null;
  const others = pipeline.wires.filter((item) => item.from !== wire.from || item.to !== wire.to);
  return {
    ...pipeline,
    wires: others.length < pipeline.wires.length ? others : [...others, wire],
  };
}
