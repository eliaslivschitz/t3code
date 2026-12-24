import { createStudioCanvasEnvironmentAtoms } from "@t3tools/client-runtime/state/studio-canvases";
import { syncCanvases } from "@t3tools/client-runtime/studio/canvas-sync";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentPresentations } from "./environments.ts";

export const studioCanvasEnvironment = createStudioCanvasEnvironmentAtoms(connectionAtomRuntime);

/** Carries canvases from one connected computer to another. */
export const startCanvasSync = () =>
  syncCanvases({
    registry: appAtomRegistry,
    presentations: environmentPresentations,
    canvases: studioCanvasEnvironment,
  });
