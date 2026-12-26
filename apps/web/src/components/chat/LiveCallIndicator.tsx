import { useSyncExternalStore } from "react";
import {
  assistantActivity,
  assistantActionLabel,
  liveProviderNames,
} from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react";
import { PhoneOffIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { endLiveCall, LIVE_CALL_PRESENTER, useLiveCall } from "~/speech/liveCall";
import { useVoiceOwnerPresented } from "~/speech/voiceInputSession";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { LiveCallOrb } from "./LiveCallOrb";
import { LiveSharingButton } from "./LiveSharingButton";
import { VOICE_LEVEL_PILL_SURFACE } from "./VoiceInputPill";

/** While the composer a call began in is off screen: the call, the way back to it, and hang up. */
export function LiveCallIndicator({ hidden = false }: { hidden?: boolean }) {
  const gt = useGT();
  const call = useLiveCall();
  const presented = useVoiceOwnerPresented(LIVE_CALL_PRESENTER);
  const activity = useSyncExternalStore(assistantActivity.subscribe, assistantActivity.get);
  const m = useMessages();
  if (hidden || !call) return null;
  const notice = activity ? (
    <div
      key={activity.action}
      role="status"
      className="pointer-events-none fixed inset-x-0 top-14 z-100 flex justify-center transition-[opacity,translate] duration-200 starting:-translate-y-2 starting:opacity-0 motion-reduce:transition-none"
    >
      <div className="flex max-w-[90%] items-center gap-2 rounded-full border border-primary bg-popover px-4 py-2 text-xs text-popover-foreground shadow-md">
        <span className="font-medium text-primary">{gt`T3 Assistant`}</span>
        <span className="truncate">{assistantActionLabel(activity.action, m)}</span>
      </div>
    </div>
  ) : null;
  if (presented) return notice;
  const provider = liveProviderNames[call.provider];
  const title = call.title || gt`Untitled thread`;
  const end = gt`End ${{ provider }} call`;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-1.5 z-100 flex justify-center px-4">
      {notice}
      <div
        className={cn(
          VOICE_LEVEL_PILL_SURFACE,
          "pointer-events-auto flex max-w-full items-center gap-1 rounded-full p-0.5 [-webkit-app-region:no-drag]",
          "origin-top transition-[opacity,translate,scale] duration-260 ease-out starting:-translate-y-[3px] starting:scale-94 starting:opacity-0 motion-reduce:transition-none",
        )}
      >
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="sm-pill"
              variant="ghost"
              onClick={call.owner.open}
              className="min-w-0 max-w-64 shrink"
            />
          }
          label={gt`Back to the ${{ provider }} call`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <LiveCallOrb phase={call.phase} levels={call.levels} />
            <span className="truncate" dir={textDirection(title)}>
              {title}
            </span>
          </span>
        </SharedTooltipTrigger>
        {call.sharing && <LiveSharingButton source={call.sharing} />}
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm-pill"
              variant="ghost"
              aria-label={end}
              onClick={endLiveCall}
              className="shrink-0"
            />
          }
          label={end}
        >
          <PhoneOffIcon />
        </SharedTooltipTrigger>
      </div>
    </div>
  );
}
