import {
  CommonActions,
  getStateFromPath,
  StackActions,
  type LinkingOptions,
  type NavigationAction,
  type ParamListBase,
} from "@react-navigation/native";
import type { StudioHost } from "@t3tools/client-runtime/studio/host";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { environmentCatalog } from "../../connection/catalog";
import {
  canAttachStudioPage,
  isAndroidControlAvailable,
  openAndroidControlScreen,
} from "../../lib/native/android-control";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { magicComposerSync } from "../../state/magicComposerSync";
import { connectedEnvironmentIdsAtom, environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { studioCanvasEnvironment } from "../../state/studioCanvases";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { cameraTakeEnvironment } from "../camera/cameraUploads";
import { nativeCamera } from "../camera/nativeCamera";
import { studioPhone } from "../camera/studioPhone";
import { studioReadAloud } from "../read-aloud/studioReadAloud";
import { isSettingsRoute } from "../settings/settings-navigation";
import { studioVoice } from "../voice-input/studioVoice";
import { mobileAssistantPipelines } from "../voice-input/assistantPipeline";
import { liteDictation } from "../voice-input/liteDictation";
import { mobileLocalCanvases } from "./localCanvases";

export function createStudioHost(app: {
  readonly onClose?: (() => void) | undefined;
  readonly navigation: {
    readonly dispatch: (action: NavigationAction) => void;
    readonly canGoBack: () => boolean;
    readonly goBack: () => void;
  };
  readonly linking: LinkingOptions<ParamListBase>["config"];
  readonly chosenEnvironment: () => EnvironmentId | null;
  readonly chooseSettingsEnvironment: (environmentId: EnvironmentId) => void;
}): StudioHost {
  const { navigation } = app;
  return {
    registry: appAtomRegistry,
    catalog: environmentCatalog,
    presentations: environmentPresentations,
    session: environmentSession,
    server: serverEnvironment,
    magicComposer: magicComposerEnvironment,
    magicComposerSync,
    cameraTakes: cameraTakeEnvironment,
    canvases: studioCanvasEnvironment,
    localCanvases: mobileLocalCanvases,
    configureDictation: async (host, input) =>
      (await import("@t3tools/sound-studio/ways")).configureDictation(host, input, liteDictation),
    assistantPipelines: mobileAssistantPipelines,
    projects: environmentProjects,
    threads: {
      threadShellsAtom: environmentThreadShells.allThreadShellsAtom,
      threadShellAtom: environmentThreadShells.threadShellAtom,
      commands: threadEnvironment,
      start: { source: "mobile", newId: uuidv4, turn: threadEnvironment.startTurn },
    },
    phone: studioPhone,
    voice: studioVoice,
    readAloud: studioReadAloud,
    sound: canAttachStudioPage() ? "here" : isAndroidControlAvailable() ? "window" : "none",
    preferredEnvironment: () =>
      app.chosenEnvironment() ?? appAtomRegistry.get(connectedEnvironmentIdsAtom)[0] ?? null,
    // Everything opens on top of the studio, so Back returns to it.
    open: (target, environmentId) => {
      if (target.to === "sound") openAndroidControlScreen("sound-studio");
      else if (target.to === "camera") {
        // Two camera screens would share one camera, so an open one is used again.
        if (nativeCamera)
          navigation.dispatch(CommonActions.navigate("Camera", undefined, { pop: true }));
      } else if (target.to === "thread") {
        if (environmentId)
          navigation.dispatch(StackActions.push("Thread", { environmentId, threadId: target.id }));
      } else {
        const page = getStateFromPath(`settings/${target.page}`, app.linking)?.routes.at(-1);
        if (!page || page.name === "Settings" || !isSettingsRoute(page.name)) return;
        navigation.dispatch(CommonActions.navigate(page.name, page.params));
        if (environmentId) app.chooseSettingsEnvironment(environmentId);
      }
    },
    leave:
      app.onClose ??
      (() => {
        if (navigation.canGoBack()) navigation.goBack();
        else navigation.dispatch(StackActions.replace("Home"));
      }),
  };
}
