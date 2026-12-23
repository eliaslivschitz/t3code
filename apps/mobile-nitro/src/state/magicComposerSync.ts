import { createMagicComposerSync } from "@t3tools/client-runtime/state/magic-composer-sync";

import { environmentPresentations } from "./environments.ts";
import { environmentSession, serverEnvironment } from "./server.ts";

export const magicComposerSync = createMagicComposerSync({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  updateSettings: serverEnvironment.updateSettings,
});
