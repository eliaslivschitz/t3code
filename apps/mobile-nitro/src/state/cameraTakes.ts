import { createCameraTakeEnvironmentAtoms } from "@t3tools/client-runtime/state/camera-takes";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const cameraTakeEnvironment = createCameraTakeEnvironmentAtoms(connectionAtomRuntime);
