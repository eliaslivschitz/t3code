import { StudioError, type StudioHost } from "@t3tools/client-runtime/studio/host";

import { parseAppLink } from "../../navigation/appLinks.ts";
import { openTabDetail, threadParams } from "../../navigation/rootNavigation.ts";
import { cameraTakeEnvironment } from "../../state/cameraTakes.ts";
import { environmentCatalog, environmentPresentations } from "../../state/environments.ts";
import { magicComposerEnvironment } from "../../state/magicComposer.ts";
import { magicComposerSync } from "../../state/magicComposerSync.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { studioCanvasEnvironment } from "../../state/studioCanvases.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { chooseSettingsTarget, settingsTargetAtom } from "../settings/EnvironmentPicker.tsx";
import { studioVoice } from "../voice/studioVoice.ts";

export const createStudioHost = (leave: () => void): StudioHost => ({
  registry: appAtomRegistry,
  catalog: environmentCatalog,
  presentations: environmentPresentations,
  session: environmentSession,
  server: serverEnvironment,
  magicComposer: magicComposerEnvironment,
  magicComposerSync,
  cameraTakes: cameraTakeEnvironment,
  canvases: studioCanvasEnvironment,
  projects: environmentProjects,
  threads: { ...environmentThreadShells, commands: threadEnvironment },
  voice: studioVoice,
  sound: "none",
  preferredEnvironment: () => appAtomRegistry.get(settingsTargetAtom)?.environmentId ?? null,
  // Everything opens on top of the studio, so Back returns to it.
  open: (target, environmentId) => {
    if (target.to === "thread" && environmentId) {
      openTabDetail("SettingsTab", "Thread", threadParams(environmentId, target.id));
      return;
    }
    const link = target.to === "settings" ? parseAppLink(`/settings/${target.page}`) : null;
    if (link?.kind !== "settings" || link.screen.name === "Settings")
      throw new StudioError("unsupported", `This app has no page for ${target.to}`);
    if (environmentId) chooseSettingsTarget(environmentId);
    const { name, ...params } = link.screen;
    openTabDetail("SettingsTab", name, params);
  },
  leave,
});
