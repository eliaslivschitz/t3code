import {
  builtInPipeline,
  compilePipelines,
  modelsOf,
  NODE_SPECS,
  pipelineTitle,
  requiredModel,
  type CameraAiPipeline,
  type PipelinePlan,
  type SkippedNode,
} from "@t3tools/client-runtime/camera/pipelines";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Alert, View } from "react-native";

import { useState } from "react";
import { readCameraMenu } from "../studio/localCanvases";
import { AppText } from "../../components/ui/AppText";
import { downloadProgress, useVisionModelLabel } from "./CameraAiStatus";
import { formatBytes } from "./cameraFormat";
import {
  CameraSheet,
  SheetButton,
  SheetSection,
  SheetToggle,
  type CameraDock,
} from "./CameraSheet";
import type { CameraAiModelInfo, CameraAiModelProgress, CameraAiVisionModel } from "./nativeCamera";

/** The pipelines from the studio, each to turn on or off. They are made and changed in the studio. */
export function CameraPipelinesSheet(props: {
  readonly pipelines: ReadonlyArray<CameraAiPipeline>;
  readonly activeIds: ReadonlyArray<string>;
  /** What the ones that are on run. */
  readonly plan: PipelinePlan;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  readonly progress: Record<string, CameraAiModelProgress>;
  readonly visionModels: ReadonlyArray<CameraAiVisionModel>;
  /** Why the phone could not run the effect that came as code. */
  readonly effectProblem: string | null;
  readonly dock: CameraDock;
  readonly onToggle: (id: string) => void;
  readonly onDownloadModel: (modelId: string) => void;
  readonly onOpenStudio: (pipelineId: string | undefined) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [{ first, hidden }] = useState(readCameraMenu);
  const list = props.pipelines.filter((p) => !hidden.has(p.id) || props.activeIds.includes(p.id));
  const favorite = list.find((p) => p.id === first);
  const pipelines = list.filter((p) => p !== favorite);
  // The phone keeps the original object of a built-in one that nobody changed.
  const mine = pipelines.filter((pipeline) => builtInPipeline(pipeline.id) !== pipeline);
  const readyMade = pipelines.filter((pipeline) => !mine.includes(pipeline));
  const rows = (list: ReadonlyArray<CameraAiPipeline>) =>
    list.map((pipeline) => <PipelineRow key={pipeline.id} {...props} pipeline={pipeline} />);
  return (
    <CameraSheet
      title={gt`Pipelines`}
      closeLabel={gt`Close pipelines`}
      dock={props.dock}
      onClose={props.onClose}
      action={
        <SheetButton
          label={gt`Open studio`}
          onPress={() => props.onOpenStudio(props.activeIds.at(-1) ?? mine[0]?.id)}
        />
      }
    >
      {favorite ? <SheetSection title={gt`Default`}>{rows([favorite])}</SheetSection> : null}
      {mine.length > 0 ? <SheetSection title={gt`Mine`}>{rows(mine)}</SheetSection> : null}
      {readyMade.length > 0 ? (
        <SheetSection title={gt`Ready-made`}>{rows(readyMade)}</SheetSection>
      ) : null}
    </CameraSheet>
  );
}

function PipelineRow(
  props: Parameters<typeof CameraPipelinesSheet>[0] & { readonly pipeline: CameraAiPipeline },
) {
  const gt = useGT();
  const modelLabel = useVisionModelLabel();
  const { pipeline, pipelines, progress, visionModels } = props;
  const name = pipelineTitle(pipeline);
  const active = props.activeIds.includes(pipeline.id);
  const plan = active ? props.plan : compilePipelines([pipeline], [pipeline.id]);
  const running = plan.running.filter((item) => item.pipelineId === pipeline.id);
  const skipped = plan.skipped.filter((item) => item.pipelineId === pipeline.id);

  const needed = modelsOf(pipeline);
  const missing = props.models.filter((model) => !model.ready && needed.includes(model.id));
  const waiting = missing.filter((model) => !model.downloading && !progress[model.id]);
  const size = formatBytes(waiting.reduce((sum, model) => sum + model.sizeMb, 0) * 1024 ** 2);

  const why = (item: SkippedNode): string | null => {
    const step = NODE_SPECS[item.type].label;
    const isFilter = item.type === "shader_effect";
    switch (item.reason) {
      // The row says what has to be downloaded.
      case "no-model":
        return null;
      case "no-camera":
        return gt`${{ step }} gets no picture. Connect the camera to it.`;
      case "no-output":
        return gt`${{ step }} leads nowhere. Connect it to an output.`;
      case "no-effect":
        return isFilter
          ? gt`This effect has no code yet. Ask an agent in a chat to write it.`
          : gt`${{ step }} changes nothing. Pick what it does to the picture, or connect it to Take notes.`;
      case "waiting":
        return missing.length > 0
          ? null
          : gt`${{ step }} waits for Gemma 4, the only step it is connected to.`;
      case "failed":
        return isFilter
          ? gt`${{ step }} cannot run: ${{ problem: props.effectProblem ?? "" }}`
          : gt`${{ step }} did not start. Turn the pipeline off and on to try again.`;
      case "picture-taken":
      case "busy": {
        const holder = pipelines.find(({ id }) => id === item.holderId);
        return item.holderId === pipeline.id
          ? gt`${{ step }} waits: the picture takes one effect, and ${{ name: NODE_SPECS.shader_effect.label }} has it.`
          : gt`${{ step }} waits: ${{ name: holder ? pipelineTitle(holder) : "" }} uses what it needs.`;
      }
    }
  };
  const notes = active || running.length === 0 ? skipped.map(why) : [];
  if (running.length === 0 && skipped.length === 0) {
    notes.push(gt`No step does anything yet. Add one in the studio.`);
  }

  const speeds: string[] = [];
  for (const { type, backend } of active ? running : []) {
    if (type !== "vision_model") continue;
    const node = pipeline.nodes.find((item) => item.type === type);
    const { id } =
      plan.visionModels.find((model) => node && model.id === requiredModel(node)) ?? {};
    if (!id) continue;
    const known = visionModels.find((model) => model.id === id);
    const processor = backend.toUpperCase();
    if (known?.backend && known.latencyMs > 0) {
      speeds.push(`${known.backend.toUpperCase()} · ${Math.round(known.latencyMs)} ms`);
    }
    if (known?.backend === backend) continue;
    const model = modelLabel(id);
    notes.push(
      known?.backend && known.wanted === backend
        ? gt`${{ model }} runs on the ${{ other: known.backend.toUpperCase() }}. The ${{ processor }} did not take it.`
        : gt`${{ model }} is starting on the ${{ processor }}. The first time can take half a minute.`,
    );
  }

  const coming = missing.flatMap((model) => downloadProgress(progress[model.id], gt) ?? []);
  const detail =
    waiting.length > 0
      ? active
        ? gt`Needs ${{ size }}. Turn it off and on to download again.`
        : gt`${{ size }} to download first`
      : missing.length > 0
        ? gt`Downloading: ${{ progress: coming.join(", ") || "…" }}`
        : speeds.join(", ");

  const toggle = () => {
    if (active || waiting.length === 0) {
      void Haptics.selectionAsync();
      props.onToggle(pipeline.id);
      return;
    }
    Alert.alert(
      gt`Download ${{ size }}?`,
      gt`${{ name }} needs this once, and starts when it is on the phone.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Download`,
          onPress: () => {
            props.onToggle(pipeline.id);
            for (const model of waiting) props.onDownloadModel(model.id);
          },
        },
      ],
    );
  };

  return (
    <View>
      <SheetToggle label={name} detail={detail || undefined} value={active} onChange={toggle} />
      {notes.map((note) =>
        note ? (
          <AppText key={note} className="px-3 pb-1 text-sm text-amber-200">
            {note}
          </AppText>
        ) : null,
      )}
    </View>
  );
}
