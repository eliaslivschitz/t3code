import type { CameraAiSettings } from "@t3tools/client-runtime/camera/pipelines";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { saveToMediaLibrary } from "../../lib/saveToMediaLibrary";
import { nativeImageGen, type T3ImageGenModule } from "../image-gen/nativeImageGen";
import { nativeCamera, type CameraAiModelProgress } from "./nativeCamera";

/** What a model makes for the picture, and the still it makes it from. */
interface CameraAiShot {
  /** "zoom" redraws the middle of the picture four times larger, "painting" paints from words. */
  readonly kind: "zoom" | "painting";
  /** Null for a painting: it does not start from the picture, which stays live until it is done. */
  readonly still: string | null;
  /** From 0 to 1 while the model works. */
  readonly progress: number;
  readonly result: { readonly uri: string; readonly note: string } | null;
  readonly saved: boolean;
}

export const AI_ZOOM = 4;

/** Stable Diffusion is on the phone, is not, or is this far into its download. */
type Painter = "ready" | "missing" | CameraAiModelProgress;

const PAINTER_STARTING = {
  modelId: "sd",
  bytesDone: 0,
  bytesTotal: 0,
  phase: "download",
} satisfies CameraAiModelProgress;

// Both go on when the camera closes. A second download would write over the first one, and two
// painters do not fit in memory.
let installing: Promise<void> | null = null;
let generating: ReturnType<T3ImageGenModule["generate"]> | null = null;

// Its text encoder was trained on English; other scripts paint something unrelated.
const isEnglish = (words: string) => /[a-z]{2}/i.test(words);
const DEFAULT_WORDS = "cinematic stylized photo, vibrant lighting";

const share = (done: number, total: number) =>
  total > 0 ? Math.min(1, Math.round((done / total) * 100) / 100) : 0;

/** Names the processor that was asked for too when another one took the model. */
export function processorLabel(
  wanted: string,
  backend: string,
  gt: ReturnType<typeof useGT>,
): string {
  const processor = backend.toUpperCase();
  return backend === wanted
    ? processor
    : gt`${{ processor }}, not ${{ other: wanted.toUpperCase() }}`;
}

export function useCameraAiShot(options: {
  readonly settings: CameraAiSettings;
  /** What a live model last said about the picture. */
  readonly caption: string | null;
  readonly recording: boolean;
  readonly onError: (cause: unknown) => void;
}) {
  const gt = useGT();
  const { settings, caption, recording, onError } = options;
  const [shot, setShot] = useState<CameraAiShot | null>(null);
  const [painting, setPainting] = useState(false);
  const [painter, setPainter] = useState<Painter | null>(null);
  const runRef = useRef<object | null>(null);
  const openRef = useRef(true);
  const installProgressRef = useRef<{ remove(): void } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera ends its upscale when the screen goes, which is not an error to show
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
      runRef.current = null;
      installProgressRef.current?.remove();
      nativeCamera?.stopAiUpscale();
    };
  }, []);

  const close = () => {
    runRef.current = null;
    nativeCamera?.stopAiUpscale();
    setShot(null);
  };

  /** Null when the words in the settings are not English. */
  const words =
    settings.sdPromptSource === "custom" && settings.sdCustomPrompt.trim()
      ? isEnglish(settings.sdCustomPrompt)
        ? settings.sdCustomPrompt.trim()
        : null
      : settings.sdPromptSource === "live" && caption && isEnglish(caption)
        ? caption.trim()
        : DEFAULT_WORDS;

  const take = async <Still extends string | null>(
    kind: CameraAiShot["kind"],
    getStill: () => Promise<Still>,
    make: (
      still: Still,
      onProgress: (progress: number) => void,
    ) => Promise<NonNullable<CameraAiShot["result"]>>,
  ) => {
    const run = {};
    runRef.current = run;
    setShot({ kind, still: null, progress: 0, result: null, saved: false });
    const update = (patch: Partial<CameraAiShot>) => {
      if (runRef.current === run) setShot((current) => (current ? { ...current, ...patch } : null));
    };
    try {
      const still = await getStill();
      if (runRef.current !== run) return;
      update({ still });
      update({ result: await make(still, (progress) => update({ progress })) });
    } catch (cause) {
      if (runRef.current !== run) return;
      close();
      onError(cause);
    }
  };

  const zoomIn = () => {
    const camera = nativeCamera;
    if (!camera || runRef.current || generating) return;
    const wanted = settings.visionBackend;
    void take(
      "zoom",
      async () => (await camera.captureAiStill(AI_ZOOM)).uri,
      async (still, onProgress) => {
        const progress = camera.addListener("onAiStillProgress", ({ done, total }) =>
          onProgress(share(done, total)),
        );
        const result = await camera.upscaleAiStill(still, wanted).finally(() => progress.remove());
        const seconds = (result.tookMs / 1000).toFixed(1);
        return {
          uri: result.uri,
          note: [
            `${result.width}×${result.height}`,
            ...(result.backend ? [processorLabel(wanted, result.backend, gt)] : []),
            gt`${{ seconds }} s`,
          ].join(" · "),
        };
      },
    );
  };

  /** Closing the picture or the camera does not stop the painter. */
  const followPainting = (running: Promise<unknown>) => {
    setPainting(true);
    const ended = () => setPainting(false);
    running.then(ended, ended);
  };

  const paint = () => {
    const module = nativeImageGen;
    if (!module || runRef.current || generating || words === null || recording) return;
    void take(
      "painting",
      () => Promise.resolve(null),
      async (_still, onProgress) => {
        const progress = module.addListener("onGenerateProgress", ({ step, totalSteps }) =>
          onProgress(share(step, totalSteps)),
        );
        generating = module
          .generate(words, settings.sdNegativePrompt, settings.sdSteps, Date.now() % 999_999)
          .finally(() => {
            generating = null;
            progress.remove();
          })
          .finally(beginForegroundHandoff());
        followPainting(generating);
        const result = await generating;
        const seconds = Math.round(result.wallMs / 1000);
        return { uri: result.uri, note: gt`${{ seconds }} s · from the words: ${{ words }}` };
      },
    );
  };

  const followInstall = (running: Promise<void>) => {
    setPainter(PAINTER_STARTING);
    installProgressRef.current?.remove();
    installProgressRef.current =
      nativeImageGen?.addListener("onInstallProgress", (event) =>
        setPainter({ ...PAINTER_STARTING, ...event }),
      ) ?? null;
    const ended = (next: Painter) => {
      installProgressRef.current?.remove();
      setPainter(next);
    };
    void running.then(
      () => {
        if (openRef.current) ended("ready");
      },
      (cause: unknown) => {
        if (!openRef.current) return;
        ended("missing");
        onError(cause);
      },
    );
  };

  return {
    shot,
    painting,
    painter,
    words,
    /** Painting takes most of the memory and the NPU, and a take needs both. */
    paintingWaits: recording,
    zoomIn,
    paint,
    close,
    save: () => {
      if (!shot?.result || shot.saved) return;
      const { uri } = shot.result;
      const run = runRef.current;
      const png = uri.endsWith(".png");
      saveToMediaLibrary(
        uri,
        png ? "image/png" : "image/jpeg",
        uri.slice(uri.lastIndexOf("/") + 1),
      ).then(() => {
        if (runRef.current === run) setShot((current) => current && { ...current, saved: true });
      }, onError);
    },
    /** Looks again whether the painter is on the phone, and at what it still does. */
    refreshPainter: () => {
      if (!nativeImageGen || (painter !== null && typeof painter === "object")) return;
      if (generating && !painting) followPainting(generating);
      if (installing) followInstall(installing);
      else {
        void nativeImageGen.status().then(({ modelsReady }) => {
          if (!installing) setPainter(modelsReady ? "ready" : "missing");
        }, onError);
      }
    },
    getPainter: () => {
      if (!nativeImageGen || installing) return;
      installing = nativeImageGen
        .installModels()
        .finally(() => {
          installing = null;
        })
        .finally(beginForegroundHandoff());
      followInstall(installing);
    },
  };
}

export type CameraAiShots = ReturnType<typeof useCameraAiShot>;
