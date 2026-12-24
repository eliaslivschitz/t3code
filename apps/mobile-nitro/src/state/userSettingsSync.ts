import { createUserSettingsSync } from "@t3tools/client-runtime/state/user-settings-sync";

import { environmentPresentations } from "./environments.ts";
import { environmentSession, serverEnvironment } from "./server.ts";
import { environmentProjects } from "./threads.ts";

export const userSettingsSync = createUserSettingsSync({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  providersValueAtom: serverEnvironment.providersValueAtom,
  projectsAtom: environmentProjects.projectsAtom,
  updateSettings: serverEnvironment.updateSettings,
});
