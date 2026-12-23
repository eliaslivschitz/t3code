import { useGT } from "gt-react";
import { ScreenShareIcon, VideoIcon } from "lucide-react";
import { stopLiveSharing } from "~/speech/liveCall";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Shown for as long as the model sees the camera or the screen, wherever the user goes. */
export function LiveSharingButton({ source }: { source: "camera" | "screen" }) {
  const gt = useGT();
  const label = source === "camera" ? gt`Turn camera off` : gt`Stop sharing your screen`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm-pill"
          variant="secondary"
          aria-label={label}
          onClick={stopLiveSharing}
          className="shrink-0"
        />
      }
      label={label}
    >
      {source === "camera" ? <VideoIcon /> : <ScreenShareIcon />}
    </SharedTooltipTrigger>
  );
}
