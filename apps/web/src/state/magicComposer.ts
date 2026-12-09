import { createMagicComposerEnvironmentAtoms } from "@t3tools/client-runtime/state/magic-composer";

import { connectionAtomRuntime } from "../connection/runtime";

export const magicComposerEnvironment = createMagicComposerEnvironmentAtoms(connectionAtomRuntime);
