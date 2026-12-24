/**
 * What the drawn way of dictation asks of the app that hears. The studio page bundles this file
 * too, to say the same about a canvas, so it must not import any runtime code.
 */
import type { SpeechSteps } from "@t3tools/contracts";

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
