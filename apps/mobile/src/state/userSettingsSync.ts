import { createUserSettingsSync } from "@t3tools/client-runtime/state/user-settings-sync";

import { environmentPresentations } from "./presentation";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";

export const userSettingsSync = createUserSettingsSync({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  providersValueAtom: serverEnvironment.providersValueAtom,
  projectsAtom: environmentProjects.projectsAtom,
  updateSettings: serverEnvironment.updateSettings,
});
