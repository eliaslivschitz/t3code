import type { StudioHost } from "@t3tools/client-runtime/studio/host";
import { createLocalCanvases } from "@t3tools/client-runtime/studio/local-canvases";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";

import { environmentCatalog } from "../../connection/catalog";
import { webAssistantPipelines } from "../../speech/assistantPipeline";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { cameraTakesEnvironment } from "../../state/cameraTakes";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { magicComposerSync } from "../../state/magicComposerSync";
import { environmentPresentations } from "../../state/presentation";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { studioCanvasEnvironment } from "../../state/studioCanvases";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { studioReadAloud } from "./studioReadAloud";
import { studioVoice } from "./studioVoice";

export const createStudioHost = (router: AnyRouter): StudioHost => ({
  registry: appAtomRegistry,
  catalog: environmentCatalog,
  presentations: environmentPresentations,
  session: environmentSession,
  server: serverEnvironment,
  magicComposer: magicComposerEnvironment,
  magicComposerSync,
  cameraTakes: cameraTakesEnvironment,
  canvases: studioCanvasEnvironment,
  ...(typeof window !== "undefined" && typeof window.localStorage !== "undefined"
    ? {
        localCanvases: createLocalCanvases({
          getItemSync: (key) => window.localStorage.getItem(key),
          setItemSync: (key, value) => window.localStorage.setItem(key, value),
        }),
      }
    : {}),
  projects: environmentProjects,
  threads: {
    threadShellsAtom: environmentThreadShells.allThreadShellsAtom,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    commands: threadEnvironment,
    start: { source: "web", newId: randomUUID, turn: threadEnvironment.startTurn },
  },
  voice: studioVoice,
  configureDictation: async (host, input) =>
    (await import("@t3tools/sound-studio/ways")).configureDictation(host, input),
  assistantPipelines: webAssistantPipelines,
  readAloud: studioReadAloud,
  sound: "here",
  // A browser that is not on one of the computers has none of its own: the page picks a connected one.
  preferredEnvironment: () => appAtomRegistry.get(localEnvironmentIdAtom),
  open: (target, environmentId) => {
    if (target.to === "thread") {
      if (environmentId)
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: ThreadId.make(target.id) },
        });
    } else if (target.to === "settings") {
      const to = `/settings/${target.page}`;
      if (Object.hasOwn(router.routesByPath, to))
        void router.navigate({ to, search: environmentId ? { machine: environmentId } : {} });
    }
  },
});
