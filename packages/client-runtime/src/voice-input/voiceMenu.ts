import { mSource, msg, type M } from "gt-i18n";
import type { createAssistantPipelines } from "./assistantPipeline.ts";

/** The chosen pipeline as a voice menu names it. A broken copy blocks calls until it is replaced. */
export function assistantPipelineLabel(
  pipelines: Pick<ReturnType<typeof createAssistantPipelines>, "current">,
  resolve: M = mSource,
): string {
  try {
    return pipelines.current()?.name ?? resolve(msg({ context: "assistant pipeline" })`Default`);
  } catch {
    return resolve(msg`Needs repair`);
  }
}

/** The pipeline that dictation uses now, as a voice menu names it. */
export function dictationPipelineLabel(
  view: {
    readonly ways?: readonly { readonly title: string; readonly current: boolean }[];
    readonly trouble?: string;
  },
  resolve: M = mSource,
): string {
  if (!view.ways) return view.trouble ?? resolve(msg`Loading…`);
  return view.ways.find((way) => way.current)?.title ?? resolve(msg`Custom pipeline`);
}
