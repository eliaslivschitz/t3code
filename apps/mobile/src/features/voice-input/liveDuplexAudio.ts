import { requireOptionalNativeModule } from "expo";

export type LiveCallNotification = {
  readonly title: string;
  readonly text: string;
  readonly hangUp: string;
};

export type ThreadRecordingNotification = {
  readonly title: string;
  readonly stop: string;
  readonly saving: string;
};

type LiveDuplexModule = {
  startThreadRecordingService?(id: string, title: string, stop: string): Promise<boolean>;
  saveThreadRecording?(label: string): Promise<void>;
  stopThreadRecordingService?(): Promise<void>;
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

let recordingId = 0;

export function keepThreadRecording(notification: ThreadRecordingNotification, stop: () => void) {
  if (!native?.startThreadRecordingService || !native.stopThreadRecordingService) return null;
  const id = String(++recordingId);
  let ready = false;
  let released = false;
  let saving = false;
  const subscription = native.addListener("onStopThreadRecording", (event) => {
    if (!released && event.id === id) stop();
  });
  void native.startThreadRecordingService(id, notification.title, notification.stop).then(
    (started) => {
      ready = started;
    },
    () => {},
  );
  return {
    ready: () => ready && !released && !saving,
    save: () => {
      if (saving || released) return;
      saving = true;
      void native.saveThreadRecording?.(notification.saving).catch(() => {});
    },
    release: () => {
      released = true;
      subscription.remove();
      void native.stopThreadRecordingService?.().catch(() => {});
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
