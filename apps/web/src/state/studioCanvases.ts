import { createStudioCanvasEnvironmentAtoms } from "@t3tools/client-runtime/state/studio-canvases";
import { syncCanvases } from "@t3tools/client-runtime/studio/canvas-sync";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";

export const studioCanvasEnvironment = createStudioCanvasEnvironmentAtoms(connectionAtomRuntime);

/** Carries canvases from one connected computer to another. */
export const startCanvasSync = () =>
  syncCanvases({
    registry: appAtomRegistry,
    presentations: environmentPresentations,
    canvases: studioCanvasEnvironment,
  });
