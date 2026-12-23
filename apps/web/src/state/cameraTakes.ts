import { createCameraTakeEnvironmentAtoms } from "@t3tools/client-runtime/state/camera-takes";

import { connectionAtomRuntime } from "../connection/runtime";

export const cameraTakesEnvironment = createCameraTakeEnvironmentAtoms(connectionAtomRuntime);
