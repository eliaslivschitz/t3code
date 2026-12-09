import {
  liveCaptionStatus,
  liveCaptionStatusText,
  type LiveCaptionsStore,
} from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react";
import { PhoneIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function liveCaptionsBannerItem(
  captions: LiveCaptionsStore,
  provider: string,
): ComposerBannerStackItem {
  return {
    id: "live-captions",
    variant: "info",
    icon: <PhoneIcon />,
    title: provider,
    description: <LiveCaptionStatusText captions={captions} />,
    children: <LiveCaptionLine captions={captions} provider={provider} />,
  };
}

function LiveCaptionStatusText({ captions }: { captions: LiveCaptionsStore }) {
  const resolve = useMessages();
  const status = liveCaptionStatus(useSyncExternalStore(captions.subscribe, captions.get));
  return liveCaptionStatusText(status, resolve);
}

function LiveCaptionLine({
  captions,
  provider,
}: {
  captions: LiveCaptionsStore;
  provider: string;
}) {
  const gt = useGT();
  const { speaker, text } = useSyncExternalStore(captions.subscribe, captions.get);
  return (
    <p dir="auto" aria-live="polite" className="line-clamp-2 text-sm">
      {speaker === null ? (
        <span className="text-muted-foreground">{gt`Listening…`}</span>
      ) : (
        <>
          <span className="font-medium">
            {speaker === "user" ? gt`You` : provider}
            {": "}
          </span>
          {text}
        </>
      )}
    </p>
  );
}
