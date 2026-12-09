import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
  createGeminiLiveProtocolSession,
  createLiveCaptionsStore,
  mintGeminiLiveToken,
  type LiveCaptionsStore,
  type LiveCallOptions,
  type GeminiLiveProtocolSession,
  type GeminiLiveProtocolSessionOptions,
} from "@t3tools/client-runtime/voice-input";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { AppState, type AppStateStatus } from "react-native";

import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
  type AudioSessionToken,
} from "../../lib/audioSession";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import {
  captureLiveScreenFrame,
  flushLiveDuplexAudio,
  isLiveDuplexAudioAvailable,
  prepareLiveDuplexAudio,
  startLiveDuplexAudio,
  stopLiveDuplexAudio,
  subscribeLiveDuplexAudioEnded,
  subscribeLiveDuplexAudioFrames,
  writeLiveDuplexAudio,
} from "./liveDuplexAudio";
import { MobileLivePlayback } from "./mobileLivePlayback";
import { runSpeech } from "./voiceDestination";
import { ensureRecordingPermission } from "./voiceRecordingPermission";

export const GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS = GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS;
export const GEMINI_LIVE_SCREEN_MAX_DIMENSION = 1280;
export const GEMINI_LIVE_SCREEN_QUALITY = 75;
export const GEMINI_LIVE_IMAGE_MAX_DIMENSION = 1024;
const GEMINI_LIVE_IMAGE_JPEG_QUALITY = 0.7;

export type GeminiLivePhase = "idle" | "connecting" | "active";
export type GeminiLiveVisual = "none" | "camera" | "screen";
export type GeminiLiveError =
  | "unavailable"
  | "microphone_denied"
  | "camera_denied"
  | "audio_busy"
  | "connection_failed"
  | "screen_unavailable"
  | "image_failed";

export type GeminiLiveSnapshot = {
  readonly provider?: LiveCallOptions["provider"];
  readonly phase: GeminiLivePhase;
  readonly visual: GeminiLiveVisual;
  readonly error: GeminiLiveError | null;
  /** The caption strip while a call runs; null when captions are off or no call runs. */
  readonly captions?: LiveCaptionsStore | null;
};

export type GeminiLiveMobileDependencies = {
  readonly isAvailable: () => boolean;
  readonly requestMicrophonePermission: () => Promise<boolean>;
  readonly requestCameraPermission: () => Promise<boolean>;
  readonly acquireAudioSession: (onCancel: () => void) => AudioSessionToken;
  readonly activateAudioSession: (token: AudioSessionToken) => Promise<boolean>;
  readonly releaseAudioSession: (token: AudioSessionToken) => Promise<void>;
  readonly keepAwake: () => () => void;
  readonly mintToken: (
    prepared: PreparedConnection,
    signal: AbortSignal,
    threadMessage: boolean,
    threadSearch: boolean,
    provider?: LiveCallOptions["provider"],
  ) => Promise<{ token: string; threadSearch?: boolean | undefined }>;
  readonly createProtocolSession: (
    options: GeminiLiveProtocolSessionOptions,
  ) => GeminiLiveProtocolSession;
  readonly prepareAudio: () => Promise<void>;
  readonly startAudio: () => Promise<void>;
  readonly writeAudio: (pcmBase64: string) => Promise<void>;
  readonly flushAudio: () => Promise<void>;
  readonly subscribeAudioFrames: (listener: (pcmBase64: string) => void) => () => void;
  readonly subscribeAudioEnded?: (listener: (reason: string) => void) => () => void;
  readonly captureScreenFrame: (maxDimension: number, quality: number) => Promise<string | null>;
  /** Resolves a resized JPEG as base64, or null when the user cancels. */
  readonly pickImage: (
    runExternalUi?: <T>(operation: () => Promise<T>) => Promise<T>,
  ) => Promise<string | null>;
  readonly subscribeAppState: (listener: (state: AppStateStatus) => void) => () => void;
  readonly getAppState?: () => AppStateStatus | string | null | undefined;
};

type ScreenShare = { stopped: boolean; timer: ReturnType<typeof setTimeout> | null };

type Run = {
  readonly playback: MobileLivePlayback;
  readonly abort: AbortController;
  token: AudioSessionToken | null;
  protocol: GeminiLiveProtocolSession | null;
  unsubscribeFrames: (() => void) | null;
  unsubscribeAudioEnded: (() => void) | null;
  releaseKeepAwake: (() => void) | null;
  unsubscribeAppState: (() => void) | null;
  screen: ScreenShare | null;
  /** Permission sheets and pickers background the app on Android; they must not hang up. */
  externalUi: number;
};

const IDLE: GeminiLiveSnapshot = { phase: "idle", visual: "none", error: null };

/**
 * One Gemini Live call: native duplex PCM to and from Gemini's socket, plus optional
 * 1 fps visuals (camera frames pushed by the UI, T3 screen capture, or a one-shot image).
 */
export class GeminiLiveMobileSession {
  private readonly deps: GeminiLiveMobileDependencies;
  private run: Run | null = null;
  private snapshot: GeminiLiveSnapshot = IDLE;
  private readonly listeners = new Set<() => void>();

  constructor(deps: GeminiLiveMobileDependencies) {
    this.deps = deps;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): GeminiLiveSnapshot => this.snapshot;

  private publish(next: Partial<GeminiLiveSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }

  private isCurrent(run: Run): boolean {
    return this.run === run && !run.abort.signal.aborted;
  }

  private async withExternalUi<T>(run: Run, operation: () => Promise<T>): Promise<T> {
    run.externalUi += 1;
    try {
      return await operation();
    } finally {
      run.externalUi -= 1;
    }
  }

  readonly start = async (
    prepared: PreparedConnection,
    options: LiveCallOptions = {},
  ): Promise<void> => {
    if (this.run) return;
    if (!this.deps.isAvailable()) {
      this.publish({ ...IDLE, error: "unavailable", provider: options.provider });
      return;
    }
    const run: Run = {
      playback: new MobileLivePlayback((pcm) => {
        void this.deps.writeAudio(pcm).catch(() => this.end(run, "connection_failed"));
      }),
      abort: new AbortController(),
      token: null,
      protocol: null,
      unsubscribeFrames: null,
      unsubscribeAudioEnded: null,
      releaseKeepAwake: null,
      unsubscribeAppState: null,
      screen: null,
      externalUi: 0,
    };
    this.run = run;
    // Its own store, so a spoken chunk re-renders the caption row and not the composer.
    const captions = options.preferences?.captions !== false ? createLiveCaptionsStore() : null;
    this.publish({
      phase: "connecting",
      visual: "none",
      error: null,
      provider: options.provider,
      captions,
    });
    run.unsubscribeAppState = this.deps.subscribeAppState((state) => {
      if (state === "background" && run.externalUi === 0) this.end(run, null);
    });
    try {
      const granted = await this.withExternalUi(run, this.deps.requestMicrophonePermission);
      if (!this.isCurrent(run)) return;
      if (!granted) {
        this.end(run, "microphone_denied");
        return;
      }
      const token = this.deps.acquireAudioSession(() => this.end(run, "audio_busy"));
      run.token = token;
      if (!(await this.deps.activateAudioSession(token))) {
        this.end(run, "audio_busy");
        return;
      }
      if (!this.isCurrent(run)) return;
      run.releaseKeepAwake = this.deps.keepAwake();
      const mint = () =>
        this.deps.mintToken(
          prepared,
          run.abort.signal,
          Boolean(options.onSendMessage),
          Boolean(options.visibleThread),
          options.provider ?? "gemini",
        );
      const liveToken = await mint();
      if (!this.isCurrent(run)) return;
      run.unsubscribeAudioEnded =
        this.deps.subscribeAudioEnded?.(() => {
          if (this.isCurrent(run)) this.end(run, "connection_failed");
        }) ?? null;
      await this.deps.prepareAudio();
      if (!this.isCurrent(run)) return;
      run.protocol = this.deps.createProtocolSession({
        ...options,
        token: liveToken.token,
        allowThreadSearch: liveToken.threadSearch === true,
        mintToken: () => mint().then((next) => next.token),
        onEvent: (event) => {
          if (this.isCurrent(run)) captions?.apply(event);
        },
        signal: run.abort.signal,
        onReady: () => this.handleReady(run),
        onAudioPcm16: (frame) => {
          if (this.run === run) run.playback.enqueue(frame);
        },
        // Gemini heard the user speak over it; drop queued speech immediately.
        onInterrupted: () => {
          if (this.run !== run) return;
          run.playback.clear();
          void this.deps.flushAudio().catch(() => {});
        },
        onFlushPlayback: () => {
          if (this.run !== run) return;
          if (!run.playback.dropCueAudio()) return;
          run.playback.hold(this.deps.flushAudio().catch(() => {}));
        },
        onClose: (failed) => this.end(run, failed ? "connection_failed" : null),
      });
    } catch {
      this.end(run, "connection_failed");
    }
  };

  private handleReady(run: Run): void {
    if (!this.isCurrent(run)) return;
    run.unsubscribeFrames = this.deps.subscribeAudioFrames((pcmBase64) => {
      run.protocol?.sendAudioBase64(pcmBase64);
    });
    this.deps.startAudio().then(
      () => {
        if (!this.isCurrent(run)) return;
        run.playback.start();
        this.publish({ phase: "active" });
      },
      () => this.end(run, "connection_failed"),
    );
  }

  private end(run: Run, error: GeminiLiveError | null): void {
    if (this.run !== run) return;
    this.run = null;
    run.playback.clear();
    run.abort.abort();
    this.stopScreen(run);
    run.unsubscribeAppState?.();
    run.unsubscribeAppState = null;
    run.unsubscribeFrames?.();
    run.unsubscribeFrames = null;
    run.unsubscribeAudioEnded?.();
    run.unsubscribeAudioEnded = null;
    const protocol = run.protocol;
    run.protocol = null;
    protocol?.close();
    run.releaseKeepAwake?.();
    run.releaseKeepAwake = null;
    const token = run.token;
    run.token = null;
    // Releasing the live session awaits the native duplex stop through its onRelease.
    if (token) void this.deps.releaseAudioSession(token).catch(() => {});
    this.publish({ phase: "idle", visual: "none", error, captions: null });
  }

  /** Hangs up an active call or cancels one that is connecting. */
  readonly hangUp = (): void => {
    if (this.run) this.end(this.run, null);
  };

  readonly dismissError = (): void => {
    if (this.snapshot.error !== null) this.publish({ error: null });
  };

  readonly dispose = (): void => {
    this.hangUp();
    this.listeners.clear();
  };

  private activeRun(): Run | null {
    const run = this.run;
    return run && this.snapshot.phase === "active" && run.protocol ? run : null;
  }

  /** Asks for camera access; on success the UI shows the camera and pushes frames. */
  readonly startCamera = async (): Promise<boolean> => {
    const run = this.activeRun();
    if (!run) return false;
    let granted = false;
    try {
      granted = await this.withExternalUi(run, this.deps.requestCameraPermission);
    } catch {
      granted = false;
    }
    if (!this.isCurrent(run)) return false;
    if (!granted) {
      this.publish({ error: "camera_denied" });
      return false;
    }
    this.stopScreen(run);
    this.publish({ visual: "camera", error: null });
    return true;
  };

  readonly stopCamera = (): void => {
    if (this.snapshot.visual === "camera") this.publish({ visual: "none" });
  };

  /** Sends at most one camera frame per second; extra frames are dropped. */
  readonly sendCameraFrame = (jpegBase64: string): boolean => {
    const run = this.activeRun();
    if (!run || this.snapshot.visual !== "camera") return false;
    return run.protocol?.sendVideoJpegBase64(jpegBase64) ?? false;
  };

  readonly toggleScreenShare = (): void => {
    const run = this.activeRun();
    if (!run) return;
    if (run.screen) {
      this.stopScreen(run);
      this.publish({ visual: "none" });
      return;
    }
    const share: ScreenShare = { stopped: false, timer: null };
    run.screen = share;
    this.publish({ visual: "screen", error: null });
    let misses = 0;
    // The next capture is scheduled only after this one settles, so frames never overlap.
    const tick = async () => {
      share.timer = null;
      let frame: string | null = null;
      try {
        frame = await this.deps.captureScreenFrame(
          GEMINI_LIVE_SCREEN_MAX_DIMENSION,
          GEMINI_LIVE_SCREEN_QUALITY,
        );
      } catch {
        frame = null;
      }
      if (share.stopped || !this.isCurrent(run)) return;
      if (frame) {
        misses = 0;
        run.protocol?.sendVideoJpegBase64(frame);
      } else if (++misses >= 4) {
        this.stopScreen(run);
        this.publish({ visual: "none", error: "screen_unavailable" });
        return;
      }
      share.timer = setTimeout(
        () => void tick(),
        misses ? 180 : GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS,
      );
    };
    void tick();
  };

  private stopScreen(run: Run): void {
    const share = run.screen;
    if (!share) return;
    share.stopped = true;
    if (share.timer !== null) clearTimeout(share.timer);
    run.screen = null;
  }

  readonly shareImage = async (): Promise<boolean> => {
    const run = this.activeRun();
    if (!run) return false;
    let image: string | null;
    try {
      image =
        this.deps.pickImage.length > 0
          ? await this.deps.pickImage((op) => this.withExternalUi(run, op))
          : await this.withExternalUi(run, () => this.deps.pickImage());
    } catch {
      if (this.isCurrent(run)) this.publish({ error: "image_failed" });
      return false;
    }
    if (!this.isCurrent(run)) return false;
    if (this.deps.getAppState?.() === "background") {
      this.end(run, null);
      return false;
    }
    if (!image) return false;
    const sent = run.protocol?.sendVideoJpegBase64(image, true) ?? false;
    if (!sent) this.publish({ error: "image_failed" });
    return sent;
  };
}

function keepScreenAwake(tag: string): () => void {
  const activation = activateKeepAwakeAsync(tag);
  void activation.catch(() => {});
  return () => void activation.then(() => deactivateKeepAwake(tag)).catch(() => {});
}

/** Resizes so the longest edge is at most `maxDimension` and re-encodes as base64 JPEG. */
export async function resizeJpegBase64(
  uri: string,
  size: { readonly width: number; readonly height: number },
  maxDimension = GEMINI_LIVE_IMAGE_MAX_DIMENSION,
): Promise<string | null> {
  const { ImageManipulator, SaveFormat } = await import("expo-image-manipulator");
  const scale = Math.min(1, maxDimension / Math.max(size.width, size.height, 1));
  const context = ImageManipulator.manipulate(uri);
  try {
    if (scale < 1) {
      context.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
      });
    }
    const image = await context.renderAsync();
    try {
      const saved = await image.saveAsync({
        format: SaveFormat.JPEG,
        compress: GEMINI_LIVE_IMAGE_JPEG_QUALITY,
        base64: true,
      });
      void import("expo-file-system")
        .then(({ File }) => new File(saved.uri).delete())
        .catch(() => {});
      return saved.base64 ?? null;
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

let keepAwakeSequence = 0;

export function createGeminiLiveMobileSession(): GeminiLiveMobileSession {
  return new GeminiLiveMobileSession({
    isAvailable: isLiveDuplexAudioAvailable,
    requestMicrophonePermission: async () => (await ensureRecordingPermission()).granted,
    requestCameraPermission: async () => {
      const { Camera } = await import("expo-camera");
      const existing = await Camera.getCameraPermissionsAsync();
      if (existing.granted) return true;
      return (await Camera.requestCameraPermissionsAsync()).granted;
    },
    acquireAudioSession: (onCancel) => acquireAudioSession("live", onCancel, stopLiveDuplexAudio),
    activateAudioSession: (token) => activateAudioSession(token),
    releaseAudioSession,
    keepAwake: () => keepScreenAwake(`gemini-live:${++keepAwakeSequence}`),
    mintToken: async (prepared, signal, threadMessage, threadSearch, provider) =>
      runSpeech(mintGeminiLiveToken(prepared, threadMessage, threadSearch, provider), signal),
    createProtocolSession: createGeminiLiveProtocolSession,
    prepareAudio: prepareLiveDuplexAudio,
    startAudio: startLiveDuplexAudio,
    writeAudio: writeLiveDuplexAudio,
    flushAudio: flushLiveDuplexAudio,
    subscribeAudioFrames: subscribeLiveDuplexAudioFrames,
    subscribeAudioEnded: subscribeLiveDuplexAudioEnded,
    captureScreenFrame: captureLiveScreenFrame,
    pickImage: async (runExternalUi) => {
      const picker = await import("expo-image-picker");
      const openPicker = async () => {
        const endHandoff = beginForegroundHandoff();
        try {
          return await picker.launchImageLibraryAsync({
            mediaTypes: ["images"],
            allowsMultipleSelection: false,
            base64: false,
            quality: 1,
            shouldDownloadFromNetwork: true,
          });
        } finally {
          endHandoff();
        }
      };
      const result = runExternalUi ? await runExternalUi(openPicker) : await openPicker();
      if (AppState.currentState === "background") return null;
      const asset = result.canceled ? undefined : result.assets[0];
      return asset ? resizeJpegBase64(asset.uri, asset) : null;
    },
    subscribeAppState: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
    getAppState: () => AppState.currentState,
  });
}
