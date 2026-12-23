import {
  liveCaptionPlaceholder,
  liveCaptionStatus,
  liveCaptionStatusText,
  type LiveCaptionsStore,
} from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react";
import { PhoneIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { textDirection } from "~/textDirection";
import { ComposerBanner } from "./ComposerBanner";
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
    children: <LiveCaptionLine captions={captions} />,
  };
}

function LiveCaptionStatusText({ captions }: { captions: LiveCaptionsStore }) {
  const resolve = useMessages();
  const status = liveCaptionStatus(useSyncExternalStore(captions.subscribe, captions.get));
  return <span aria-live="polite">{liveCaptionStatusText(status, resolve)}</span>;
}

/**
 * Two lines that keep the newest words in view: a longer caption runs out over the top. The
 * banner's title already names the model, so only the caller's own words get a label.
 */
function LiveCaptionLine({ captions }: { captions: LiveCaptionsStore }) {
  const gt = useGT();
  const resolve = useMessages();
  const current = useSyncExternalStore(captions.subscribe, captions.get);
  const { speaker, text } = current;
  return (
    <ComposerBanner.Body className="me-2 mb-1 flex max-h-[2lh] flex-col justify-end overflow-hidden text-sm">
      <p dir={textDirection(text) ?? "auto"} className="shrink-0">
        {speaker === null ? (
          <span className="text-muted-foreground">{liveCaptionPlaceholder(current, resolve)}</span>
        ) : (
          <>
            {speaker === "user" && (
              <span className="font-medium">
                {gt`You`}
                {": "}
              </span>
            )}
            {text}
          </>
        )}
      </p>
    </ComposerBanner.Body>
  );
}
