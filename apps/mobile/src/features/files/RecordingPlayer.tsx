import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  recordingReplayUrl,
  RECORDING_PLAYER as labels,
  RECORDING_TRANSCRIPT_LABEL,
} from "@t3tools/client-runtime/voice-input";
import { useMessages } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useContentTopInset, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { mobileTranscripts } from "../voice-input/recordingTranscripts";
import { recordingPreviewFile, replayOnPhone } from "../voice-input/recordingPreview";
import { hasEnvironmentVoiceCapture } from "../voice-input/voiceDestination";
import { AudioFilePreview } from "./AudioFilePreview";

export function RecordingPlayer(props: {
  uri: string;
  refreshUrl?: (() => Promise<string | null>) | undefined;
  environmentId: string;
  recording: { name: string; sizeBytes: number };
  duration: number;
  draft: boolean;
  onRetry: () => void;
}) {
  const m = useMessages();
  const top = useContentTopInset(),
    bottom = useUnadjustedBottomInset();
  const {
    environmentId,
    recording: { name, sizeBytes },
  } = props;
  const caption = useSyncExternalStore(mobileTranscripts.subscribe, () =>
    mobileTranscripts.read(environmentId, props.recording),
  );
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [replay, setReplay] = useState<{ uri: string; text: string } | null>(null);
  const [mode, setMode] = useState<"original" | "busy" | "preview" | "failed">("original");
  const task = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resolve the private file and release temporary playback resources on navigation.
  useEffect(() => {
    let active = true;
    void recordingPreviewFile(environmentId, { name, sizeBytes })
      .then((file) => (file.exists ? file.uri : null))
      .catch(() => null)
      .then((uri) => {
        if (active) setSaved(uri);
      });
    return () => {
      active = false;
      task.current?.abort();
    };
  }, [environmentId, name, sizeBytes]);
  const preview = saved ?? replay?.uri;
  const listen = () => {
    if (preview) {
      setMode("preview");
      return;
    }
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setMode("busy");
    void recordingReplayUrl(props.uri, props.refreshUrl, controller.signal)
      .then((uri) => replayOnPhone(uri, controller.signal))
      .then((result) => {
        if (controller.signal.aborted) return;
        setReplay(result);
        setMode("preview");
      })
      .catch(() => {
        if (!controller.signal.aborted) setMode("failed");
      });
  };
  const original = () => {
    if (mode === "busy") task.current?.abort();
    setMode("original");
  };
  const current = mode === "preview" && preview ? preview : props.uri;
  const transcript = mode === "preview" && replay ? replay.text : caption;
  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{
        gap: 12,
        paddingHorizontal: 16,
        paddingTop: top + 16,
        paddingBottom: bottom + 16,
      }}
    >
      <Text className="text-center text-sm text-foreground-muted">
        {m(props.draft ? labels.original : labels.sent)}
      </Text>
      {saved || (saved === null && hasEnvironmentVoiceCapture && props.duration <= 600) ? (
        <View className="flex-row flex-wrap justify-center gap-2">
          <Button
            tone={mode === "original" ? "primary" : "secondary"}
            label={m(labels.original)}
            onPress={original}
          />
          <Button
            tone={mode === "preview" ? "primary" : "secondary"}
            label={m(
              preview ? labels.filtered : mode === "busy" ? labels.processing : labels.replay,
            )}
            disabled={mode === "busy"}
            onPress={listen}
          />
        </View>
      ) : null}
      {mode === "failed" ? (
        <Text className="text-center text-foreground-muted">{m(labels.unavailable)}</Text>
      ) : null}
      {mode === "busy" ? null : (
        <View className="min-h-48">
          <AudioFilePreview
            key={current}
            uri={current}
            environmentId={EnvironmentId.make(environmentId)}
            onRetry={mode === "preview" ? original : props.onRetry}
          />
        </View>
      )}
      <Text className="text-sm text-foreground-muted">
        {m(mode === "preview" && replay ? labels.filtered : RECORDING_TRANSCRIPT_LABEL)}
      </Text>
      <Text selectable className="text-base text-foreground">
        {transcript || m(labels.missing)}
      </Text>
    </ScrollView>
  );
}
