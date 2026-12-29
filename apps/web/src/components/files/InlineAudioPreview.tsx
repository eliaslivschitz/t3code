import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RECORDING_TRANSCRIPT_LABEL } from "@t3tools/client-runtime/voice-input";
import { useMessages } from "gt-react";
import { webTranscripts } from "../../speech/recordingTranscripts";

import { useAssetUrlState } from "~/assets/assetUrls";

import { WorkspaceMutationIdContext } from "../chat/ChatMarkdownMedia";

import { AudioPreview } from "./AudioPreview";
import { useVoiceSource } from "./voiceWaveform";

export function InlineAudioPreview(props: {
  readonly name: string;
  readonly environmentId?: EnvironmentId | undefined;
  readonly resource?: AssetResource | undefined;
  readonly voiceDuration?: number | null;
  readonly recordingBytes?: number;
  readonly file?: File | null;
  readonly onRemove?: (() => void) | undefined;
  readonly src?: string;
  readonly copyMarkdown?: string;
  readonly onOpen?: (() => void) | undefined;
  readonly variant?: "chip" | "bubble";
  readonly workspaceMutationId?: string | null | undefined;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const m = useMessages();
  const transcript = useSyncExternalStore(webTranscripts.subscribe, () =>
    props.voiceDuration && props.environmentId && props.recordingBytes
      ? webTranscripts.read(props.environmentId, {
          name: props.name,
          sizeBytes: props.recordingBytes,
        })
      : undefined,
  );
  const showTranscript = Boolean(transcript && props.onOpen);
  const [visible, setVisible] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const threadWorkspaceMutationId = use(WorkspaceMutationIdContext);
  const workspaceMutationId = props.workspaceMutationId ?? threadWorkspaceMutationId;
  const resource = props.resource;
  const asset = useAssetUrlState(
    visible && !showTranscript ? (props.environmentId ?? null) : null,
    visible && !showTranscript ? (resource ?? null) : null,
    // Its own revision, so opening the file preview still re-mints and the chip sees a file
    // replaced outside a turn.
    workspaceMutationId !== undefined &&
      (resource?._tag === "media-file" ||
        resource?._tag === "workspace-file" ||
        resource?._tag === "draft-workspace-file")
      ? JSON.stringify(["inline-audio", workspaceMutationId])
      : undefined,
  );
  const fileRevision = asset._tag === "Success" ? asset.fileRevision : undefined;
  // A replaced file gets a new revision; it goes in the URL since two mints in the same
  // millisecond sign identical URLs.
  const src =
    !visible || showTranscript
      ? undefined
      : asset._tag !== "Success"
        ? props.src
        : fileRevision === undefined
          ? asset.url
          : `${asset.url}${asset.url.includes("?") ? "&" : "?"}file-revision=${encodeURIComponent(fileRevision)}`;
  const source = useVoiceSource(props.name, props.voiceDuration, props.file, src);
  const failed = asset._tag === "Failure" || (source.url !== undefined && failedSrc === source.url);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- IntersectionObserver defers loading the audio until the element scrolls into view
  useEffect(() => {
    const element = container.current;
    if (!element || showTranscript || visible) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [showTranscript, visible]);

  if (transcript && props.onOpen) {
    return (
      <span className="flex min-w-0 flex-col gap-2 rounded-2xl bg-message p-3">
        <span dir="auto" className="whitespace-pre-wrap wrap-anywhere">
          {transcript}
        </span>
        <button
          type="button"
          className="self-start text-start text-xs text-muted-foreground hover:underline"
          onClick={props.onOpen}
        >
          {m(RECORDING_TRANSCRIPT_LABEL)}
        </button>
      </span>
    );
  }
  return (
    <span
      ref={container}
      data-markdown-copy={props.copyMarkdown}
      className={props.voiceDuration ? "inline-flex max-w-full" : undefined}
    >
      <AudioPreview
        compact
        voice={
          props.voiceDuration
            ? { duration: props.voiceDuration, peaks: source.peaks, remove: props.onRemove }
            : undefined
        }
        variant={props.variant ?? "chip"}
        name={props.name}
        src={source.url ?? ""}
        revision={
          props.resource
            ? JSON.stringify([props.environmentId, props.resource, fileRevision ?? null])
            : (props.src ?? null)
        }
        failed={failed}
        onOpen={props.onOpen}
        onRetry={() => setFailedSrc(null)}
        onError={() => setFailedSrc(source.url ?? null)}
      />
    </span>
  );
}
