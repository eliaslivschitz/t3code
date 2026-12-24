import { pipelinesFromOutside } from "@t3tools/client-runtime/camera/pipelines";
import { applyChanges, equalJson } from "@t3tools/client-runtime/studio/changes";
import { StudioError, type StudioPhone } from "@t3tools/client-runtime/studio/host";
import type { Json } from "@t3tools/client-runtime/studio/protocol";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { cameraAiSettings } from "./cameraAiSettings";
import { cameraLive } from "./cameraLive";
import { onCameraModelsChanged } from "./cameraModels";
import { cameraPipelines } from "./cameraPipelines";
import { autoDownload, clipTapMode, deleteAfterUpload } from "./cameraToggles";
import { cameraTakeEnvironmentId, INBOX_PROJECT_ID } from "./cameraUploads";
import { nativeCamera } from "./nativeCamera";

interface Store {
  readonly load: () => Promise<unknown>;
  readonly snapshot: () => unknown;
  readonly subscribe: (listener: () => void) => () => void;
}
interface Toggle extends Store {
  readonly save: (next: boolean) => Promise<boolean>;
}
const TOGGLES = new Map<string, Toggle>([
  ["camera.clipTap", clipTapMode],
  ["camera.deleteAfterUpload", deleteAfterUpload],
  ["camera.autoDownload", autoDownload],
]);
const receiverId = () => cameraTakeEnvironmentId({ projectId: INBOX_PROJECT_ID });
/** The computer that the next take goes to. */
const receiver: Store = {
  load: async () => receiverId() ?? null,
  snapshot: receiverId,
  subscribe: (listener) => {
    let last = receiverId();
    return appAtomRegistry.subscribe(environmentProjects.projectsAtom, () => {
      const next = receiverId();
      if (next === last) return;
      last = next;
      listener();
    });
  },
};
const STORES = new Map<string, Store>([
  ["camera.pipelines", cameraPipelines],
  ["camera.general", cameraAiSettings],
  ["camera.receiver", receiver],
  ...TOGGLES,
]);

const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;
const valuesOf = (paths: readonly string[]) =>
  Object.fromEntries(paths.map((path) => [path, plain(STORES.get(path)?.snapshot() ?? null)]));
const loadAll = async () => {
  const loaded = await Promise.all([...STORES.values()].map((store) => store.load()));
  if (loaded.includes(undefined))
    throw new StudioError("failed", "The phone could not read what it saved");
};

/** Checks one edit, and answers how to make it. */
function editOf(path: string, value: Json): () => Promise<boolean> {
  if (path === "camera.pipelines") {
    const pipelines = pipelinesFromOutside(value);
    if (!pipelines)
      throw new StudioError("unsupported", "The camera cannot run one of these pipelines");
    return () => cameraPipelines.update(() => pipelines);
  }
  const toggle = TOGGLES.get(path);
  if (!toggle || typeof value !== "boolean")
    throw new StudioError("unsupported", `The phone cannot save this as ${path}`);
  return () => toggle.save(value);
}

/** What the studio page can read and change on this phone. */
export const studioPhone: StudioPhone | undefined = nativeCamera
  ? {
      camera: cameraLive,
      read: async (paths) => {
        await loadAll();
        return valuesOf(paths);
      },
      save: async (changes) => {
        await loadAll();
        const paths = changes.map((change) => change.path);
        const current = valuesOf(paths);
        const merged = applyChanges(current, changes);
        if (merged.conflicts)
          throw new StudioError("conflict", "Someone changed this meanwhile", current);
        // Every edit is checked before the first is made, and nothing waits in between.
        const edits = Object.entries(merged.values)
          .filter(([path, value]) => !equalJson(value, current[path] ?? null))
          .map(([path, value]) => ({
            make: editOf(path, value),
            undo: editOf(path, current[path] ?? null),
          }));
        const stored = await Promise.all(edits.map((edit) => edit.make()));
        if (stored.includes(false)) {
          await Promise.all(edits.flatMap((edit, index) => (stored[index] ? edit.undo() : [])));
          throw new StudioError("failed", "The phone could not store this");
        }
        return valuesOf(paths);
      },
      models: async () =>
        (await nativeCamera!.getAiModels()).map((model) => ({
          id: model.id,
          ready: model.ready,
          sizeBytes: model.ready ? model.localBytes : Math.round(model.sizeMb * 1024 ** 2),
        })),
      onChanged: (listener) => {
        const stops = [
          ...[...STORES.values()].map((store) => store.subscribe(listener)),
          onCameraModelsChanged(listener),
        ];
        return () => {
          for (const stop of stops) stop();
        };
      },
    }
  : undefined;
