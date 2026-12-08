import { liveCaptionStatus, type LiveCaptions } from "@t3tools/client-runtime/voice-input";
import type { useGT } from "gt-react";
import { PhoneIcon } from "lucide-react";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function liveCaptionsBannerItem(
  captions: LiveCaptions,
  provider: string,
  gt: ReturnType<typeof useGT>,
): ComposerBannerStackItem {
  const status = liveCaptionStatus(captions);
  const description = !status
    ? null
    : status.kind === "reconnecting"
      ? gt`Reconnecting…`
      : status.kind === "sent"
        ? gt`Sent to the thread`
        : status.kind === "notSent"
          ? gt`Not sent to the thread`
          : status.kind === "stopped"
            ? gt`Stopped the agent`
            : status.kind === "notStopped"
              ? gt`Could not stop the agent`
              : status.kind === "update"
                ? gt`Told you about a thread update`
                : status.kind === "checked"
                  ? gt`Checked the thread`
                  : status.kind === "notChecked"
                    ? gt`Could not read the thread`
                    : status.kind === "waiting"
                      ? gt`Agent is waiting: ${{ request: status.request }}`
                      : status.step
                        ? gt`Agent is working: ${{ step: status.step }}`
                        : gt`Agent is working`;
  return {
    id: "live-captions",
    variant: captions.reconnecting ? "warning" : "info",
    icon: <PhoneIcon />,
    title: provider,
    ...(description && { description }),
    children: (
      <p dir="auto" aria-live="polite" className="line-clamp-2 text-sm">
        {captions.speaker === null ? (
          <span className="text-muted-foreground">{gt`Listening…`}</span>
        ) : (
          <>
            <span className="font-medium">
              {captions.speaker === "user" ? gt`You` : provider}
              {": "}
            </span>
            {captions.text}
          </>
        )}
      </p>
    ),
  };
}
