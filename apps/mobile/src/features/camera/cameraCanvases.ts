import {
  keepCameraCanvases,
  type SavedCameraCanvases,
} from "@t3tools/client-runtime/studio/camera-canvases";
import { syncCanvases } from "@t3tools/client-runtime/studio/canvas-sync";
import { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import * as Device from "expo-device";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { studioCanvasEnvironment } from "../../state/studioCanvases";
import { cameraPipelines } from "./cameraPipelines";
import { nativeCamera } from "./nativeCamera";
import { storedValue } from "./storedValue";

const decodeCanvases = Schema.decodeUnknownSync(Schema.Array(StudioCanvas));

const saved = storedValue<SavedCameraCanvases>({
  key: "t3code.studio.canvases.v1",
  fallback: { canvases: [], pipelines: [] },
  read: (text) => {
    const { canvases, pipelines } = JSON.parse(text) as SavedCameraCanvases;
    return { canvases: decodeCanvases(canvases), pipelines };
  },
  write: JSON.stringify,
});

/** Shares the pipelines of the camera with every connected computer, also while it is closed. */
export function installCameraCanvases(): () => void {
  const kept = nativeCamera
    ? keepCameraCanvases({
        pipelines: cameraPipelines,
        saved,
        by: Device.deviceName ?? Device.modelName ?? "Android",
      })
    : Promise.resolve(undefined);
  let stop: (() => void) | undefined,
    stopped = false;
  void kept.then((mine) => {
    if (stopped) return;
    // A phone without a camera of its own still carries them from one computer to another.
    stop = syncCanvases(
      {
        registry: appAtomRegistry,
        presentations: environmentPresentations,
        canvases: studioCanvasEnvironment,
      },
      mine,
    );
  });
  return () => {
    stopped = true;
    stop?.();
  };
}
