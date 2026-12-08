import { liveCaptionStatus, type LiveCaptionsStore } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react";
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
  const gt = useGT();
  const status = liveCaptionStatus(useSyncExternalStore(captions.subscribe, captions.get));
  if (!status) return null;
  switch (status.kind) {
    case "reconnecting":
      return gt`Reconnecting…`;
    case "sent":
      return gt`Sent to the thread`;
    case "notSent":
      return gt`Not sent to the thread`;
    case "stopped":
      return gt`Stopped the agent`;
    case "notStopped":
      return gt`Could not stop the agent`;
    case "update":
      return gt`Told you about a thread update`;
    case "checked":
      return gt`Checked the thread`;
    case "notChecked":
      return gt`Could not read the thread`;
    case "waiting":
      return gt`Agent is waiting: ${{ request: status.request }}`;
    case "working":
      return status.step ? gt`Agent is working: ${{ step: status.step }}` : gt`Agent is working`;
  }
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
