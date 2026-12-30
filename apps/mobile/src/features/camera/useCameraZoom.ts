import type { ComputeBackend } from "@t3tools/client-runtime/camera/pipelines";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import { saveToMediaLibrary } from "../../lib/saveToMediaLibrary";
import { processorLabel } from "./CameraAiStatus";
import { nativeCamera } from "./nativeCamera";

export const AI_ZOOM = 4;

/** The middle of the picture, and what the model makes of it. */
interface CameraZoomShot {
  readonly still: string | null;
  /** From 0 to 1 while the model works. */
  readonly progress: number;
  readonly result: { readonly uri: string; readonly note: string } | null;
  readonly saved: "no" | "saving" | "yes";
}

// A run that was cancelled still ends what the native side is at, and that would stop the next one.
let lastRun: Promise<unknown> = Promise.resolve();

export function useCameraZoom(onError: (cause: unknown) => void) {
  const gt = useGT();
  const [shot, setShot] = useState<CameraZoomShot | null>(null);
  const runRef = useRef<object | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native model stops when the screen goes, which is not an error to show
  useEffect(
    () => () => {
      runRef.current = null;
      nativeCamera?.stopAiUpscale();
    },
    [],
  );

  const close = () => {
    runRef.current = null;
    nativeCamera?.stopAiUpscale();
    setShot(null);
  };

  const zoomIn = async (wanted: ComputeBackend) => {
    const camera = nativeCamera;
    if (!camera || runRef.current) return;
    const run = {};
    runRef.current = run;
    const isCurrent = () => runRef.current === run;
    const update = (patch: Partial<CameraZoomShot>) => {
      if (isCurrent()) setShot((current) => current && { ...current, ...patch });
    };
    setShot({ still: null, progress: 0, result: null, saved: "no" });
    const redraw = async () => {
      if (!isCurrent()) return null;
      const still = await camera.captureAiStill(AI_ZOOM);
      if (!isCurrent()) return null;
      update({ still: still.uri });
      const progress = camera.addListener("onAiStillProgress", ({ done, total }) =>
        update({ progress: total > 0 ? Math.min(1, done / total) : 0 }),
      );
      return camera.upscaleAiStill(still.uri, wanted).finally(() => progress.remove());
    };
    // Outside the try: the React Compiler skips a hook with conditional values inside one.
    const noteOf = (result: NonNullable<Awaited<ReturnType<typeof redraw>>>) => {
      const seconds = (result.tookMs / 1000).toFixed(1);
      return [
        `${result.width}×${result.height}`,
        ...(result.backend ? [processorLabel(wanted, result.backend, gt)] : []),
        gt`${{ seconds }} s`,
      ].join(" · ");
    };
    const redrawing = lastRun.then(redraw);
    lastRun = redrawing.catch(() => undefined);
    try {
      const result = await redrawing;
      if (!result) return;
      update({ result: { uri: result.uri, note: noteOf(result) } });
    } catch (cause) {
      if (!isCurrent()) return;
      close();
      onError(cause);
    }
  };

  const save = () => {
    if (!shot?.result || shot.saved !== "no") return;
    const { uri } = shot.result;
    const run = runRef.current;
    const mark = (saved: CameraZoomShot["saved"]) => {
      if (runRef.current === run) setShot((current) => current && { ...current, saved });
    };
    mark("saving");
    saveToMediaLibrary(uri, "image/jpeg", uri.slice(uri.lastIndexOf("/") + 1)).then(
      () => mark("yes"),
      (cause: unknown) => {
        mark("no");
        onError(cause);
      },
    );
  };

  return { shot, zoomIn, close, save };
}
