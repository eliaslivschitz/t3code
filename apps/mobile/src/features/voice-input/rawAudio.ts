import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@t3tools/client-runtime/state/attachments";
import {
  transcribeLocalRecording,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import { appAtomRegistry } from "../../state/atom-registry";
import { localCaptionTranscriberAtom } from "./phoneSteps";
import { cacheRecordingPreview } from "./recordingPreview";
import { mobileTranscripts } from "./recordingTranscripts";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import {
  encodeSpeechWav,
  m4aRecordingName,
  type SelectableAudioModel,
} from "@t3tools/shared/speech";
import { translatableMessage } from "@t3tools/client-runtime/errors";
import { getMessages, msg } from "gt-react-native";
import { Platform } from "react-native";

import {
  isComposerFileValidationError,
  createComposerFileAttachment,
  createGeneratedComposerAttachment,
  removePersistedComposerAttachmentFile,
} from "../../lib/composerImages";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";
import { appendComposerDraftAttachments } from "../../state/use-composer-drafts";
import { decodeRecording } from "./voiceDestination";

export async function attachVoiceRecording(input: {
  readonly previewPcm?: Uint8Array | undefined;
  readonly caption: string | undefined;
  readonly environmentId: string;
  readonly draftKey: string;
  readonly uri: string;
  readonly driver: string | undefined;
  readonly selectableModels: readonly SelectableAudioModel[];
  readonly capabilities: object | undefined;
  readonly durationMillis: number | undefined;
  readonly signal: AbortSignal;
  readonly maxBytes: number;
  readonly readExistingCount: () => number | null;
}) {
  const operation = startComposerDraftOperation(input.draftKey);
  const cancelled = () => input.signal.aborted || operation.signal.aborted;
  try {
    const maxBytes = clampFileAttachmentUploadBytes(input.maxBytes);
    const name = m4aRecordingName(
      input.uri,
      input.driver,
      input.durationMillis,
      Date.now(),
      input.capabilities,
      input.selectableModels,
    );
    const attachment = name
      ? await createComposerFileAttachment({
          uri: input.uri,
          name,
          mimeType: "audio/mp4",
          sizeBytes: null,
          maxBytes,
        })
      : await createWavAttachment(input.uri, maxBytes, cancelled);
    if (!attachment) return "cancelled" as const;
    const existingCount = input.readExistingCount();
    if (cancelled() || existingCount === null) {
      await removePersistedComposerAttachmentFile(attachment.fileUri);
      return "cancelled" as const;
    }
    const rejected = appendComposerDraftAttachments(input.draftKey, [attachment], {
      maxAttachments: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - existingCount,
      addition: operation.addition,
    });
    if (rejected) {
      throw new VoiceTranscriptionError({
        code: "transcription-failed",
        ...translatableMessage(
          msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
        ),
      });
    }
    // The only attachment is the original above. A private preview cannot block or alter delivery.
    if (input.previewPcm)
      void cacheRecordingPreview(input.environmentId, attachment, input.previewPcm).catch(() => {});
    if (Platform.OS === "android") {
      const caption = input.caption;
      if (caption === undefined) {
        const engine = appAtomRegistry.get(localCaptionTranscriberAtom);
        if (engine)
          return {
            reading: mobileTranscripts.capture(input.environmentId, attachment, (signal) =>
              transcribeLocalRecording(engine, input.uri, signal),
            ),
          };
      } else if (caption) {
        await mobileTranscripts.capture(input.environmentId, attachment, async () => caption);
      }
      return;
    }
    return {
      reading: mobileTranscripts.capture(input.environmentId, attachment, async (signal) => {
        const engine = appAtomRegistry.get(localCaptionTranscriberAtom);
        return transcribeLocalRecording(engine, input.uri, signal);
      }),
    };
  } catch (error) {
    if (isComposerFileValidationError(error)) {
      throw new VoiceTranscriptionError({ code: "transcription-failed", message: error.message });
    }
    throw error;
  } finally {
    operation.finish();
  }
}

async function createWavAttachment(uri: string, maxBytes: number, cancelled: () => boolean) {
  const pcm = await decodeRecording(uri);
  if (cancelled()) return null;
  if (!pcm.length || pcm.length % 2) {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
    });
  }
  const contents = encodeSpeechWav({ s16le: pcm });
  const name = `recording-${Date.now()}.wav`;
  if (contents.byteLength > maxBytes) {
    const m = await getMessages();
    throw new VoiceTranscriptionError({
      code: "unavailable",
      message: fileAttachmentTooLargeMessage(m(msg("Audio")), maxBytes, m),
    });
  }
  return createGeneratedComposerAttachment({
    contents,
    name,
    mimeType: "audio/wav",
    maxBytes,
  });
}
