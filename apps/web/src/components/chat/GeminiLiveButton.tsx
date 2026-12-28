import { useStudioOpener } from "../studio/StudioWorkspace";
import {
  assistantRequest,
  takeAssistantRequest,
  isLiveKeyFailure,
  liveCallFailureText,
  liveProviderNames,
  liveProviders,
  MICROPHONE_PERMISSION_ERROR,
  type LiveCallOptions,
  type LiveProvider,
} from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ImageIcon, PhoneIcon, ScreenShareIcon, VideoIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  endLiveCall,
  LIVE_CALL_PRESENTER,
  sendLiveImage,
  shareLiveVideo,
  startLiveCall,
  stopLiveSharing,
  useLiveCall,
  type LiveCallOwner,
  type LiveCallProblem,
} from "../../speech/liveCall";
import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { presentVoiceOwner } from "../../speech/voiceInputSession";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { DictationWaysMenu } from "./DictationWaysMenu";
import { LiveCallOrb } from "./LiveCallOrb";
import { LiveSharingButton } from "./LiveSharingButton";

const HOLD_MS = 450;
/** One message at a time: the next call replaces what the last one had to say. */
const PROBLEM_TOAST = "live-call-problem";

async function imageToJpegBase64(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.75).split(",")[1]!;
  } finally {
    bitmap.close();
  }
}

/** Starts a call about this composer's thread. During that call it also ends it and shares video. */
export function GeminiLiveButton({
  owner,
  here,
  presented = true,
  disabled = false,
  options,
}: {
  owner: LiveCallOwner;
  /** The running call began in this composer. */
  here: boolean;
  /** False while a dialog covers the composer, so the call still has controls somewhere. */
  presented?: boolean;
  disabled?: boolean;
  /** Read when a call starts, so it stays with this thread after the composer moves on. */
  options: () => LiveCallOptions;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const openInChat = useStudioOpener();
  const book = webLiveNotebook();
  const selectedProvider = useSyncExternalStore(book.subscribeCalls, book.provider);
  const running = useLiveCall();
  const call = here ? running : null;
  const provider = call?.provider ?? selectedProvider;
  const name = liveProviderNames[provider];
  const [panel, setPanel] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the press timer on unmount
  useEffect(() => () => clearTimeout(hold.current), []);
  const shown = here && presented;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the window's call pill that this composer shows the call
  useEffect(() => (shown ? presentVoiceOwner(LIVE_CALL_PRESENTER) : undefined), [shown]);

  function openAssistantPipeline() {
    setPanel(false);
    if (!openInChat({ feature: "assistant", at: "select" }))
      void navigate({
        to: "/studio/{-$feature}",
        params: { feature: "assistant" },
        search: { at: "select" },
      });
  }
  function problemText(problem: LiveCallProblem, failed: LiveProvider, machine: string) {
    switch (problem) {
      case "microphone-blocked":
        return m(MICROPHONE_PERMISSION_ERROR);
      case "microphone-missing":
        return gt`No microphone found.`;
      case "microphone-failed":
        return gt`Could not start the microphone.`;
      case "microphone-lost":
        return gt`The microphone disconnected.`;
      default:
        return liveCallFailureText(problem, { provider: failed, machine }, m);
    }
  }
  function report(problem: LiveCallProblem, failed: LiveProvider, machine: string) {
    toastManager.add({
      id: PROBLEM_TOAST,
      type: problem === "quiet" ? "info" : "error",
      title: problemText(problem, failed, machine),
      // Nobody was there to read why the call ended.
      ...(problem === "quiet" && { timeout: 0 }),
      ...(problem === "pipeline" && {
        timeout: 0,
        actionProps: {
          children: gt`Assistant pipeline`,
          onClick: () => {
            toastManager.close(PROBLEM_TOAST);
            openAssistantPipeline();
          },
        },
      }),
      ...(isLiveKeyFailure(problem) && {
        timeout: 0,
        actionProps: {
          children: gt`Open settings`,
          onClick: () => {
            toastManager.close(PROBLEM_TOAST);
            void navigate({ to: "/settings/gemini-live", hash: "gemini-live-keys" });
          },
        },
      }),
    });
  }

  const request = useSyncExternalStore(assistantRequest.subscribe, assistantRequest.get);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the explicit microphone request when its composer has mounted
  useEffect(() => {
    if (!request || disabled || !presented || running || document.hidden) return;
    const session = takeAssistantRequest(request, owner.environmentId, options());
    if (!session) return;
    toastManager.close(PROBLEM_TOAST);
    startLiveCall(owner, session, report);
  });

  async function toggleShare(source: "screen" | "camera") {
    setPanel(false);
    if (call?.sharing === source) return stopLiveSharing();
    try {
      await shareLiveVideo(source);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotAllowedError") return;
      toastManager.add({
        type: "error",
        title: source === "screen" ? gt`Screen sharing is unavailable.` : gt`Camera unavailable`,
      });
    }
  }
  const label = call ? gt`End ${{ name }} call` : gt`Talk to ${{ name }}`;
  const hint = call ? gt`Hold for call options` : gt`Hold to choose a voice provider`;
  const screenLabel =
    call?.sharing === "screen"
      ? gt`Stop sharing your screen`
      : provider === "gemini"
        ? gt`Share your screen with Gemini Live`
        : gt`Share your screen`;
  return (
    <>
      {call?.sharing && <LiveSharingButton source={call.sharing} />}
      <Button
        ref={anchorRef}
        type="button"
        variant={call?.phase === "active" ? "secondary" : "ghost"}
        size="icon-sm-pill"
        disabled={call === null && disabled}
        title={label + " · " + hint}
        aria-label={label}
        aria-haspopup="menu"
        onPointerDown={(e) => {
          held.current = false;
          if (e.button === 0)
            hold.current = setTimeout(() => {
              held.current = true;
              setPanel(true);
            }, HOLD_MS);
        }}
        onPointerUp={() => clearTimeout(hold.current)}
        onPointerCancel={() => clearTimeout(hold.current)}
        onPointerLeave={() => clearTimeout(hold.current)}
        onKeyDown={(e) => {
          held.current = false;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setPanel(true);
          }
        }}
        onClick={() => {
          if (held.current) held.current = false;
          else if (call) endLiveCall();
          else {
            toastManager.close(PROBLEM_TOAST);
            startLiveCall(owner, options(), report);
          }
        }}
      >
        {call ? <LiveCallOrb phase={call.phase} levels={call.levels} /> : <PhoneIcon />}
      </Button>
      <Menu open={panel} onOpenChange={setPanel}>
        <MenuPopup anchor={anchorRef} side="top" align="end">
          {!call ? (
            <>
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Voice</T>
                </MenuGroupLabel>
                <MenuRadioGroup
                  value={provider}
                  onValueChange={(value) => {
                    const next = liveProviders.find((id) => id === value);
                    if (next) {
                      book.selectProvider(next);
                      setPanel(false);
                    }
                  }}
                >
                  {liveProviders.map((id) => (
                    <MenuRadioItem key={id} value={id} closeOnClick>
                      <span className="flex items-center justify-between gap-3">
                        <span>{liveProviderNames[id]}</span>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Dictation pipeline</T>
                </MenuGroupLabel>
                <DictationWaysMenu
                  showOpenCanvas={false}
                  maxListHeight="14rem"
                  onChosen={() => setPanel(false)}
                />
              </MenuGroup>
            </>
          ) : (
            <MenuGroup>
              <MenuGroupLabel>{name}</MenuGroupLabel>
              <MenuItem onClick={() => void toggleShare("screen")}>
                <ScreenShareIcon />
                {screenLabel}
              </MenuItem>
              <MenuItem onClick={() => void toggleShare("camera")}>
                <VideoIcon />
                {call.sharing === "camera" ? gt`Turn camera off` : gt`Turn camera on`}
              </MenuItem>
              <MenuItem onClick={() => picker.current?.click()}>
                <ImageIcon />
                {gt`Send image`}
              </MenuItem>
            </MenuGroup>
          )}
          {!call && <MenuItem onClick={openAssistantPipeline}>{gt`Assistant pipeline`}</MenuItem>}
          <MenuSeparator />
          <MenuSub>
            <MenuSubTrigger>
              <T>More options</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              <MenuItem
                onClick={() => {
                  setPanel(false);
                  if (!openInChat({ feature: "dictation" }))
                    void navigate({ to: "/studio/{-$feature}", params: { feature: "dictation" } });
                }}
              >
                <T>Open the canvas</T>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setPanel(false);
                  void navigate({ to: "/settings/gemini-live" });
                }}
              >
                <T>Live voice settings</T>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setPanel(false);
                  void navigate({ to: "/settings/voice" });
                }}
              >
                <T>Dictation settings</T>
              </MenuItem>
            </MenuSubPopup>
          </MenuSub>
        </MenuPopup>
      </Menu>
      <input
        ref={picker}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          setPanel(false);
          const sent = await imageToJpegBase64(file).then(
            (jpeg) => sendLiveImage(jpeg, true),
            () => false,
          );
          if (!sent) toastManager.add({ type: "error", title: gt`Could not send the image.` });
        }}
      />
    </>
  );
}
