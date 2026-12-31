import { requireOptionalNativeModule } from "expo";
import { AppRegistry, Platform } from "react-native";

export type LiveCallNotification = {
  readonly title: string;
  readonly text: string;
  readonly hangUp: string;
};

export type ThreadRecordingNotification = {
  readonly title: string;
  readonly stop: string;
  readonly saving: string;
  readonly paused?: string;
  readonly silent?: string;
};

/** A picture of the screen, taken while a thread dictation runs. */
export type TakenPicture = {
  readonly picture: string;
  readonly uri: string;
  readonly sizeBytes: number;
  readonly atMillis: number;
  readonly held: boolean;
};

export type ThreadPictureSink = {
  /** Where the files go, in a directory that the composer owns. */
  readonly directory: string;
  /** How many more the message takes. */
  readonly room: number;
  /** The app that shows the button has it now. */
  readonly offered: () => void;
  readonly add: (picture: TakenPicture) => void;
  /** It came after the dictation was over. */
  readonly discard: (picture: TakenPicture) => void;
  readonly release: (picture: string, atMillis: number) => void;
};

type LiveDuplexModule = {
  startThreadRecordingService?(id: string, title: string, stop: string): Promise<boolean>;
  saveThreadRecording?(label: string): Promise<void>;
  pauseThreadRecording?(label: string | null): Promise<void>;
  stopThreadRecordingService?(): Promise<void>;
  offerThreadPictures?(id: string, directory: string, room: number): Promise<void>;
  takeThreadPicture?(atMillis: number, held: boolean): Promise<boolean>;
  releaseThreadPicture?(atMillis: number): Promise<void>;
  addListener(
    event: "onThreadPicture",
    listener: (event: TakenPicture & { id: string }) => void,
  ): { remove(): void };
  addListener(
    event: "onThreadPictureReleased",
    listener: (event: { id: string; picture: string; atMillis: number }) => void,
  ): { remove(): void };
  addListener(
    event: "onStopThreadRecording",
    listener: (event: { id: string }) => void,
  ): { remove(): void };
  startLiveCallService?(title: string, text: string, hangUp: string): Promise<boolean>;
  isLiveDuplexAudioAvailable(): boolean;
  prepareLiveDuplexAudio(): Promise<boolean | undefined>;
  /** Missing from app builds that capture only at 16 kHz. */
  prepareLiveDuplexAudioAtRate?(sampleRate: number): Promise<boolean | undefined>;
  startLiveDuplexAudio(): Promise<void>;
  writeLiveDuplexAudio(pcmBase64: string): Promise<void>;
  flushLiveDuplexAudio(): Promise<void>;
  stopLiveDuplexAudio(): Promise<void>;
  captureLiveScreenFrameAsync(maxDimension: number, quality: number): Promise<string | null>;
  addListener(
    event: "onLiveDuplexAudioPaused",
    listener: (payload: { paused: boolean }) => void,
  ): { remove(): void };
  addListener(event: "onLiveCallHangUp", listener: () => void): { remove(): void };
  addListener(
    event: "onLiveDuplexAudioFrame",
    listener: (frame: { pcmBase64: string; sampleRate?: number }) => void,
  ): { remove(): void };
  addListener(
    event: "onLiveDuplexAudioEnded",
    listener: (payload: { reason: string }) => void,
  ): { remove(): void };
};

const native = requireOptionalNativeModule<LiveDuplexModule>("T3VoiceTranscription");

// The recording service starts this task, because React Native stops its timers in the background.
if (Platform.OS === "android" && typeof AppRegistry.registerHeadlessTask === "function") {
  AppRegistry.registerHeadlessTask("T3ThreadRecording", () => () => new Promise<void>(() => {}));
}

export const canTakeThreadPictures = typeof native?.takeThreadPicture === "function";

/** A picture of T3 itself. Other apps are pictured by the floating button, without JavaScript. */
export const threadPicture = {
  take: async (held: boolean) => {
    await native?.takeThreadPicture?.(Date.now(), held).catch(() => false);
  },
  release: () => void native?.releaseThreadPicture?.(Date.now()).catch(() => {}),
};

let recordingId = 0;
/** Well within the time after which the native service stops waiting for the last words. */
const STILL_SAVING_MS = 30_000;

/** `refused` runs when the recording cannot go on once the user leaves the app. */
export function keepThreadRecording(
  notification: ThreadRecordingNotification,
  stop: () => void,
  refused: () => void = () => {},
  pictures: ThreadPictureSink | null = null,
) {
  if (!native?.startThreadRecordingService || !native.stopThreadRecordingService) return null;
  const id = String(++recordingId);
  let state: "starting" | "ready" | "refused" = "starting";
  let released = false;
  let saving = false;
  let told: string | undefined;
  let stillSaving: ReturnType<typeof setInterval> | undefined;
  const settle = (started: boolean) => {
    state = started ? "ready" : "refused";
    if (!started && !released) refused();
    if (started && !released && pictures)
      void native.offerThreadPictures?.(id, pictures.directory, pictures.room).then(
        () => {
          if (!released) pictures.offered();
        },
        () => {},
      );
  };
  const subscriptions = [
    native.addListener("onStopThreadRecording", (event) => {
      if (!released && event.id === id) stop();
    }),
  ];
  if (pictures && canTakeThreadPictures) {
    subscriptions.push(
      native.addListener("onThreadPicture", (event) => {
        if (event.id !== id) return;
        if (released) pictures.discard(event);
        else pictures.add(event);
      }),
      native.addListener("onThreadPictureReleased", (event) => {
        if (event.id === id && !released) pictures.release(event.picture, event.atMillis);
      }),
    );
  }
  void native
    .startThreadRecordingService(id, notification.title, notification.stop)
    .then(settle, () => settle(false));
  return {
    /** Still starting counts: `refused` tells if it does not work out. */
    ready: () => state !== "refused" && !released && !saving,
    /** One line for a user who is in another app, or null once all is well. */
    tell: (what: "paused" | "silent" | null) => {
      const line = what ? notification[what] : undefined;
      if (told === line || saving || released) return;
      told = line;
      void native.pauseThreadRecording?.(line ?? null).catch(() => {});
    },
    save: () => {
      if (saving || released) return;
      saving = true;
      const save = () => native.saveThreadRecording?.(notification.saving).catch(() => {});
      void save();
      // Every request behind this has its own end. The service only gives up on an app that hangs.
      stillSaving = setInterval(save, STILL_SAVING_MS);
    },
    release: () => {
      released = true;
      clearInterval(stillSaving);
      // A picture that was just taken is told before the service has stopped.
      const unsubscribe = () => {
        for (const subscription of subscriptions) subscription.remove();
      };
      void native.stopThreadRecordingService?.().then(unsubscribe, unsubscribe);
    },
  };
}

export function isLiveDuplexAudioAvailable(): boolean {
  return (
    typeof native?.startLiveDuplexAudio === "function" && !!native.isLiveDuplexAudioAvailable?.()
  );
}

function requireDuplex() {
  if (typeof native?.startLiveDuplexAudio !== "function")
    throw new Error("Live duplex audio is unavailable.");
  return native;
}

/** False while another call holds the audio. */
export async function prepareLiveDuplexAudio(sampleRate = 16_000): Promise<boolean> {
  const duplex = requireDuplex();
  const prepared =
    sampleRate !== 16_000 && duplex.prepareLiveDuplexAudioAtRate
      ? duplex.prepareLiveDuplexAudioAtRate(sampleRate)
      : duplex.prepareLiveDuplexAudio();
  return (await prepared) !== false;
}

export async function startLiveDuplexAudio(): Promise<void> {
  await requireDuplex().startLiveDuplexAudio();
}

export async function writeLiveDuplexAudio(pcmBase64: string): Promise<void> {
  await requireDuplex().writeLiveDuplexAudio(pcmBase64);
}

export async function flushLiveDuplexAudio(): Promise<void> {
  await native?.flushLiveDuplexAudio?.();
}

export async function stopLiveDuplexAudio(): Promise<void> {
  await native?.stopLiveDuplexAudio?.();
}

export function subscribeLiveDuplexAudioPaused(listener: (paused: boolean) => void): () => void {
  if (!native?.startLiveCallService) return () => {};
  const subscription = native.addListener("onLiveDuplexAudioPaused", ({ paused }) =>
    listener(paused),
  );
  return () => subscription.remove();
}

export async function startLiveCallService({
  title,
  text,
  hangUp,
}: LiveCallNotification): Promise<boolean> {
  return (await native?.startLiveCallService?.(title, text, hangUp)) ?? false;
}

export function subscribeLiveCallHangUp(listener: () => void): () => void {
  if (!native?.startLiveCallService) return () => {};
  const subscription = native.addListener("onLiveCallHangUp", listener);
  return () => subscription.remove();
}

export function subscribeLiveDuplexAudioFrames(
  listener: (pcmBase64: string, sampleRate?: number) => void,
): () => void {
  const subscription = requireDuplex().addListener(
    "onLiveDuplexAudioFrame",
    ({ pcmBase64, sampleRate }) => listener(pcmBase64, sampleRate),
  );
  return () => subscription.remove();
}

export function subscribeLiveDuplexAudioEnded(listener: (reason: string) => void): () => void {
  const subscription = requireDuplex().addListener("onLiveDuplexAudioEnded", ({ reason }) =>
    listener(reason),
  );
  return () => subscription.remove();
}

export async function captureLiveScreenFrame(
  maxDimension = 1280,
  quality = 75,
): Promise<string | null> {
  return (await native?.captureLiveScreenFrameAsync?.(maxDimension, quality)) ?? null;
}
