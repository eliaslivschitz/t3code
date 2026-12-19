import { createMagicComposerEnvironmentAtoms } from "@t3tools/client-runtime/state/magic-composer";
export {
  createMagicComposerSession,
  magicComposerSessionDisplay,
} from "@t3tools/client-runtime/state/magic-composer-session";
export type {
  MagicComposerSessionInput,
  MagicComposerSessionIdentity,
  MagicComposerSessionSnapshot,
} from "@t3tools/client-runtime/state/magic-composer-session";
export type { MagicComposerDeliveryOutcome } from "@t3tools/client-runtime/state/magic-composer";

import { connectionAtomRuntime } from "../connection/runtime";

export const magicComposerEnvironment = createMagicComposerEnvironmentAtoms(connectionAtomRuntime);
