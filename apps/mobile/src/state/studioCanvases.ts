import { createStudioCanvasEnvironmentAtoms } from "@t3tools/client-runtime/state/studio-canvases";

import { connectionAtomRuntime } from "../connection/runtime";

export const studioCanvasEnvironment = createStudioCanvasEnvironmentAtoms(connectionAtomRuntime);
