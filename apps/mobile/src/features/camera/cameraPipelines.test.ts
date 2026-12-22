import { describe, expect, it } from "vite-plus/test";

import type { CameraAiSettings } from "./cameraAiSettings";
import {
  addNode,
  BUILT_IN_PIPELINES,
  builtInPipeline,
  compilePipelines,
  createPipeline,
  pipelinesToSave,
  removeNode,
  restorePipelines,
  toggleWire,
} from "./cameraPipelinesLogic";

const BASE = {
  customPrompt: "mine",
  blurRadius: 0.65,
  outputMode: "bubble",
  sidecarEnabled: true,
} as CameraAiSettings;
const compile = (...ids: ReadonlyArray<string>) => compilePipelines(BUILT_IN_PIPELINES, ids, BASE);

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
      visionModelId: "selfie",
      liveMode: "combo",
      voice: true,
      bubbleSources: ["gemma4"],
      skipped: [],
      settings: { outputMode: "both", gemmaBackend: "gpu", fastVlmBackend: "npu" },
    });
  });

  it("keeps the first of two pipelines that need the same part, with its own model and effect", () => {
    const plan = compile("builtin-portrait", "builtin-depth");
    expect(plan).toMatchObject({ effect: "subjectBlur", visionModelId: "selfie" });
    expect(plan.settings.blurRadius).toBe(BASE.blurRadius);
    expect(plan.skipped).toEqual([
      {
        pipelineId: "builtin-depth",
        type: "vision_model",
        reason: "busy",
        holderId: "builtin-portrait",
      },
    ]);
  });

  it("follows the wires", () => {
    const scout = builtInPipeline("builtin-scout")!;
    const run = (pipeline: typeof scout) => compilePipelines([pipeline], [pipeline.id], BASE);

    const silent = run(toggleWire(scout, "fastvlm", "bubble_out")!);
    expect(silent).toMatchObject({ liveMode: "fastvlm", bubbleSources: [] });

    const blind = run(toggleWire(scout, "camera_video", "fastvlm")!);
    expect(blind).toMatchObject({ liveMode: "off", skipped: [{ reason: "no-camera" }] });

    const deadEnd = run(removeNode(removeNode(scout, "bubble_out"), "sidecar_out"));
    expect(deadEnd).toMatchObject({ liveMode: "off", skipped: [{ reason: "no-output" }] });

    const creator = builtInPipeline("builtin-creator")!;
    const unfiltered = run(toggleWire(creator, "shader_effect", "preview_out")!);
    expect(unfiltered).toMatchObject({ effect: "none", visionModelId: "face" });

    const facesOnPicture = run(
      toggleWire(removeNode(creator, "sidecar_out"), "vision_model", "preview_out")!,
    );
    expect(facesOnPicture).toMatchObject({
      visionModelId: null,
      skipped: [{ type: "vision_model", reason: "no-effect" }],
    });
  });

  it("runs only the models that are ready, and FastVLM not for a Gemma that is missing", () => {
    const plan = compilePipelines(BUILT_IN_PIPELINES, ["builtin-director"], BASE, (modelId) =>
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

  it("asks Gemma only what is set on Gemma", () => {
    const scout = builtInPipeline("builtin-scout")!;
    const reader = {
      ...addNode(scout, "tts_out"),
      nodes: addNode(scout, "tts_out").nodes.map((node) =>
        node.type === "fastvlm" ? { ...node, config: { prompt: "Read the signs." } } : node,
      ),
    };
    const alone = compilePipelines([reader], [reader.id], BASE);
    expect(alone.settings).toMatchObject({ customPrompt: "Read the signs.", outputMode: "both" });

    const quiet = addNode(addNode(createPipeline([]), "gemma4"), "bubble_out");
    const beside = compilePipelines([reader, quiet], [reader.id, quiet.id], BASE);
    expect(beside.liveMode).toBe("combo");
    expect(beside.settings).toMatchObject({ customPrompt: "mine", outputMode: "bubble" });
  });

  it("gives the AI Lab settings back once nothing runs", () => {
    expect(compile("builtin-director").settings.customPrompt).not.toBe("mine");
    expect(compile().settings).toEqual(BASE);
  });
});

describe("editing", () => {
  it("adds a node that works at once", () => {
    const pipeline = addNode(addNode(createPipeline([]), "fastvlm"), "bubble_out");
    expect(compilePipelines([pipeline], [pipeline.id], BASE)).toMatchObject({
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
});
