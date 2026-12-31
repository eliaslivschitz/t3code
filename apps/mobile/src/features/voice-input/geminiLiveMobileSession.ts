import {
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
  createGeminiLiveProtocolSession,
  createLiveCaptionsStore,
  createLiveLevels,
  liveCallRequests,
  type GeminiLiveProtocolSession,
  type GeminiLiveProtocolSessionOptions,
  type LiveCallFailure,
  liveCaptureRate,
  type LiveCallOptions,
  type LiveCaptionsStore,
  type LiveLevels,
  type LiveProvider,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { AppState, type AppStateStatus } from "react-native";

import { runDueTimers } from "../../connection/connection-clock";
import { networkArrivals } from "../../connection/platform";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
  type AudioSessionToken,
} from "../../lib/audioSession";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import {
  captureLiveScreenFrame,
  flushLiveDuplexAudio,
  isLiveDuplexAudioAvailable,
  prepareLiveDuplexAudio,
  startLiveCallService,
  startLiveDuplexAudio,
  stopLiveDuplexAudio,
  subscribeLiveCallHangUp,
  subscribeLiveDuplexAudioEnded,
  subscribeLiveDuplexAudioFrames,
  subscribeLiveDuplexAudioPaused,
  writeLiveDuplexAudio,
  type LiveCallNotification,
} from "./liveDuplexAudio";
import { MobileLivePlayback } from "./mobileLivePlayback";
import { runSpeech } from "./voiceDestination";
import { ensureRecordingPermission } from "./voiceRecordingPermission";

export const GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS = GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS;
export const GEMINI_LIVE_SCREEN_MAX_DIMENSION = 1280;
export const GEMINI_LIVE_SCREEN_QUALITY = 75;
export const GEMINI_LIVE_IMAGE_MAX_DIMENSION = 1024;
const GEMINI_LIVE_IMAGE_JPEG_QUALITY = 0.7;

/** Connecting also while a call that lost its line looks for a new one. */
export type GeminiLivePhase = "idle" | "connecting" | "active";
export type GeminiLiveVisual = "none" | "camera" | "screen";
export type GeminiLiveError =
  | LiveCallFailure
  | "unsupported"
  | "microphone_denied"
  | "microphone_failed"
  | "microphone_lost"
  | "camera_denied"
  | "audio_busy"
  | "screen_unavailable"
  | "image_failed";

/** How the composer that shows the call tells the app's pill, which shows it otherwise. */
export const LIVE_CALL_PRESENTER = "live-call";

/** The composer a call began in. */
export type LiveCallOwner = {
  readonly assistant?: boolean;
  /** Its draft: the thread's own, or the new task's until that is sent. */
  readonly key: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly open: () => void;
  /** How the app shows it at first. Its window over other apps shows an assistant call itself. */
  readonly presentation?: "full" | "bubble" | "chat";
};

export type LiveCall = {
  readonly owner: LiveCallOwner;
  readonly provider: LiveProvider;
  /** The machine that hosts the thread and holds the key. */
  readonly machine: string;
  readonly activity: LiveCaptionsStore;
  /** Null when captions are off. */
  readonly captions: LiveCaptionsStore | null;
  readonly levels: LiveLevels;
};

export type GeminiLiveSnapshot = {
  readonly presentation: "full" | "bubble" | "chat";
  readonly muted: boolean;
  readonly phase: GeminiLivePhase;
  /** The microphone is open, which can be before the line to the provider is up. */
  readonly microphone: boolean;
  readonly visual: GeminiLiveVisual;
  readonly error: GeminiLiveError | null;
  /** The call that runs, or the one `error` is about. */
  readonly call: LiveCall | null;
};

export type GeminiLiveMobileDependencies = {
  readonly isAvailable: () => boolean;
  readonly machineName: (environmentId: EnvironmentId) => string;
  /** What the call asks the server that hosts its thread. */
  readonly requests: (
    options: LiveCallOptions,
    environmentId: () => EnvironmentId,
    signal: AbortSignal,
  ) => Pick<LiveCallOptions, "mintToken" | "askThread">;
  readonly requestMicrophonePermission: () => Promise<boolean>;
  readonly requestCameraPermission: () => Promise<boolean>;
  readonly acquireAudioSession: (onCancel: () => void) => AudioSessionToken;
  readonly activateAudioSession: (token: AudioSessionToken) => Promise<boolean>;
  readonly releaseAudioSession: (token: AudioSessionToken) => Promise<void>;
  readonly keepAwake: () => () => void;
  readonly createProtocolSession: (
    options: GeminiLiveProtocolSessionOptions,
  ) => GeminiLiveProtocolSession;
  /** False while another call holds the audio. */
  readonly prepareAudio: (sampleRate: number) => Promise<boolean>;
  readonly startAudio: () => Promise<void>;
  readonly writeAudio: (pcmBase64: string) => Promise<void>;
  readonly flushAudio: () => Promise<void>;
  readonly subscribeAudioFrames: (
    listener: (pcmBase64: string, sampleRate?: number) => void,
  ) => () => void;
  readonly subscribeAudioPaused: (listener: (paused: boolean) => void) => () => void;
  readonly subscribeAudioEnded: (listener: (reason: string) => void) => () => void;
  /** Keeps the call running once the app leaves the screen. False when it can't. */
  readonly startService: (notification: LiveCallNotification) => Promise<boolean>;
  readonly subscribeHangUp: (listener: () => void) => () => void;
  readonly subscribeNetworkChanges: (listener: () => void) => () => void;
  /** Keeps the app's connection to its servers going off screen, for messages and results. */
  readonly runDueTimers: () => void;
  readonly captureScreenFrame: (maxDimension: number, quality: number) => Promise<string | null>;
  /** Resolves a resized JPEG as base64, or null when the user cancels. */
  readonly pickImage: () => Promise<string | null>;
  readonly subscribeAppState: (listener: (state: AppStateStatus) => void) => () => void;
  /** Resolves once the app is on the screen, at once when it already is. */
  readonly appInFront: () => Promise<void>;
};

type ScreenShare = { stopped: boolean; timer: ReturnType<typeof setTimeout> | null };

type Run = {
  readonly playback: MobileLivePlayback;
  readonly abort: AbortController;
  /** What to undo when the call ends. */
  readonly undo: Array<() => void>;
  token: AudioSessionToken | null;
  protocol: GeminiLiveProtocolSession | null;
  screen: ScreenShare | null;
  /** The line to the provider is up. */
  connected: boolean;
  /** The microphone and the speaker run. */
  audible: boolean;
  /** Time from tapping Call until native audio capture/playback started. */
  audioReadyMs?: number;
  /** Whether the call goes on when the app leaves the screen, once Android has answered. */
  keepsRunning: Promise<boolean>;
  /** Permission sheets and pickers background the app on Android; they must not hang up. */
  externalUi: number;
};

export const NO_LIVE_CALL: GeminiLiveSnapshot = {
  presentation: "chat",
  muted: false,
  phase: "idle",
  microphone: false,
  visual: "none",
  error: null,
  call: null,
};

/**
 * The app's voice call: native duplex PCM to and from the provider's socket, plus optional
 * 1 fps visuals (camera frames pushed by the UI, T3 screen capture, or a one-shot image).
 */
export class GeminiLiveMobileSession {
  private readonly deps: GeminiLiveMobileDependencies;
  private run: Run | null = null;
  private snapshot: GeminiLiveSnapshot = NO_LIVE_CALL;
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
      const result = await operation();
      // Android hands over the answer before it brings the app back.
      await this.deps.appInFront();
      return result;
    } finally {
      run.externalUi -= 1;
    }
  }

  /** Starts a call. One that is already running ends first. */
  readonly start = async (
    owner: LiveCallOwner,
    options: LiveCallOptions,
    notification: LiveCallNotification,
  ): Promise<void> => {
    this.hangUp();
    const tapAt = Date.now();
    const { environmentId } = owner;
    const provider = options.provider ?? "gemini";
    const activity = createLiveCaptionsStore();
    const call: LiveCall = {
      activity,
      owner,
      provider,
      machine: this.deps.machineName(environmentId),
      // Its own store, so a spoken chunk re-renders the caption row and not the composer.
      captions: options.preferences?.captions === false ? null : activity,
      levels: createLiveLevels(),
    };
    if (!this.deps.isAvailable()) {
      this.publish({ ...NO_LIVE_CALL, call, error: "unsupported" });
      return;
    }
    const run: Run = {
      playback: new MobileLivePlayback((pcm) => {
        void this.deps.writeAudio(pcm).catch(() => this.end(run, "microphone_lost"));
      }),
      abort: new AbortController(),
      // A downloaded update restarts the app off screen, which would cut the call off.
      undo: [beginForegroundHandoff()],
      token: null,
      protocol: null,
      screen: null,
      connected: false,
      audible: false,
      keepsRunning: Promise.resolve(false),
      externalUi: 0,
    };
    this.run = run;
    this.publish({
      ...NO_LIVE_CALL,
      phase: "connecting",
      presentation: owner.presentation ?? (owner.assistant ? "full" : "chat"),
      call,
    });
    run.undo.push(
      this.deps.subscribeAppState((state) => {
        if (state === "active") this.keepRunning(run, notification);
        else if (state === "background" && run.externalUi === 0) void this.leaveScreen(run);
      }),
    );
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
      run.undo.push(this.deps.keepAwake());
      // Queue native preparation before connect so Android installs the WS ping builder first,
      // while overlapping token minting and socket setup with audio focus/device/AEC setup.
      const preparing = this.deps.prepareAudio(liveCaptureRate(options));
      preparing.catch(() => {});
      this.connect(run, call, { ...options, provider });
      if (!this.isCurrent(run)) return;
      if (!(await preparing)) {
        this.end(run, "audio_busy");
        return;
      }
      if (!this.isCurrent(run)) return;
      await this.deps.startAudio();
      if (!this.isCurrent(run)) return;
      run.audioReadyMs = Math.max(0, Date.now() - tapAt);
      run.playback.start();
      run.audible = true;
      this.showPhase(run);
      this.keepRunning(run, notification);
    } catch {
      this.end(run, "microphone_failed");
    }
  };

  /** Looks for a line while the audio starts. What the caller says before it is up is kept. */
  private connect(run: Run, call: LiveCall, options: LiveCallOptions): void {
    const { signal } = run.abort;
    const protocol = this.deps.createProtocolSession({
      ...options,
      waitForCallerSpeech:
        options.waitForCallerSpeech ??
        (options.assistantScreen !== undefined || call.owner.assistant === true),
      ...this.deps.requests(
        options,
        () => (this.snapshot.call ?? call).owner.environmentId,
        signal,
      ),
      signal,
      ...(options.onRecord
        ? {
            onRecord: (record) => {
              // Skip saving calls where native audio never started (e.g. audio_busy during overlap).
              if (run.audioReadyMs === undefined) return;
              options.onRecord!({
                ...record,
                timings: {
                  ...record.timings,
                  tapToAudioReadyMs: run.audioReadyMs,
                },
              });
            },
          }
        : {}),
      onLevel: call.levels.set,
      onEvent: (event) => {
        if (!this.isCurrent(run)) return;
        if (event.type !== "caption" || call.captions) call.activity.apply(event);
        if (event.type !== "connection") return;
        run.connected = event.state === "live";
        this.showPhase(run);
      },
      onAudioPcm16: (frame) => {
        if (this.run === run) run.playback.enqueue(frame);
      },
      // The caller spoke over the model; drop queued speech immediately.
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
      onClose: (failure) => this.end(run, failure),
    });
    if (!this.isCurrent(run)) return;
    run.protocol = protocol;
    run.undo.push(
      this.deps.subscribeAudioFrames((pcmBase64, sampleRate) => {
        if (!this.snapshot.muted) protocol.sendAudioBase64(pcmBase64, sampleRate);
        else protocol.tick();
        run.playback.tick();
        this.deps.runDueTimers();
      }),
      this.deps.subscribeAudioPaused(protocol.setPaused),
      this.deps.subscribeHangUp(() => this.end(run, null)),
      this.deps.subscribeAudioEnded((reason) =>
        this.end(run, reason === "capture-ended" ? "microphone_lost" : "audio_busy"),
      ),
      this.deps.subscribeNetworkChanges(protocol.networkChanged),
    );
  }

  private showPhase(run: Run): void {
    const microphone = run.audible;
    const phase = run.connected && microphone ? "active" : "connecting";
    if (!this.isCurrent(run)) return;
    if (this.snapshot.phase !== phase || this.snapshot.microphone !== microphone)
      this.publish({ phase, microphone });
  }

  /** Android refuses this while the app is not in front, so it is tried again when it returns. */
  private keepRunning(run: Run, notification: LiveCallNotification): void {
    if (!run.audible) return;
    run.keepsRunning = run.keepsRunning.then(
      (kept) =>
        kept || (this.isCurrent(run) && this.deps.startService(notification).catch(() => false)),
    );
  }

  private async leaveScreen(run: Run): Promise<void> {
    if (!(await run.keepsRunning)) this.end(run, null);
  }

  private end(run: Run, error: GeminiLiveError | null): void {
    if (this.run !== run) return;
    this.run = null;
    run.playback.clear();
    run.abort.abort();
    this.stopScreen(run);
    run.protocol = null;
    for (const undo of run.undo.splice(0)) undo();
    const { token } = run;
    run.token = null;
    // Releasing the live session awaits the native duplex stop through its onRelease.
    if (token) void this.deps.releaseAudioSession(token).catch(() => {});
    this.publish(
      error === null ? NO_LIVE_CALL : { ...NO_LIVE_CALL, call: this.snapshot.call, error },
    );
  }

  readonly present = (presentation: GeminiLiveSnapshot["presentation"]): void => {
    const owner = this.snapshot.call?.owner;
    if (!this.run || !owner?.assistant) return;
    if (presentation !== "chat") this.stopCamera();
    this.publish({ presentation });
    if (presentation === "chat") owner.open();
  };

  readonly toggleMute = (): void => {
    if (this.run) this.publish({ muted: !this.snapshot.muted });
  };

  /** Hangs up an active call or cancels one that is connecting. */
  readonly hangUp = (): void => {
    if (this.run) this.end(this.run, null);
  };

  /** The draft a call began in was sent, so the call goes on with the thread it became. */
  readonly follow = (
    draftKey: string,
    thread: Pick<LiveCallOwner, "key" | "environmentId" | "open">,
  ): void => {
    const { call } = this.snapshot;
    if (call?.owner.key !== draftKey) return;
    const machine = this.deps.machineName(thread.environmentId);
    this.publish({ call: { ...call, machine, owner: { ...call.owner, ...thread } } });
  };

  readonly dismissError = (): void => {
    if (this.snapshot.error !== null) this.publish(this.run ? { error: null } : NO_LIVE_CALL);
  };

  /** Asks for camera access; on success the UI shows the camera and pushes frames. */
  readonly startCamera = async (): Promise<boolean> => {
    const { run } = this;
    if (!run) return false;
    let granted = false;
    try {
      granted = await this.withExternalUi(run, this.deps.requestCameraPermission);
    } catch {
      granted = false;
    }
    if (!this.isCurrent(run) || this.snapshot.presentation !== "chat") return false;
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
    const { run } = this;
    if (!run || this.snapshot.visual !== "camera") return false;
    return run.protocol?.sendVideoJpegBase64(jpegBase64) ?? false;
  };

  readonly toggleScreenShare = (): void => {
    const { run } = this;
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
        // A locked phone has nothing to capture, which is no reason to stop sharing.
        await this.deps.appInFront();
        if (share.stopped) return;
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
    const { run } = this;
    if (!run) return false;
    let image: string | null;
    try {
      image = await this.withExternalUi(run, this.deps.pickImage);
    } catch {
      if (this.isCurrent(run)) this.publish({ error: "image_failed" });
      return false;
    }
    if (!image || !this.isCurrent(run)) return false;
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

const preparedConnection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );

let session: GeminiLiveMobileSession | null = null;
let keepAwakeSequence = 0;

/** The app has one microphone, so it has one call, and the call outlives any one screen. */
export function liveCallSession(): GeminiLiveMobileSession {
  session ??= new GeminiLiveMobileSession({
    isAvailable: isLiveDuplexAudioAvailable,
    machineName: (environmentId) => preparedConnection(environmentId)?.label ?? "",
    requests: (options, environmentId, signal) =>
      liveCallRequests(
        options,
        () => preparedConnection(environmentId()),
        (effect) => runSpeech(effect, signal),
      ),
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
    createProtocolSession: createGeminiLiveProtocolSession,
    prepareAudio: prepareLiveDuplexAudio,
    startAudio: startLiveDuplexAudio,
    writeAudio: writeLiveDuplexAudio,
    flushAudio: flushLiveDuplexAudio,
    subscribeAudioFrames: subscribeLiveDuplexAudioFrames,
    subscribeAudioPaused: subscribeLiveDuplexAudioPaused,
    subscribeAudioEnded: subscribeLiveDuplexAudioEnded,
    startService: startLiveCallService,
    subscribeHangUp: subscribeLiveCallHangUp,
    subscribeNetworkChanges: (listener) => {
      const abort = new AbortController();
      void Effect.runPromiseExit(
        Stream.runForEach(networkArrivals, () => Effect.sync(listener)),
        { signal: abort.signal },
      );
      return () => abort.abort();
    },
    runDueTimers,
    captureScreenFrame: captureLiveScreenFrame,
    pickImage: async () => {
      const picker = await import("expo-image-picker");
      const result = await picker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: false,
        base64: false,
        quality: 1,
        shouldDownloadFromNetwork: true,
      });
      const asset = result.canceled ? undefined : result.assets[0];
      return asset ? await resizeJpegBase64(asset.uri, asset) : null;
    },
    subscribeAppState: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
    appInFront: () =>
      new Promise((resolve) => {
        if (AppState.currentState !== "background") return resolve();
        const subscription = AppState.addEventListener("change", (state) => {
          if (state === "background") return;
          subscription.remove();
          resolve();
        });
      }),
  });
  return session;
}
