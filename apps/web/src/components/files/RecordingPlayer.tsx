import {
  recordingReplayUrl,
  RECORDING_PLAYER as labels,
  RECORDING_TRANSCRIPT_LABEL,
  replayRecording,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { voiceMessageDuration, encodeSpeechPcm16, encodeSpeechWav } from "@t3tools/shared/speech";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { webTranscripts } from "../../speech/recordingTranscripts";
import { AudioPreview } from "./AudioPreview";
import { FileSurfaceFailure, FileSurfaceLoading } from "./fileSurfaceChrome";
import { Button } from "../ui/button";

async function previewRecording(src: string, environmentId: EnvironmentId, signal: AbortSignal) {
  const [{ readEnvironmentSettings }, { openLocalSpeechPage }, response] = await Promise.all([
    import("../../hooks/useSettings"),
    import("../../speech/assistantPipeline"),
    fetch(src, { signal }),
  ]);
  if (!response.ok) throw new Error("Recording unavailable");
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await response.arrayBuffer());
  const worker = new AbortController();
  const stop = () => worker.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", stop, { once: true });
  const result = await replayRecording(
    encodeSpeechPcm16(buffer.getChannelData(0)),
    readEnvironmentSettings(environmentId).speechSteps,
    worker.signal,
    openLocalSpeechPage,
  ).finally(() => {
    signal.removeEventListener("abort", stop);
    stop();
  });
  signal.throwIfAborted();
  const url = URL.createObjectURL(
    new Blob([encodeSpeechWav({ s16le: result.pcm })], { type: "audio/wav" }),
  );
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  return { url, text: result.text };
}

// desktop-only: the native player already keeps playback errors beside the transcript.
function RecordingAudio(props: {
  src: string;
  name: string;
  refreshUrl: (() => Promise<string | null>) | undefined;
}) {
  const gt = useGT();
  const [src, setSrc] = useState<string | null | undefined>(props.src);
  if (src === undefined) return <FileSurfaceLoading />;
  if (src === null) {
    return (
      <FileSurfaceFailure
        message={gt`Unable to load audio.`}
        onRetry={() => {
          if (!props.refreshUrl) {
            setSrc(props.src);
            return;
          }
          setSrc(undefined);
          void props.refreshUrl().then(setSrc, () => setSrc(null));
        }}
      />
    );
  }
  return <AudioPreview src={src} name={props.name} onError={() => setSrc(null)} />;
}

export function RecordingPlayer(props: {
  src: string;
  refreshUrl?: (() => Promise<string | null>) | undefined;
  environmentId: EnvironmentId | undefined;
  sent: boolean;
  recording: { name: string; sizeBytes: number; mimeType: string };
  onError: () => void;
}) {
  const m = useMessages();
  const { environmentId, recording } = props;
  const duration = voiceMessageDuration(recording);
  const caption = useSyncExternalStore(webTranscripts.subscribe, () =>
    environmentId && duration !== null ? webTranscripts.read(environmentId, recording) : undefined,
  );
  const [mode, setMode] = useState<"original" | "busy" | "preview" | "failed">("original");
  const [preview, setPreview] = useState<{ url: string; text: string } | null>(null);
  const task = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the local worker and preview URL when the viewer closes.
  useEffect(() => () => task.current?.abort(), []);
  if (duration === null || !environmentId)
    return <AudioPreview src={props.src} name={recording.name} onError={props.onError} />;
  const listen = () => {
    if (preview) {
      setMode("preview");
      return;
    }
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setMode("busy");
    void recordingReplayUrl(props.src, props.refreshUrl, controller.signal)
      .then((url) => previewRecording(url, environmentId, controller.signal))
      .then((result) => {
        if (controller.signal.aborted) return;
        setPreview(result);
        setMode("preview");
      })
      .catch(() => {
        controller.abort();
        if (task.current === controller) setMode("failed");
      });
  };
  const current = mode === "preview" && preview ? preview : null;
  const original = () => {
    if (mode === "busy") {
      task.current?.abort();
      task.current = null;
    }
    setMode("original");
  };
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3 overflow-y-auto p-5">
      <p className="text-center text-sm text-muted-foreground">
        {m(props.sent ? labels.sent : labels.original)}
      </p>
      {duration <= 600 ? (
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant={current ? "outline" : "default"} onClick={original}>
            {m(labels.original)}
          </Button>
          <Button
            variant={current ? "default" : "outline"}
            disabled={mode === "busy"}
            onClick={listen}
          >
            {m(mode === "busy" ? labels.processing : preview ? labels.filtered : labels.replay)}
          </Button>
        </div>
      ) : null}
      {mode === "failed" ? <p role="status">{m(labels.unavailable)}</p> : null}
      {mode === "busy" ? null : (
        <div className="flex min-h-28">
          <RecordingAudio
            key={current?.url ?? props.src}
            src={current?.url ?? props.src}
            name={recording.name}
            refreshUrl={current ? undefined : props.refreshUrl}
          />
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {m(current ? labels.filtered : RECORDING_TRANSCRIPT_LABEL)}
      </p>
      <p dir="auto" className="select-text whitespace-pre-wrap break-words">
        {(current ? current.text : caption) || m(labels.missing)}
      </p>
    </div>
  );
}
