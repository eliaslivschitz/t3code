/**
 * What the drawn way of dictation asks of the app that hears. The studio page bundles this file
 * too, to say the same about a canvas, so it must not import any runtime code.
 */
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";

/** Up to ten minutes of 16 kHz, mono, signed 16-bit recognition audio. */
export const MAX_PREVIEW_BYTES = 16_000 * 2 * 600;

const ENDS = new Set(["mic", "engine", "draft"]);
/** A step in the person's own words is kept, but nothing carries it out yet. */
const isStep = (type: string) => !ENDS.has(type) && !type.startsWith("own-");

/** Whether the way has steps of its own, and is not only the recognition of a computer. */
export function hasDrawnSteps(steps: SpeechSteps | null | undefined): steps is SpeechSteps {
  if (!steps) return false;
  const from = new Set(["mic"]);
  for (const id of from) for (const wire of steps.wires) if (wire.from === id) from.add(wire.to);
  const to = new Set(["draft"]);
  for (const id of to) for (const wire of steps.wires) if (wire.to === id) to.add(wire.from);
  return steps.nodes.some(({ id, type }) => isStep(type) && from.has(id) && to.has(id));
}

/** The draft takes the words together at the end, though they are written while they are spoken. */
export const entersAtOnce = (steps: SpeechSteps | null | undefined) =>
  steps?.nodes.some((node) => node.type === "draft" && node.params.enter === "once") === true;

const localRecognizer = { id: "zipformer", type: "zipformer", params: { pause: 1 } };
const defaultDeviceSteps: SpeechSteps = {
  nodes: [localRecognizer],
  wires: [
    { from: "mic", out: "out", to: "zipformer", in: "in" },
    { from: "zipformer", out: "out", to: "draft", in: "in" },
  ],
};

/** Old device pipelines used the computer's reserved engine endpoint for local recognition. */
export function deviceDictationSteps(steps: SpeechSteps | null | undefined): SpeechSteps {
  if (!steps) return defaultDeviceSteps;
  if (!steps.nodes.length && !steps.wires.length) return { ...steps, ...defaultDeviceSteps };
  if (!steps.wires.some((wire) => wire.to === "engine" || wire.from === "engine")) return steps;
  if (steps.nodes.some((node) => node.id === "engine" && node.type !== "engine")) return steps;
  const taken = new Set(steps.nodes.map((node) => node.id));
  for (const wire of steps.wires) {
    taken.add(wire.from);
    taken.add(wire.to);
  }
  let id = localRecognizer.id;
  for (let i = 2; taken.has(id); i++) id = "zipformer-" + i;
  const rename = (endpoint: string) => (endpoint === "engine" ? id : endpoint);
  const engine = steps.nodes.find((node) => node.id === "engine");
  return {
    ...steps,
    nodes: [
      ...steps.nodes.filter((node) => node.id !== "engine"),
      { ...engine, ...localRecognizer, id },
    ],
    wires: steps.wires.map((wire) => ({ ...wire, from: rename(wire.from), to: rename(wire.to) })),
  };
}
