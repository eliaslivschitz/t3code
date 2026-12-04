import { requireOptionalNativeModule } from "expo";

type LiveDuplexModule = {
  isLiveDuplexAudioAvailable(): boolean;
  prepareLiveDuplexAudio(): Promise<void>;
  startLiveDuplexAudio(): Promise<void>;
  writeLiveDuplexAudio(pcmBase64: string): Promise<void>;
  flushLiveDuplexAudio(): Promise<void>;
  stopLiveDuplexAudio(): Promise<void>;
  captureLiveScreenFrameAsync(maxDimension: number, quality: number): Promise<string | null>;
  addListener(
    event: "onLiveDuplexAudioFrame",
    listener: (frame: { pcmBase64: string }) => void,
  ): { remove(): void };
  addListener(
    event: "onLiveDuplexAudioEnded",
    listener: (payload: { reason: string }) => void,
  ): { remove(): void };
};

const native = requireOptionalNativeModule<LiveDuplexModule>("T3VoiceTranscription");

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

export async function prepareLiveDuplexAudio(): Promise<void> {
  await requireDuplex().prepareLiveDuplexAudio();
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

export function subscribeLiveDuplexAudioFrames(listener: (pcmBase64: string) => void): () => void {
  const subscription = requireDuplex().addListener("onLiveDuplexAudioFrame", ({ pcmBase64 }) =>
    listener(pcmBase64),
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
