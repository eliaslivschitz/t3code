import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { useGT } from "gt-react";
import { PhoneIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { openGeminiLive, shareGeminiScreen } from "~/speech/geminiLive";
import { webLiveNotebook } from "../settings/GeminiLiveSettings";
import { Dialog, DialogHeader, DialogTitle, DialogPanel, DialogPopup } from "../ui/dialog";
import { Button } from "../ui/button";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { toastManager } from "../ui/toast";

export type GeminiLivePhase = "idle" | "connecting" | "active";

export function GeminiLiveButton({
  prepared,
  disabled = false,
  onPhaseChange,
  thread = "",
  onSendMessage,
}: {
  prepared: PreparedConnection;
  thread?: string;
  onSendMessage?: ((text: string) => Promise<void>) | undefined;
  disabled?: boolean;
  onPhaseChange?: (phase: GeminiLivePhase) => void;
}) {
  const gt = useGT();
  const call = useRef<AbortController | null>(null);
  const screen = useRef<AbortController | null>(null);
  const send = useRef<((jpeg: string, force?: boolean) => void) | null>(null);
  const [phase, setPhaseState] = useState<GeminiLivePhase>("idle");
  const [sharing, setSharing] = useState<"camera" | "screen" | null>(null);
  const [panel, setPanel] = useState<"options" | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const [levels, setLevels] = useState({ user: 0, model: 0 });
  const reset = useRef<Partial<Record<"user" | "model", ReturnType<typeof setTimeout>>>>({});
  const picker = useRef<HTMLInputElement>(null);
  const setPhase = (next: GeminiLivePhase) => {
    setPhaseState(next);
    onPhaseChange?.(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release call resources and meter deadlines on unmount
  useEffect(
    () => () => {
      clearTimeout(hold.current);
      clearTimeout(reset.current.user);
      clearTimeout(reset.current.model);
      screen.current?.abort();
      call.current?.abort();
      call.current = null;
      screen.current = null;
      onPhaseChange?.("idle");
    },
    [onPhaseChange],
  );
  function stopSharing() {
    screen.current?.abort();
    screen.current = null;
    setSharing(null);
  }
  function end() {
    stopSharing();
    call.current?.abort();
    call.current = null;
    send.current = null;
    setPhase("idle");
  }
  async function toggle() {
    if (call.current) {
      end();
      return;
    }
    if (disabled) return;
    const session = new AbortController();
    call.current = session;
    setPhase("connecting");
    const close = (failed: boolean) => {
      if (session.signal.aborted) return;
      end();
      if (failed)
        toastManager.add({
          type: "error",
          title: gt`Gemini Live disconnected. Check microphone access and the server’s GEMINI_API_KEY.`,
        });
    };
    try {
      const book = webLiveNotebook();
      const sendFrame = await openGeminiLive(
        prepared,
        session.signal,
        close,
        () => setPhase("active"),
        {
          thread,
          preferences: book.preferences(),
          onRecord: book.saveCall,
          onSendMessage,
          onLevel: (speaker, level) => {
            clearTimeout(reset.current[speaker]);
            setLevels((old) => ({ ...old, [speaker]: level }));
            reset.current[speaker] = setTimeout(
              () => setLevels((old) => ({ ...old, [speaker]: 0 })),
              240,
            );
          },
        },
      );
      if (!session.signal.aborted) send.current = sendFrame;
    } catch {
      close(true);
    }
  }
  async function toggleScreen(source: "screen" | "camera" = "screen") {
    if (screen.current) {
      const same = source === sharing;
      stopSharing();
      if (same) return;
    }
    if (!send.current) return;
    const capture = new AbortController();
    screen.current = capture;
    setSharing(source);
    try {
      await shareGeminiScreen(capture.signal, send.current, stopSharing, source);
    } catch (error) {
      if (capture.signal.aborted) return;
      stopSharing();
      if (!(error instanceof DOMException && error.name === "NotAllowedError"))
        toastManager.add({
          type: "error",
          title: source === "screen" ? gt`Screen sharing is unavailable.` : gt`Camera unavailable`,
        });
    }
  }
  const label = phase === "idle" ? gt`Talk to Gemini Live` : gt`End Gemini Live call`;
  const screenLabel =
    sharing === "screen" ? gt`Stop sharing your screen` : gt`Share your screen with Gemini Live`;
  return (
    <>
      <Button
        type="button"
        variant={phase === "active" ? "secondary" : "ghost"}
        size="icon-sm-pill"
        disabled={phase === "idle" && disabled}
        title={phase === "active" ? label + " · " + gt`Hold for Gemini Live options` : label}
        aria-label={label}
        aria-haspopup={phase === "active" ? "dialog" : undefined}
        onContextMenu={(e) => {
          if (phase !== "active") return;
          e.preventDefault();
          clearTimeout(hold.current);
          held.current = true;
          setPanel("options");
        }}
        onPointerDown={(e) => {
          held.current = false;
          if (phase === "active" && e.button === 0)
            hold.current = setTimeout(() => {
              held.current = true;
              setPanel("options");
            }, 450);
        }}
        onPointerUp={() => clearTimeout(hold.current)}
        onPointerCancel={() => clearTimeout(hold.current)}
        onPointerLeave={() => clearTimeout(hold.current)}
        onKeyDown={(e) => {
          if (phase === "active" && e.key === "ArrowDown") {
            e.preventDefault();
            setPanel("options");
          }
        }}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          void toggle();
        }}
      >
        {phase !== "idle" ? (
          <span
            aria-hidden="true"
            className="motion-safe:transition-transform"
            style={{
              color:
                levels.user > levels.model ? "#387deb" : levels.model > 0 ? "#a260e2" : undefined,
              transform: `scale(${1 + 0.45 * Math.max(levels.user, levels.model)})`,
            }}
          >
            <span
              ref={observeVisibleAnimation}
              style={{ borderRadius: "45% 64% 43% 58%" }}
              className="block size-4 bg-current motion-safe:visible-animate-spin"
            />
          </span>
        ) : (
          <PhoneIcon />
        )}
      </Button>
      {panel === "options" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPanel(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Gemini Live`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              {phase === "active" && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPanel(null);
                      void toggleScreen();
                    }}
                  >
                    {screenLabel}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPanel(null);
                      void toggleScreen("camera");
                    }}
                  >
                    {sharing === "camera" ? gt`Turn camera off` : gt`Turn camera on`}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => picker.current?.click()}
                  >{gt`Send image`}</Button>
                </>
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
      <input
        ref={picker}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          const target = call.current;
          try {
            const bitmap = await createImageBitmap(file);
            try {
              const canvas = document.createElement("canvas");
              const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
              canvas.width = Math.max(1, Math.round(bitmap.width * scale));
              canvas.height = Math.max(1, Math.round(bitmap.height * scale));
              const context = canvas.getContext("2d");
              if (!context) throw new Error("Canvas unavailable");
              context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
              if (target && call.current === target)
                send.current?.(canvas.toDataURL("image/jpeg", 0.75).split(",")[1]!, true);
            } finally {
              bitmap.close();
            }
            setPanel(null);
          } catch {
            toastManager.add({
              type: "error",
              title: gt`Could not send the image to Gemini Live.`,
            });
          }
        }}
      />
    </>
  );
}
