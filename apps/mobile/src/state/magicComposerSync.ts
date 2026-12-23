import { createMagicComposerSync } from "@t3tools/client-runtime/state/magic-composer-sync";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";

export const magicComposerSync = createMagicComposerSync({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  updateSettings: serverEnvironment.updateSettings,
});
