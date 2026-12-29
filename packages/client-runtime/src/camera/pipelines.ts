/* oxlint-disable t3code/no-untranslated-copy -- preset and model names are saved inside the user's pipelines */
/**
 * The camera's live pipelines, as plain functions. The studio page bundles this file too, so it
 * must only import other files of plain functions.
 */
import { equalJson } from "../studio/changes.ts";
import type { Json } from "../studio/protocol.ts";

export type CameraAiEffect =
  | "none"
  | "night"
  | "film"
  | "edge"
  /** Comes as code, in `effectCode`. */
  | "own"
  | "subjectBlur"
  | "subjectPop"
  | "subjectStudio"
  | "depthBokeh"
  | "depthSpotlight"
  | "depthMap";

export type CameraAiLiveMode = "off" | "fastvlm" | "gemma4" | "combo";

export type CameraAiOutputMode = "bubble" | "tts" | "both";

export interface CameraAiSettings {
  readonly strength: number;
  readonly nightDenoise: number;
  readonly maskFeather: number;
  readonly blurRadius: number;
  readonly invertMask: boolean;
  readonly visionIntervalMs: number;
  readonly outputMode: CameraAiOutputMode;
  readonly bubbleHoldSec: number;
  readonly voiceSeconds: number;
  readonly scoutIntervalMs: number;
  readonly language: "auto" | "he" | "en";
  readonly customPrompt: string;
  readonly maxOutputTokens: number;
  readonly keepMemory: boolean;
  readonly fastVlmBackend: "npu" | "gpu" | "cpu";
  readonly gemmaBackend: "gpu" | "cpu";
  readonly sidecarEnabled: boolean;
}

/** What counts where a step has no value of its own. */
export const CAMERA_AI_DEFAULTS: CameraAiSettings = {
  strength: 0.8,
  nightDenoise: 0.5,
  maskFeather: 0.5,
  blurRadius: 0.65,
  invertMask: false,
  visionIntervalMs: 100,
  outputMode: "bubble",
  bubbleHoldSec: 8,
  voiceSeconds: 4,
  scoutIntervalMs: 3500,
  language: "auto",
  customPrompt: "",
  maxOutputTokens: 160,
  keepMemory: false,
  fastVlmBackend: "npu",
  gemmaBackend: "gpu",
  sidecarEnabled: false,
};

export type ComputeBackend = "npu" | "gpu" | "cpu";
export type StreamKind = "video" | "filter" | "audio" | "mask" | "still" | "text" | "meta";
export type VisionModelId = "selfie" | "depth_v2" | "depth_v3" | "face";
export type ShaderEffect = "night" | "film" | "edge" | "own";
export type MaskEffect = Exclude<CameraAiEffect, ShaderEffect | "none">;

export type PipelineNodeType =
  | "camera_video"
  | "mic_audio"
  | "shader_effect"
  | "vision_model"
  | "ai_zoom"
  | "fastvlm"
  | "gemma4"
  | "preview_out"
  | "bubble_out"
  | "tts_out"
  | "sidecar_out";

/** Unset fields follow `CAMERA_AI_DEFAULTS`. */
export interface PipelineNodeConfig {
  readonly shaderEffect?: ShaderEffect;
  /** What `own` does to the picture: `vec3 effect(vec2 uv)` in GLSL ES 3.00. */
  readonly effectCode?: string;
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
  /** What the user may pick, best first. */
  readonly backends: readonly [ComputeBackend, ...ReadonlyArray<ComputeBackend>];
}

export const NODE_SPECS: Record<PipelineNodeType, NodeSpec> = {
  camera_video: { label: "Camera", column: 0, inputs: [], outputs: ["video"], backends: ["gpu"] },
  mic_audio: { label: "Microphone", column: 0, inputs: [], outputs: ["audio"], backends: ["cpu"] },
  shader_effect: {
    label: "Filter",
    column: 1,
    // The mask is for an effect that comes as code; the ready-made ones do nothing with it.
    inputs: ["video", "mask"],
    // Only the picture gets a filter; the models always see what the camera sees.
    outputs: ["filter"],
    backends: ["gpu"],
  },
  vision_model: {
    label: "Vision",
    column: 1,
    inputs: ["video"],
    outputs: ["mask", "meta"],
    backends: ["npu", "gpu", "cpu"],
  },
  ai_zoom: {
    label: "AI zoom",
    column: 1,
    inputs: ["video"],
    // A picture of its own, made when it is asked for. The live picture stays as it is.
    outputs: ["still"],
    backends: ["npu", "gpu", "cpu"],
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
    inputs: ["mask", "filter", "still", "video"],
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

export interface VisionRun {
  readonly id: VisionModelId;
  readonly backend: ComputeBackend;
}

/** FastVLM comes as one file for the NPU and another for the GPU and the CPU. */
function fastVlmModel(backend: ComputeBackend): string {
  return backend === "npu" ? "fastvlm" : "fastvlm_gpu";
}

export function liveModels(
  mode: CameraAiLiveMode,
  settings: Pick<CameraAiSettings, "fastVlmBackend">,
): ReadonlyArray<string> {
  return [
    ...(mode === "fastvlm" || mode === "combo" ? [fastVlmModel(settings.fastVlmBackend)] : []),
    ...(mode === "gemma4" || mode === "combo" ? ["gemma4"] : []),
  ];
}

/** A person mask cannot drive a depth effect, or the other way round. */
export function maskEffectsFor(modelId: VisionModelId): ReadonlyArray<MaskEffect> {
  if (modelId === "face") return [];
  return modelId === "selfie"
    ? ["subjectBlur", "subjectPop", "subjectStudio"]
    : ["depthBokeh", "depthSpotlight", "depthMap"];
}

const DEFAULT_CONFIG: Partial<Record<PipelineNodeType, PipelineNodeConfig>> = {
  shader_effect: { shaderEffect: "night" },
  vision_model: { visionModelId: "selfie", maskEffect: "subjectBlur" },
};

function node(
  type: PipelineNodeType,
  config: PipelineNodeConfig = DEFAULT_CONFIG[type] ?? {},
): PipelineNode {
  return { type, enabled: true, backend: NODE_SPECS[type].backends[0], config };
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
  {
    id: "builtin-zoom",
    name: "AI zoom",
    nodes: [node("camera_video"), node("ai_zoom"), node("preview_out")],
    wires: wires(["camera_video", "ai_zoom"], ["ai_zoom", "preview_out"]),
  },
];

const BUILT_IN_BY_ID = new Map(BUILT_IN_PIPELINES.map((pipeline) => [pipeline.id, pipeline]));

export function builtInPipeline(id: string): CameraAiPipeline | undefined {
  return BUILT_IN_BY_ID.get(id);
}

/** What the studio calls the built-in ones, whatever name was saved with them. */
const BUILT_IN_TITLES: Readonly<Record<string, string>> = {
  "builtin-portrait": "רקע מטושטש",
  "builtin-depth": "עומק כמו בקולנוע",
  "builtin-night": "צילום בלילה",
  "builtin-creator": "פילם וספירת פנים",
  "builtin-scout": "מתאר מה רואים",
  "builtin-director": "במאי עם קול",
  "builtin-zoom": "זום חכם ×4",
};
export const pipelineTitle = (pipeline: CameraAiPipeline): string =>
  BUILT_IN_TITLES[pipeline.id] ?? pipeline.name;

export function wireStream(from: PipelineNodeType, to: PipelineNodeType): StreamKind | null {
  const inputs = NODE_SPECS[to].inputs;
  return NODE_SPECS[from].outputs.find((stream) => inputs.includes(stream)) ?? null;
}

/** A new step joins what it fits by itself. A mask for a filter waits until somebody asks for it. */
export function joinsItself(from: PipelineNodeType, to: PipelineNodeType): boolean {
  const stream = wireStream(from, to);
  return stream !== null && !(stream === "mask" && to === "shader_effect");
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
    const nodes = pipeline.nodes.filter(
      (item) => Object.hasOwn(NODE_SPECS, item.type) && Boolean(item.config),
    );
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

const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;

/**
 * Pipelines that come from outside the app, ready to be saved. Answers `null` when one has a part
 * that `restorePipelines` would drop, so nothing disappears unseen. A built-in pipeline that nobody
 * changed becomes the original object again, which is how `pipelinesToSave` knows it.
 */
export function pipelinesFromOutside(value: Json): ReadonlyArray<CameraAiPipeline> | null {
  if (!Array.isArray(value)) return null;
  let restored: ReadonlyArray<CameraAiPipeline>;
  try {
    restored = restorePipelines(value);
  } catch {
    return null;
  }
  const kept = value.every((item: Json) =>
    restored.some((pipeline) => equalJson(plain(pipeline), item)),
  );
  if (!kept) return null;
  return restored.map((pipeline) => {
    const preset = builtInPipeline(pipeline.id);
    return preset && equalJson(plain(preset), plain(pipeline)) ? preset : pipeline;
  });
}

/** What is worth saving: the user's own pipelines and the presets they changed. */
export function pipelinesToSave(
  pipelines: ReadonlyArray<CameraAiPipeline>,
): ReadonlyArray<CameraAiPipeline> {
  return pipelines.filter((pipeline) => builtInPipeline(pipeline.id) !== pipeline);
}

/** The phone runs one of each at a time; the pipeline that was started first keeps it. */
type Slot = "picture" | VisionModelId | "ai_zoom" | "fastvlm" | "gemma4";

export type ModelProblem = "no-model" | "failed";
export type SkipReason =
  | ModelProblem
  | "no-camera"
  | "no-output"
  /** Wired to the picture, but set to change nothing in it, or without the code of its effect. */
  | "no-effect"
  /** Its text goes only to Gemma, and Gemma does not run here. */
  | "waiting"
  /** The picture takes one effect at a time. */
  | "picture-taken"
  | "busy";

export interface PipelineNodeRef {
  readonly pipelineId: string;
  readonly type: PipelineNodeType;
}

export interface RunningNode extends PipelineNodeRef {
  /** The processor that was asked for. */
  readonly backend: ComputeBackend;
}

export interface SkippedNode extends PipelineNodeRef {
  readonly reason: SkipReason;
  readonly modelId?: string;
  /** The started pipeline that already uses this part of the phone. */
  readonly holderId?: string;
}

/** What the camera engine is told to run, and what it leaves out. */
export interface PipelinePlan {
  readonly settings: CameraAiSettings;
  readonly effect: CameraAiEffect;
  /** The code of the effect `own`; null for every other one. */
  readonly effectCode: string | null;
  readonly visionModels: ReadonlyArray<VisionRun>;
  /** The vision model whose mask the effect uses. */
  readonly maskModelId: VisionModelId | null;
  /** Where the zoom that is asked for redraws the middle of the picture; null without one. */
  readonly zoomBackend: ComputeBackend | null;
  readonly liveMode: CameraAiLiveMode;
  /** The pipeline that changes the picture. */
  readonly pictureId: string | null;
  /** Which models the bubble shows, as observations name them. */
  readonly bubbleSources: ReadonlyArray<string>;
  /** The microphone is wired into Gemma, so it can be asked by voice. */
  readonly voice: boolean;
  readonly running: ReadonlyArray<RunningNode>;
  readonly skipped: ReadonlyArray<SkippedNode>;
}

export function requiredModel(item: PipelineNode): string | null {
  if (item.type === "vision_model") return item.config.visionModelId ?? "selfie";
  if (item.type === "fastvlm") return fastVlmModel(item.backend);
  if (item.type === "ai_zoom") return "esrgan";
  return item.type === "gemma4" ? item.type : null;
}

/** Gemma is settled before FastVLM, whose text may go only to Gemma. */
const RUN_ORDER = [
  "shader_effect",
  "vision_model",
  "ai_zoom",
  "gemma4",
  "fastvlm",
] as const satisfies ReadonlyArray<PipelineNodeType>;

/** Turns the started pipelines into the one configuration the camera engine can run. */
export function compilePipelines(
  pipelines: ReadonlyArray<CameraAiPipeline>,
  activeIds: ReadonlyArray<string>,
  problemOf: (modelId: string) => ModelProblem | null = () => null,
  /** The code of an effect that this phone could not run. */
  brokenCode: string | null = null,
): PipelinePlan {
  const running: RunningNode[] = [];
  const skipped: SkippedNode[] = [];
  const taken = new Map<Slot, string>();
  const overrides: Partial<CameraAiSettings>[] = [];
  const bubbleSources: string[] = [];
  let effect: CameraAiEffect = "none";
  let effectCode: string | null = null;
  const visionModels: VisionRun[] = [];
  const visionIntervals: number[] = [];
  let maskModelId: VisionModelId | null = null;
  let zoomBackend: ComputeBackend | null = null;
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
      const isBroken = config.shaderEffect === "own" && config.effectCode === brokenCode;
      const problem = modelId ? problemOf(modelId) : isBroken ? "failed" : null;
      const maskEffects =
        type === "vision_model" ? maskEffectsFor(config.visionModelId ?? "selfie") : [];
      // The filter was settled first. When its code takes the mask, that code is the one effect.
      const toCode =
        maskEffects.length > 0 &&
        wired(type, "shader_effect") &&
        effectCode !== null &&
        taken.get("picture") === id;
      const mask =
        wired(type, "preview_out") && !toCode
          ? maskEffects.find((candidate) => candidate === config.maskEffect)
          : undefined;
      const hasEffect =
        type === "shader_effect"
          ? config.shaderEffect !== "own" || Boolean(config.effectCode?.trim())
          : type === "ai_zoom" || mask !== undefined;
      const outputs = (["preview_out", "bubble_out", "tts_out", "sidecar_out"] as const).filter(
        (to) => wired(type, to) && (to !== "preview_out" || hasEffect),
      );
      const toGemma = type === "fastvlm" && wired("fastvlm", "gemma4");
      const slots: ReadonlyArray<Slot> =
        type === "shader_effect"
          ? ["picture"]
          : type === "vision_model"
            ? [...(mask ? (["picture"] as const) : []), config.visionModelId ?? "selfie"]
            : [type];
      const heldSlot = slots.find((slot) => taken.has(slot));
      const holderId = heldSlot && taken.get(heldSlot);

      const reason: SkipReason | null = !wired("camera_video", type)
        ? "no-camera"
        : outputs.length === 0 && !toCode && !(toGemma && taken.get("gemma4") === id)
          ? toGemma
            ? "waiting"
            : wired(type, "preview_out") || wired(type, "shader_effect")
              ? "no-effect"
              : "no-output"
          : heldSlot
            ? heldSlot === "picture"
              ? "picture-taken"
              : "busy"
            : problem;
      if (reason) {
        skipped.push({
          pipelineId: id,
          type,
          reason,
          ...(holderId && (reason === "busy" || reason === "picture-taken") ? { holderId } : {}),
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
        effectCode: code,
        visionModelId: _model,
        maskEffect: _mask,
        prompt,
        bubbleHoldSec: _hold,
        voiceSeconds: _seconds,
        visionIntervalMs,
        ...tuning
      } = config;
      // A model that draws nothing has no say in how the picture of another looks.
      if (type !== "vision_model" || mask) overrides.push(tuning);
      if (type === "shader_effect") {
        effect = shaderEffect ?? "night";
        if (effect === "own") effectCode = code ?? null;
      }
      if (type === "vision_model") {
        const id = config.visionModelId ?? "selfie";
        visionModels.push({ id, backend: item.backend });
        visionIntervals.push(visionIntervalMs ?? CAMERA_AI_DEFAULTS.visionIntervalMs);
        if (mask) effect = mask;
        if (mask || toCode) maskModelId = id;
      }
      if (type === "ai_zoom") zoomBackend = item.backend;
      if (type === "fastvlm" || type === "gemma4") {
        answers[type] = {
          customPrompt: prompt || CAMERA_AI_DEFAULTS.customPrompt,
          language: config.language ?? CAMERA_AI_DEFAULTS.language,
          maxOutputTokens: config.maxOutputTokens ?? CAMERA_AI_DEFAULTS.maxOutputTokens,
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
        backend: item.backend,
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
        { ...CAMERA_AI_DEFAULTS },
      ),
      sidecarEnabled,
      // One tap on the picture feeds every vision model, as often as the fastest of them asks.
      ...(visionIntervals.length > 0 ? { visionIntervalMs: Math.min(...visionIntervals) } : {}),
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
    effectCode,
    visionModels,
    maskModelId,
    zoomBackend,
    pictureId: taken.get("picture") ?? null,
    liveMode: fast && gemma ? "combo" : fast ? "fastvlm" : gemma ? "gemma4" : "off",
    bubbleSources,
    voice,
    running,
    skipped,
  };
}

/** The models that a pipeline runs while it has the phone to itself. */
export function modelsOf(pipeline: CameraAiPipeline): ReadonlyArray<string> {
  const { running } = compilePipelines([pipeline], [pipeline.id]);
  return pipeline.nodes.flatMap((item) =>
    running.some(({ type }) => type === item.type) ? (requiredModel(item) ?? []) : [],
  );
}

/** Never the id of a deleted one: a camera that still runs that one would start the new one. */
// oxlint-disable-next-line effecttsgo/global-random -- Plain functions make pipelines, outside Effect.
const newId = () => `custom-${Math.random().toString(36).slice(2, 10)}`;

export function createPipeline(pipelines: ReadonlyArray<CameraAiPipeline>): CameraAiPipeline {
  const names = new Set(pipelines.map((pipeline) => pipeline.name));
  let number = 1;
  while (names.has(`Pipeline ${number}`)) number += 1;
  return {
    id: newId(),
    name: `Pipeline ${number}`,
    nodes: [node("camera_video"), node("preview_out")],
    wires: wires(["camera_video", "preview_out"]),
  };
}

/** Adds the node already wired to everything it fits, so it works before any wire is drawn. */
export function addNode(pipeline: CameraAiPipeline, type: PipelineNodeType): CameraAiPipeline {
  if (pipeline.nodes.some((item) => item.type === type)) return pipeline;
  const added = pipeline.nodes.flatMap((item): PipelineWire[] => {
    if (joinsItself(item.type, type)) return [{ from: item.type, to: type }];
    return joinsItself(type, item.type) ? [{ from: type, to: item.type }] : [];
  });
  return {
    ...pipeline,
    nodes: [...pipeline.nodes, node(type)],
    wires: [...pipeline.wires, ...added],
  };
}
