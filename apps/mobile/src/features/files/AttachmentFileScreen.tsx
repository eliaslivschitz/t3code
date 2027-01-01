import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import * as Dialog from "../../components/ui/Dialog";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  clampFileAttachmentUploadBytes,
  formatAttachmentSize,
} from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { msg, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";

import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { useAttachmentDocument } from "../../lib/attachmentDocument";
import { attachmentRouteMetadata } from "../../lib/attachmentDocumentPresentation";
import { nativeViewerErrorMessage } from "../../lib/attachmentDownload";
import { isFileBackedComposerAttachment } from "../../lib/composerImages";
import {
  insertComposerCitation,
  removeComposerDraftAttachment,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useRefreshAssetUrl } from "../../state/assets";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  queuedEditDraftKey,
  useQueuedRunEdit,
  useQueuedRunEditSaving,
} from "../../state/queued-run-edit";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { isZipFile, ZipArchiveView } from "./ZipArchiveView";
import { AttachmentDocumentBody, nativeViewerKind } from "./AttachmentDocumentBody";
import { useAttachmentFileMenu } from "./useAttachmentFileMenu";

export type AttachmentFileRouteParams = {
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly attachmentId: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: string;
  readonly draftKey?: string;
  readonly htmlRender?: "1";
  readonly citeItemId?: string;
};

type AttachmentFileScreenProps = StaticScreenProps<AttachmentFileRouteParams>;

export function AttachmentFileScreen(props: AttachmentFileScreenProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { pendingSendOwnerKey } = useGlobalVoiceInput();
  const route = props.route.params;
  const draftKey = route.draftKey ?? null;
  const draft = useComposerDraft(draftKey);
  const draftAttachment = draftKey
    ? draft.attachments.find((entry) => entry.id === route.attachmentId)
    : undefined;
  const params = { ...route, ...attachmentRouteMetadata(route, draftAttachment) };
  const environmentId = params.environmentId?.trim()
    ? EnvironmentId.make(params.environmentId)
    : null;
  const threadId = params.threadId ? ThreadId.make(params.threadId) : null;
  const threadKey = environmentId && threadId ? scopedThreadKey(environmentId, threadId) : null;
  const saving = useQueuedRunEditSaving(threadKey);
  const edit = useQueuedRunEdit(threadKey);
  const citeDraft = threadKey && edit ? queuedEditDraftKey(threadKey, edit.runId) : threadKey;
  const { sizeBytes } = params;
  const localAttachment =
    draftAttachment && isFileBackedComposerAttachment(draftAttachment) ? draftAttachment : null;
  const document = useAttachmentDocument({
    name: params.name,
    mimeType: params.mimeType,
    sizeBytes,
    attachmentId: params.attachmentId,
    environmentId,
    attachment: localAttachment,
  });
  const [nativeOpen, setNativeOpen] = useState(false);
  const nativeKind = nativeViewerKind(document.kind);
  const [nativeViewer, setNativeViewer] = useState<"pending" | "open" | "unavailable" | null>(
    nativeKind ? "pending" : null,
  );
  const [nativeError, setNativeError] = useState<string | null>(null);
  const pendingNativeError = useRef<string | null>(null);
  const handleBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  const { uri, resource } = document;
  // A file only the native viewer can show opens it as soon as the file resolves.
  if (nativeKind && (nativeViewer === "pending" || nativeViewer === null) && uri) {
    setNativeViewer("open");
    setNativeOpen(true);
  }
  // Mint a fresh URL: cached URLs may expire in the background before Quick Look or ACTION_VIEW opens.
  const nativeSource = ((): FilePreviewSource | null => {
    const kind = nativeKind ?? "document";
    const base = { kind, name: params.name, mimeType: params.mimeType };
    if (localAttachment) return { ...base, attachment: localAttachment };
    if (environmentId) return { ...base, environmentId, resource };
    return uri ? { ...base, uri } : null;
  })();
  const handleNativeOpenError = (error: unknown) => {
    pendingNativeError.current = nativeViewerErrorMessage(error, messages);
  };
  const handleNativeClose = () => {
    setNativeOpen(false);
    const message = pendingNativeError.current;
    pendingNativeError.current = null;
    if (nativeViewer === null) {
      if (message) Dialog.alert(messages(msg("Could not open document")), message);
      return;
    }
    if (message) {
      setNativeError(message);
      setNativeViewer("unavailable");
      return;
    }
    handleBack();
  };
  const removeFromDraft = () => {
    if (!draftKey) return;
    removeComposerDraftAttachment(draftKey, params.attachmentId);
    handleBack();
  };

  const openViewer = () => {
    setNativeViewer((current) => (current === null ? null : "open"));
    setNativeOpen(true);
  };
  const fileMenu = useAttachmentFileMenu(document, {
    onOpenViewer: openViewer,
    onRemoveFromDraft: draftKey ? removeFromDraft : undefined,
  });
  const subtitle =
    sizeBytes > 0
      ? draftKey
        ? gt`Draft attachment · ${{ size: formatAttachmentSize(sizeBytes, messages, locale) }}`
        : gt`Attachment · ${{ size: formatAttachmentSize(sizeBytes, messages, locale) }}`
      : draftKey
        ? gt`Draft attachment`
        : gt`Attachment`;
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const capabilities = useEnvironmentServerConfig(environmentId)?.environment.capabilities;

  if (document.kind === "archive" && isZipFile(params) && !document.error) {
    return (
      <ZipArchiveView
        name={params.name}
        subtitle={subtitle}
        sizeBytes={sizeBytes}
        uri={uri}
        isLocal={localAttachment !== null}
        refresh={refresh}
        environmentId={environmentId}
        // Entries go to the thread's chat composer, also from a question-answer draft.
        draftKey={threadKey ?? draftKey}
        maxAttachmentBytes={
          capabilities?.attachmentUploads && capabilities.fileAttachments
            ? clampFileAttachmentUploadBytes(capabilities.fileAttachments.maxUploadBytes)
            : undefined
        }
        onSave={() => void document.share()}
        onRemove={draftKey ? removeFromDraft : null}
      />
    );
  }

  return (
    <View className="flex-1 bg-sheet">
      <AppBar
        title={voiceMessageDuration(params) === null ? params.name : gt`Audio`}
        subtitle={subtitle}
        onBack={handleBack}
        menus={[fileMenu]}
      />
      <AttachmentDocumentBody
        sizeBytes={sizeBytes}
        draft={!!draftKey}
        document={document}
        name={params.name}
        environmentId={environmentId}
        htmlRender={params.htmlRender === "1"}
        onCite={
          environmentId &&
          threadId &&
          params.citeItemId &&
          citeDraft &&
          !saving &&
          pendingSendOwnerKey !== citeDraft
            ? (text) => {
                const citation = htmlRenderCitation(
                  { environmentId, threadId },
                  params.citeItemId!,
                  text,
                );
                const inserted = insertComposerCitation(citeDraft, citation);
                if (inserted) handleBack();
                else
                  Dialog.alert(
                    gt`Could not add quote`,
                    gt`This quote would make the message too long to send. Shorten the draft or select less text.`,
                  );
                return inserted;
              }
            : undefined
        }
        nativeViewer={nativeViewer}
        nativeError={nativeError}
        onOpenNative={openViewer}
      />
      {nativeOpen && nativeSource ? (
        <FilePreviewModal
          source={nativeSource}
          onRequestClose={handleNativeClose}
          onOpenError={handleNativeOpenError}
        />
      ) : null}
    </View>
  );
}
