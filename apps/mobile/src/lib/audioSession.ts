import { AudioModule, setAudioModeAsync, setIsAudioActiveAsync } from "expo-audio";

export type AudioSessionToken = {
  readonly kind: "playback" | "recording" | "live";
  readonly onCancel?: () => void;
  readonly onRelease?: () => void;
  released: boolean;
};

let owner: AudioSessionToken | null = null;
let pending = Promise.resolve();
let recordingHandoff: { token: AudioSessionToken; done: Promise<void>; finish(): void } | null =
  null;

// Native session calls are async. Finish an old activation before releasing it
// or configuring its successor, so it cannot reactivate a released session.
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
}

export function pauseAudioPlayer(player: { pause(deactivateSession?: boolean): void }): void {
  // Expo Audio otherwise deactivates iOS's shared session 100 ms after pause,
  // even when a video or recorder has already taken ownership.
  if (owner && !owner.released) player.pause(false);
  else player.pause();
}

export function disposeAudioPlayer(player: {
  pause(deactivateSession?: boolean): void;
  release(): void;
}): void {
  void enqueue(async () => {
    try {
      pauseAudioPlayer(player);
    } finally {
      player.release();
    }
  }).catch(() => {});
}

export function acquireAudioSession(
  kind: AudioSessionToken["kind"],
  onCancel?: () => void,
  onRelease?: () => void,
) {
  const token: AudioSessionToken = { kind, onCancel, onRelease, released: false };
  const previous = owner;
  if (recordingHandoff && kind !== "live") return token;
  if (previous && !previous.released) {
    if (previous.kind === "live" || (previous.kind === "recording" && kind === "playback")) {
      return token;
    }
    if (previous.kind === "recording" && kind === "live") {
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      recordingHandoff = { token: previous, done, finish };
    }
  }
  // Publish before cancelling the old player, including callbacks already queued by Expo.
  AudioModule.setAudioSessionOwner?.(true);
  owner = token;
  if (previous && !previous.released) previous.onCancel?.();
  return token;
}

/** Whether something is recording, playing or in a voice conversation. */
export function isAudioSessionHeld(): boolean {
  return owner !== null && !owner.released;
}

export function isAudioSessionOwner(token: AudioSessionToken): boolean {
  return owner === token && !token.released;
}

export async function activateAudioSession(
  token: AudioSessionToken,
  options: {
    readonly nativePlayback?: boolean;
    readonly allowBluetoothRecording?: boolean;
    readonly backgroundPlayback?: boolean;
    readonly mixWithOthers?: boolean;
  } = {},
): Promise<boolean> {
  // Dictation stops the native microphone asynchronously after cancellation. Its release
  // uses the same operation queue, so wait for it before entering the queue.
  if (recordingHandoff && isAudioSessionOwner(token)) await recordingHandoff.done;
  return enqueue(async () => {
    if (!isAudioSessionOwner(token)) return false;
    // Video configures and activates its own native session, including moviePlayback on iOS.
    if (token.kind === "live" || options.nativePlayback) return true;
    await setAudioModeAsync({
      allowsRecording: token.kind === "recording",
      ...(token.kind === "recording" && options.allowBluetoothRecording === false
        ? { allowBluetoothRecording: false }
        : {}),
      interruptionMode: options.mixWithOthers ? "mixWithOthers" : "doNotMix",
      playsInSilentMode: true,
      shouldPlayInBackground: options.backgroundPlayback ?? false,
    });
    if (!isAudioSessionOwner(token)) return false;
    await setIsAudioActiveAsync(true);
    return isAudioSessionOwner(token);
  });
}

export function releaseAudioSession(token: AudioSessionToken): Promise<void> {
  const releaseLive = token.kind === "live" && isAudioSessionOwner(token);
  token.released = true;
  return enqueue(async () => {
    if (recordingHandoff?.token === token) {
      try {
        await setAudioModeAsync({ allowsRecording: false });
        await setIsAudioActiveAsync(false);
      } finally {
        recordingHandoff.finish();
        recordingHandoff = null;
      }
      return;
    }
    if (releaseLive) {
      try {
        await token.onRelease?.();
      } finally {
        if (owner === token) {
          AudioModule.setAudioSessionOwner?.(false);
          owner = null;
        }
      }
      return;
    }
    if (owner !== token || token.kind === "live") return;
    try {
      if (token.kind === "recording") await setAudioModeAsync({ allowsRecording: false });
    } finally {
      if (owner === token) {
        if (token.kind === "recording") await setIsAudioActiveAsync(false);
        // Expo pause releases the native session without disabling its global playback gate.
        // Repeat it after any pending activation, even if playback never started.
        token.onRelease?.();
        if (owner === token) {
          AudioModule.setAudioSessionOwner?.(false);
          owner = null;
        }
      }
    }
  });
}

export function createAudioPlaybackSession(
  player: { play(): void; pause(deactivateSession?: boolean): void },
  nativePlayback = false,
  onRequestedChange?: (requested: boolean, reason?: "pause" | "focus-loss" | "stop") => void,
  backgroundPlayback = false,
  retainSessionOnPause = false,
) {
  let token: AudioSessionToken | null = null;
  const stopPlayer = () => {
    // useAudioPlayer/useVideoPlayer may have disposed the native ref during unmount.
    try {
      if (nativePlayback) player.pause();
      else pauseAudioPlayer(player);
    } catch {}
  };
  const pause = (reason: "pause" | "focus-loss" | "stop" = "pause") => {
    const previous = token;
    const retain = reason === "pause" && retainSessionOnPause;
    if (!retain) token = null;
    onRequestedChange?.(false, reason);
    stopPlayer();
    if (previous && !retain) void releaseAudioSession(previous).catch(() => {});
  };
  const acquire = () => {
    const next = acquireAudioSession("playback", () => pause("focus-loss"), stopPlayer);
    if (!isAudioSessionOwner(next)) {
      stopPlayer();
      return null;
    }
    token = next;
    onRequestedChange?.(true);
    return next;
  };
  return {
    pause: () => pause(),
    stop: () => pause("stop"),
    get requested() {
      return token !== null;
    },
    /** False when another owner refused playback; losing focus later pauses instead. */
    async play(prepare?: () => Promise<void>) {
      const current = token ?? acquire();
      if (!current) return false;
      try {
        await prepare?.();
        if (!(await activateAudioSession(current, { nativePlayback, backgroundPlayback })))
          return true;
        if (token !== current || !isAudioSessionOwner(current)) return true;
        player.play();
        return true;
      } catch (error) {
        if (token === current) pause("stop");
        throw error;
      }
    },
    // A stopped clock is also reported during buffering and seeks. Native
    // pause intent must call pause() separately from playingChange.
    playingChanged(playing: boolean) {
      if (playing && token === null) acquire();
    },
  };
}
