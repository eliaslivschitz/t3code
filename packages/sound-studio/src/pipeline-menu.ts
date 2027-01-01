import type {
  StudioBrowserCommand,
  StudioPipelineOption,
} from "@t3tools/client-runtime/studio/protocol";
import type { CanvasChoice } from "./browse.ts";
import { assistantChoice } from "./features/assistant-choice.ts";
import { PipeEdit } from "./pipe-edit.ts";
import type { Desk } from "./shell.ts";

type Action = Extract<StudioBrowserCommand, { op: "pipeline" }>["action"];
const cameraShelf = "menu.camera";

function keyOf(feature: string, choice: CanvasChoice) {
  if (feature === "dictation") {
    if (choice.kind === "preset") return "made:" + choice.title;
    if (choice.kind === "saved") return choice.key;
  }
  if (feature === "assistant" || feature === "camera") {
    if (choice.kind === "document" && choice.key.startsWith("document:"))
      return choice.key.split(":").slice(2).join(":");
    // Match the ids used by the existing call picker and its active selection.
    if (feature === "assistant" && choice.kind === "saved")
      return choice.key.slice("saved:".length);
    if (feature === "assistant" && choice.kind === "preset") return "template:" + choice.title;
  }
  return undefined;
}

/** Device menu settings are independent of the canvas open for editing. */
export class PipelineMenu {
  private rows = new Map<string, StudioPipelineOption>();
  private offered = new Set<string>();
  private failure: { id: string; text: string } | undefined;
  private pending: Promise<unknown> = Promise.resolve();
  private ready = false;
  readonly desk: PipeEdit & Desk;
  readonly feature: string;
  constructor(desk: PipeEdit & Desk, feature: string) {
    this.desk = desk;
    this.feature = feature;
  }
  static for(desk: Desk) {
    if (!(desk instanceof PipeEdit)) return;
    const feature = desk.pipe.id;
    if (
      feature === "dictation"
        ? desk.server.has("dictation.menu")
        : feature === "assistant"
          ? desk.server.has("assistant.menu")
          : feature === "camera" &&
            desk.server.has("canvases.local.update") &&
            desk.server.has("phone")
    )
      return new PipelineMenu(desk, feature);
  }
  option(choice: CanvasChoice): StudioPipelineOption | undefined {
    const id = keyOf(this.feature, choice);
    if (!id || !this.ready) return;
    const item = this.rows.get(id);
    const current =
      this.feature === "assistant"
        ? this.desk.see.get("assistant.active")?.id === id
        : (item?.current ?? false);
    const available =
      this.feature === "assistant"
        ? this.offered.has(id)
        : (item?.available ?? this.feature === "camera");
    const issue = this.failure?.id === id ? this.failure.text : available ? item?.issue : undefined;
    return { id, current, available, ...(issue ? { issue } : {}) };
  }
  update(action: Action | "list", choice?: CanvasChoice) {
    const next = this.pending.then(() => this.apply(action, choice));
    this.pending = next;
    return next;
  }
  private async apply(action: Action | "list", choice?: CanvasChoice) {
    const { feature, desk } = this;
    const id = choice ? keyOf(feature, choice) : "";
    this.failure = undefined;
    try {
      if (id === undefined || (action !== "disable" && choice?.disabledReason))
        throw new Error(choice?.disabledReason ?? "אין פייפליין לבחירה");
      if (feature === "dictation") {
        const rows = await desk.server.ask("dictation.menu", { id, action }, { env: null });
        this.rows = new Map(rows.map((row) => [row.id, row]));
      } else if (feature === "assistant") {
        const graph = action === "enable" || action === "default" ? choice?.preview?.() : undefined;
        if (action !== "list" && action !== "disable" && (!graph || !desk.base))
          throw new Error("הפייפליין עוד לא נטען");
        const pipeline = graph
          ? assistantChoice(graph, desk.base!, desk.see, id, choice!.title)
          : undefined;
        if (pipeline && "text" in pipeline) throw new Error(pipeline.text);
        const offered = await desk.server.ask(
          "assistant.menu",
          { id, action, ...(pipeline ? { pipeline } : {}) },
          { env: null },
        );
        this.offered = new Set(offered);
      } else {
        if (action === "enable" || action === "default") {
          const graph = choice?.preview?.();
          if (!graph || !desk.base) throw new Error("הפייפליין עוד לא נטען");
          const check = desk.pipe.fromGraph(graph, desk.base, desk.see, id);
          const problem = check.problems[0] ?? check.warnings[0];
          if (problem) throw new Error(problem.text);
        }
        const shelf =
          action === "list"
            ? await desk.server.ask("canvases.local.read", { feature: cameraShelf })
            : await desk.server.ask("canvases.local.update", {
                feature: cameraShelf,
                put: [
                  ...(action === "default"
                    ? [...this.rows.values()]
                        .filter((row) => row.current && row.id !== id)
                        .map((row) => ({ id: row.id, available: row.available, current: false }))
                    : []),
                  { id, available: action !== "disable", current: action === "default" },
                ],
              });
        this.rows.clear();
        for (const row of shelf?.canvases ?? []) {
          if (
            row &&
            typeof row === "object" &&
            "id" in row &&
            typeof row.id === "string" &&
            "current" in row &&
            "available" in row
          )
            this.rows.set(row.id, {
              id: row.id,
              current: !!row.current,
              available: !!row.available,
            });
        }
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (id) this.failure = { id, text };
      return text;
    } finally {
      this.ready = true;
    }
    return undefined;
  }
}
