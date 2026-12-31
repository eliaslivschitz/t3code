import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { isFloatingDictation, type KeptRecording } from "@t3tools/client-runtime/voice-input";
import { useGT, useLocale, useMessages } from "gt-react-native";
import * as Sharing from "expo-sharing";
import { useSyncExternalStore } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { keptRecordings, keptRecordingsSize, keptRecordingUri } from "./keptRecordings";

function useStartTime() {
  const format = useMessageTimeFormatter();
  return ({ startedAt }: KeptRecording) => format(new Date(startedAt).toISOString());
}

/** Offers a recording that never reached this draft. Nothing is transcribed or sent by itself. */
export function KeptRecordingNotice(props: {
  readonly recording: KeptRecording;
  readonly rawAudio: boolean;
  readonly disabled: boolean;
  readonly onUse: () => void;
}) {
  const gt = useGT();
  const startTime = useStartTime();
  const { recording } = props;
  return (
    <View className="mx-2 mb-2 gap-2 rounded-xl bg-subtle px-3 py-2">
      <Text accessibilityLiveRegion="polite" className="text-sm text-foreground">
        {recording.fromMillis > 0
          ? gt`Part of your dictation from ${{ time: startTime(recording) }} is not in this message yet.`
          : gt`Your recording from ${{ time: startTime(recording) }} is not in this message yet.`}
      </Text>
      <View className="flex-row justify-end gap-2">
        <Button
          label={gt({ context: "removes a saved voice recording" })`Delete`}
          tone="text"
          onPress={() =>
            void Dialog.confirm({
              title: gt`Delete this recording?`,
              message: gt`What you said in it cannot be recovered.`,
              confirmText: gt({ context: "removes a saved voice recording" })`Delete`,
              destructive: true,
              onConfirm: () => keptRecordings.drop(recording.id),
            })
          }
        />
        <Button
          label={props.rawAudio ? gt`Attach` : gt`Transcribe`}
          disabled={props.disabled}
          onPress={props.onUse}
        />
      </View>
    </View>
  );
}

/** Every recording that waits, also of drafts that are gone, so none takes up space unseen. */
export function KeptRecordingsSection() {
  const gt = useGT();
  const startTime = useStartTime();
  const recordings = useSyncExternalStore(keptRecordings.subscribe, keptRecordings.list);
  const m = useMessages();
  const locale = useLocale();
  if (recordings.length === 0) return null;
  const size = formatAttachmentSize(keptRecordingsSize(recordings), m, locale);
  return (
    <SettingsSection title={gt`Saved recordings, ${{ size }}`}>
      {recordings.map((recording) => (
        <ListRow
          key={recording.id}
          icon="waveform"
          label={recording.label ?? gt`Dictation`}
          description={
            isFloatingDictation(recording.ownerKey)
              ? gt`From ${{ time: startTime(recording) }}, in another app. Tap to share it.`
              : gt`From ${{ time: startTime(recording) }}. Open its message to transcribe it.`
          }
          onPress={() =>
            void Dialog.choose(recording.label ?? gt`Dictation`, [
              {
                text: gt`Share recording`,
                onPress: () => void Sharing.shareAsync(keptRecordingUri(recording)),
              },
              {
                text: gt({ context: "removes a saved voice recording" })`Delete`,
                style: "destructive",
                onPress: () => keptRecordings.drop(recording.id),
              },
            ])
          }
        />
      ))}
    </SettingsSection>
  );
}
