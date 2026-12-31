import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { mSource as m, msg } from "gt-react-native";
import { Directory, Paths } from "expo-file-system";

import { COMPOSER_ATTACHMENT_DIRECTORY } from "../../lib/composerAttachmentFiles";
import type { DraftComposerImageAttachment } from "../../lib/composerImages";
import { uuidv4 } from "../../lib/uuid";
import {
  appendComposerDraftAttachments,
  composerPictureReference,
  getComposerDraftSnapshot,
  removeComposerDraftAttachment,
} from "../../state/use-composer-drafts";
import type { DictationPictureTarget } from "./dictationPictures";

const twoDigits = (value: number) => String(value).padStart(2, "0");

function screenshotName(atMillis: number) {
  const at = new Date(atMillis);
  const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map(twoDigits).join("-");
  return `${m(msg`Screenshot ${{ time }}`)}.jpg`;
}

/** `existingCount` are attachments the message keeps outside its draft, or null once it is gone. */
export function draftPictures(
  draftKey: string,
  existingCount: () => number | null,
): DictationPictureTarget {
  const drafted = (id: string) =>
    getComposerDraftSnapshot(draftKey).attachments.some((attachment) => attachment.id === id);
  return {
    directory: () => {
      const directory = new Directory(Paths.document, COMPOSER_ATTACHMENT_DIRECTORY);
      directory.create({ idempotent: true, intermediates: true });
      return directory.uri;
    },
    room: () =>
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS -
      (existingCount() ?? PROVIDER_SEND_TURN_MAX_ATTACHMENTS) -
      getComposerDraftSnapshot(draftKey).attachments.length,
    add: (taken) => {
      const attachment: DraftComposerImageAttachment = {
        id: uuidv4(),
        type: "image",
        name: screenshotName(taken.atMillis),
        mimeType: "image/jpeg",
        sizeBytes: taken.sizeBytes,
        fileUri: taken.uri,
        previewUri: taken.uri,
      };
      // The button counted the room, and one picture too many is better than a lost one.
      appendComposerDraftAttachments(draftKey, [attachment], { uncapped: true });
      return { attachment, reference: composerPictureReference(attachment) };
    },
    has: ({ attachment }) => drafted(attachment.id),
    remove: ({ attachment }) => {
      if (drafted(attachment.id)) removeComposerDraftAttachment(draftKey, attachment.id);
    },
  };
}
