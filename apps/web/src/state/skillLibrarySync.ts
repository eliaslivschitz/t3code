import { createSkillLibrarySync } from "@t3tools/client-runtime/skill-library-sync";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";

export const skillLibrarySync = createSkillLibrarySync({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  skillSyncManifest: serverEnvironment.skillSyncManifest,
  skillList: serverEnvironment.skillList,
  skillSyncExport: serverEnvironment.skillSyncExport,
  skillSyncImport: serverEnvironment.skillSyncImport,
});
