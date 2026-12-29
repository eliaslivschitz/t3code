import { describe, expect, it } from "vite-plus/test";

import { applyChanges } from "../studio/changes.ts";
import type { Json } from "../studio/protocol.ts";
import {
  addNode,
  BUILT_IN_PIPELINES,
  builtInPipeline,
  CAMERA_AI_DEFAULTS,
  compilePipelines,
  createPipeline,
  modelsOf,
  pipelinesFromOutside,
  pipelinesToSave,
  restorePipelines,
  type CameraAiPipeline,
  type ComputeBackend,
  type PipelineNodeConfig,
  type PipelineNodeType,
} from "./pipelines.ts";

const compile = (...ids: ReadonlyArray<string>) => compilePipelines(BUILT_IN_PIPELINES, ids);
const removeNode = (pipeline: CameraAiPipeline, type: PipelineNodeType): CameraAiPipeline => ({
  ...pipeline,
  nodes: pipeline.nodes.filter((item) => item.type !== type),
  wires: pipeline.wires.filter((wire) => wire.from !== type && wire.to !== type),
});
const removeWire = (pipeline: CameraAiPipeline, from: PipelineNodeType, to: PipelineNodeType) => ({
  ...pipeline,
  wires: pipeline.wires.filter((wire) => wire.from !== from || wire.to !== to),
});
const addWire = (pipeline: CameraAiPipeline, from: PipelineNodeType, to: PipelineNodeType) => ({
  ...pipeline,
  wires: [...pipeline.wires, { from, to }],
});

describe("compilePipelines", () => {
  it("runs every node of every preset on its own", () => {
    for (const preset of BUILT_IN_PIPELINES) {
      expect(compile(preset.id), preset.id).toMatchObject({ skipped: [] });
      expect(compile(preset.id).running.length, preset.id).toBeGreaterThan(0);
    }
  });

  it("runs a picture pipeline beside a live one", () => {
    const plan = compile("builtin-portrait", "builtin-director");
    expect(plan).toMatchObject({
      effect: "subjectBlur",
      visionModels: [{ id: "selfie", backend: "npu" }],
      maskModelId: "selfie",
      liveMode: "combo",
      voice: true,
      bubbleSources: ["gemma4"],
      skipped: [],
      settings: { outputMode: "both", gemmaBackend: "gpu", fastVlmBackend: "npu" },
    });
  });

  it("keeps the first of two pipelines that change the picture, with its own model and effect", () => {
    const plan = compile("builtin-portrait", "builtin-depth");
    expect(plan).toMatchObject({ effect: "subjectBlur", maskModelId: "selfie" });
    expect(plan.visionModels).toHaveLength(1);
    expect(plan.settings.blurRadius).toBe(CAMERA_AI_DEFAULTS.blurRadius);
    expect(plan.skipped).toEqual([
      {
        pipelineId: "builtin-depth",
        type: "vision_model",
        reason: "picture-taken",
        holderId: "builtin-portrait",
      },
    ]);
  });

  it("runs two vision models side by side, each on its own processor", () => {
    const on = (id: string, backend: ComputeBackend, config: PipelineNodeConfig) => ({
      ...builtInPipeline(id)!,
      id: `${id}-${backend}`,
      nodes: builtInPipeline(id)!.nodes.map((node) =>
        node.type === "vision_model"
          ? { ...node, backend, config: { ...node.config, ...config } }
          : node,
      ),
    });
    const depth = on("builtin-depth", "gpu", { visionIntervalMs: 120 });
    const faces = removeNode(
      on("builtin-creator", "cpu", { visionIntervalMs: 60, blurRadius: 0.1 }),
      "shader_effect",
    );
    const plan = compilePipelines([depth, faces], [depth.id, faces.id]);
    expect(plan).toMatchObject({
      effect: "depthBokeh",
      visionModels: [
        { id: "depth_v2", backend: "gpu" },
        { id: "face", backend: "cpu" },
      ],
      maskModelId: "depth_v2",
      skipped: [],
      settings: { visionIntervalMs: 60, blurRadius: 0.75 },
    });

    const twice = compilePipelines([faces, { ...faces, id: "again" }], [faces.id, "again"]);
    expect(twice).toMatchObject({
      visionModels: [{ id: "face" }],
      skipped: [{ pipelineId: "again", reason: "busy", holderId: faces.id }],
    });
  });

  it("asks for the FastVLM file of the chosen processor", () => {
    const scout = builtInPipeline("builtin-scout")!;
    const onGpu = {
      ...scout,
      nodes: scout.nodes.map((node) =>
        node.type === "fastvlm" ? { ...node, backend: "gpu" as const } : node,
      ),
    };
    const missing = (modelId: string) => (modelId === "fastvlm_gpu" ? "no-model" : null);
    expect(compilePipelines([scout], [scout.id], missing).skipped).toEqual([]);
    expect(compilePipelines([onGpu], [onGpu.id], missing)).toMatchObject({
      liveMode: "off",
      skipped: [{ type: "fastvlm", reason: "no-model", modelId: "fastvlm_gpu" }],
    });
  });

  it("follows the wires", () => {
    const scout = builtInPipeline("builtin-scout")!;
    const run = (pipeline: typeof scout) => compilePipelines([pipeline], [pipeline.id]);

    const silent = run(removeWire(scout, "fastvlm", "bubble_out"));
    expect(silent).toMatchObject({ liveMode: "fastvlm", bubbleSources: [] });

    const blind = run(removeWire(scout, "camera_video", "fastvlm"));
    expect(blind).toMatchObject({ liveMode: "off", skipped: [{ reason: "no-camera" }] });

    const deadEnd = run(removeNode(removeNode(scout, "bubble_out"), "sidecar_out"));
    expect(deadEnd).toMatchObject({ liveMode: "off", skipped: [{ reason: "no-output" }] });

    const zoom = builtInPipeline("builtin-zoom")!;
    const besideNight = compilePipelines(BUILT_IN_PIPELINES, ["builtin-night", zoom.id]);
    expect(besideNight).toMatchObject({ effect: "night", zoomBackend: "npu", skipped: [] });
    expect(run(removeWire(zoom, "ai_zoom", "preview_out"))).toMatchObject({
      zoomBackend: null,
      skipped: [{ type: "ai_zoom", reason: "no-output" }],
    });

    const creator = builtInPipeline("builtin-creator")!;
    const unfiltered = run(removeWire(creator, "shader_effect", "preview_out"));
    expect(unfiltered).toMatchObject({ effect: "none", visionModels: [{ id: "face" }] });

    const facesOnPicture = run(
      addWire(removeNode(creator, "sidecar_out"), "vision_model", "preview_out"),
    );
    expect(facesOnPicture).toMatchObject({
      visionModels: [],
      skipped: [{ type: "vision_model", reason: "no-effect" }],
    });
  });

  it("runs an effect that comes as code, with the mask of the model that is wired to it", () => {
    const written = "vec3 effect(vec2 uv) { return camera(uv) * mask(uv); }";
    const filter = addNode(builtInPipeline("builtin-portrait")!, "shader_effect");
    const own = (config: PipelineNodeConfig) => ({
      ...filter,
      id: "own",
      nodes: filter.nodes.map((node) =>
        node.type === "shader_effect"
          ? { ...node, config: { shaderEffect: "own" as const, ...config } }
          : node,
      ),
    });
    const run = (pipeline: typeof filter, broken?: string) =>
      compilePipelines([pipeline], [pipeline.id], undefined, broken);

    // Nobody asked for the mask yet, so the portrait keeps its own effect waiting for the picture.
    expect(run(own({ effectCode: written }))).toMatchObject({
      effect: "own",
      effectCode: written,
      maskModelId: null,
      skipped: [{ type: "vision_model", reason: "picture-taken" }],
    });

    const masked = addWire(own({ effectCode: written }), "vision_model", "shader_effect");
    expect(run(masked)).toMatchObject({
      effect: "own",
      visionModels: [{ id: "selfie" }],
      maskModelId: "selfie",
      skipped: [],
    });
    expect(run(masked).settings).not.toHaveProperty("effectCode");

    // The camera goes on without it, and the portrait gets the picture.
    expect(run(masked, written)).toMatchObject({
      effect: "subjectBlur",
      effectCode: null,
      skipped: [{ type: "shader_effect", reason: "failed" }],
    });
    expect(run(own({}))).toMatchObject({
      effect: "subjectBlur",
      skipped: [{ type: "shader_effect", reason: "no-effect" }],
    });
  });

  it("runs only the models that are ready, and FastVLM not for a Gemma that is missing", () => {
    const plan = compilePipelines(BUILT_IN_PIPELINES, ["builtin-director"], (modelId) =>
      modelId === "gemma4" ? "no-model" : null,
    );
    expect(plan).toMatchObject({
      liveMode: "off",
      skipped: [
        { type: "gemma4", reason: "no-model", modelId: "gemma4" },
        { type: "fastvlm", reason: "waiting" },
      ],
    });
  });

  it("names every model of a pipeline, also the one that waits for another", () => {
    expect(modelsOf(builtInPipeline("builtin-director")!)).toEqual(["fastvlm", "gemma4"]);
    expect(modelsOf(builtInPipeline("builtin-night")!)).toEqual([]);
  });

  it("asks Gemma only what is set on Gemma", () => {
    const scout = builtInPipeline("builtin-scout")!;
    const reader = {
      ...addNode(scout, "tts_out"),
      nodes: addNode(scout, "tts_out").nodes.map((node) =>
        node.type === "fastvlm" ? { ...node, config: { prompt: "Read the signs." } } : node,
      ),
    };
    const alone = compilePipelines([reader], [reader.id]);
    expect(alone.settings).toMatchObject({ customPrompt: "Read the signs.", outputMode: "both" });

    const quiet = addNode(addNode(createPipeline([]), "gemma4"), "bubble_out");
    const beside = compilePipelines([reader, quiet], [reader.id, quiet.id]);
    expect(beside.liveMode).toBe("combo");
    expect(beside.settings).toMatchObject({ customPrompt: "", outputMode: "bubble" });
  });
});

describe("editing", () => {
  it("adds a node that works at once", () => {
    const pipeline = addNode(addNode(createPipeline([]), "fastvlm"), "bubble_out");
    expect(compilePipelines([pipeline], [pipeline.id])).toMatchObject({
      liveMode: "fastvlm",
      bubbleSources: ["fastvlm"],
      skipped: [],
    });
  });

  it("saves only changed presets and own pipelines, and drops nodes it does not know", () => {
    const own = createPipeline(BUILT_IN_PIPELINES);
    const changed = removeNode(BUILT_IN_PIPELINES[0]!, "sidecar_out");
    const saved = pipelinesToSave([changed, ...BUILT_IN_PIPELINES.slice(1), own]);
    expect(saved).toEqual([changed, own]);

    const newer = JSON.parse(JSON.stringify(saved));
    newer[1].nodes.push({ type: "hologram", enabled: true, backend: "npu", config: {} });
    newer[1].wires.push({ from: "camera_video", to: "hologram" });
    expect(restorePipelines(newer)).toEqual([changed, ...BUILT_IN_PIPELINES.slice(1), own]);
  });

  it("takes pipelines back from a page: unchanged ones as they were, a foreign step not at all", () => {
    const own = createPipeline(BUILT_IN_PIPELINES);
    const changed = removeNode(BUILT_IN_PIPELINES[0]!, "sidecar_out");
    const beside = (first: typeof own, last: typeof own) => [
      first,
      ...BUILT_IN_PIPELINES.slice(1),
      last,
    ];
    const renamed = { ...own, name: "Mine" };
    const inPage = (value: unknown): Json => JSON.parse(JSON.stringify(value));
    const pageSaves = (current: unknown) =>
      applyChanges({ all: inPage(current) }, [
        { path: "all", base: inPage(beside(changed, own)), next: inPage(beside(changed, renamed)) },
      ]);

    // The camera screen reset the first one meanwhile.
    const merged = pageSaves(beside(BUILT_IN_PIPELINES[0]!, own));
    const accepted = merged.conflicts ? null : pipelinesFromOutside(merged.values["all"]!);
    expect(accepted).toEqual([...BUILT_IN_PIPELINES, renamed]);
    expect(pipelinesToSave(accepted!)).toEqual([renamed]);
    // Or it renamed the same one.
    expect(pageSaves(beside(changed, { ...own, name: "Other" }))).toEqual({ conflicts: ["all"] });

    const foreign = { type: "hologram", enabled: true, backend: "npu", config: {} };
    expect(pipelinesFromOutside(inPage([{ ...own, nodes: [foreign] }]))).toBeNull();
    expect(pipelinesFromOutside(inPage([{ ...own, nodes: [null] }]))).toBeNull();
    expect(pipelinesFromOutside(null)).toBeNull();
  });
});
