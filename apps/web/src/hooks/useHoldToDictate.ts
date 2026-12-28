import { QUICK_DICTATION_HOLD_MS } from "@t3tools/client-runtime/voice-input";
import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

const MOVE_TOLERANCE_PX = 10;

/**
 * Pointer handlers that call `onHold` once the primary button or a finger rests on a control.
 * The click that ends a recognized hold is swallowed; every other press reaches `onClick`.
 */
export function useHoldToDictate(onHold: () => void) {
  const press = useRef<{ x: number; y: number; stop: () => void } | null>(null);
  const held = useRef(false);
  const release = () => {
    press.current?.stop();
    press.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a hold must not fire after its button is gone
  useEffect(() => () => press.current?.stop(), []);

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      release();
      held.current = false;
      if (event.button !== 0 || !event.isPrimary) return;
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      const view = event.currentTarget.ownerDocument.defaultView ?? window;
      const timer = view.setTimeout(() => {
        release();
        held.current = true;
        onHold();
      }, QUICK_DICTATION_HOLD_MS);
      view.addEventListener("blur", release);
      view.addEventListener("scroll", release, true);
      press.current = {
        x: event.clientX,
        y: event.clientY,
        stop: () => {
          view.clearTimeout(timer);
          view.removeEventListener("blur", release);
          view.removeEventListener("scroll", release, true);
        },
      };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const start = press.current;
      if (!start) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_TOLERANCE_PX)
        release();
    },
    onPointerUp: release,
    onPointerCancel: release,
    onPointerLeave: release,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      // A finger's long press opens the browser's menu at about the same moment.
      if (press.current || held.current) event.preventDefault();
    },
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      // A key press clicks with no detail, so it always activates the button.
      if (!held.current || event.detail === 0) return;
      held.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
