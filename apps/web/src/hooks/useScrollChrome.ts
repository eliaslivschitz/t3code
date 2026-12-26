import { createScrollChromeTracker } from "@t3tools/client-runtime/scroll-chrome";
import { useState } from "react";

import { isElementOfAnyWindow } from "../lib/ownerWindow";
import { useStableCallback } from "./useStableCallback";

function canScroll(target: EventTarget | null, root: HTMLElement) {
  if (!isElementOfAnyWindow(target)) return false;
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (
      node.scrollHeight > node.clientHeight &&
      /^(auto|scroll)$/.test(node.ownerDocument.defaultView?.getComputedStyle(node).overflowY ?? "")
    ) {
      return true;
    }
    if (node === root) break;
  }
  return false;
}

// Read user intent, since the timeline follows streaming output and resizes when chrome moves.
function watchScroll(
  root: HTMLElement,
  change: (hide: boolean, target: EventTarget | null, root: HTMLElement) => void,
) {
  const tracker = createScrollChromeTracker();
  let previousTouch: Touch | undefined;
  let lastWheel = -Infinity;
  const move = (target: EventTarget | null, x: number, y: number) => {
    if (Math.abs(x) >= Math.abs(y)) return;
    const hide = tracker.move(y);
    if (hide !== null) change(hide, target, root);
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.defaultPrevented) return;
    if (event.timeStamp - lastWheel > 200) tracker.reset();
    lastWheel = event.timeStamp;
    const scale = event.deltaMode === 0 ? 1 : 16;
    move(event.target, event.deltaX * scale, event.deltaY * scale);
  };
  const touchStart = (event: TouchEvent) => {
    previousTouch = event.touches.length === 1 ? event.touches[0] : undefined;
    tracker.reset();
  };
  const touchMove = (event: TouchEvent) => {
    const next = event.touches.length === 1 ? event.touches[0] : undefined;
    if (next && previousTouch && !event.defaultPrevented) {
      move(
        event.target,
        previousTouch.clientX - next.clientX,
        previousTouch.clientY - next.clientY,
      );
    }
    previousTouch = next;
  };
  const keyDown = (event: KeyboardEvent) => {
    if (
      event.key === "Tab" ||
      event.key === "Escape" ||
      event.key === "PageUp" ||
      event.key === "Home"
    ) {
      change(false, event.target, root);
    }
    if (event.key === "PageDown" && !event.defaultPrevented) {
      change(true, event.target, root);
    }
  };
  const controller = new AbortController();
  const options = { passive: true, signal: controller.signal };
  root.addEventListener("wheel", wheel, options);
  root.addEventListener("touchstart", touchStart, options);
  root.addEventListener("touchmove", touchMove, options);
  root.addEventListener("keydown", keyDown, options);
  return () => controller.abort();
}

export function useScrollChrome(scope: string | null = "", locked?: () => boolean) {
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  if (hiddenFor !== null && hiddenFor !== scope) setHiddenFor(null);
  const reveal = () => setHiddenFor(null);
  const change = useStableCallback(
    (hide: boolean, target: EventTarget | null, root: HTMLElement) => {
      if (hide === (hiddenFor !== null)) return;
      if (hide && (locked?.() || !canScroll(target, root))) return;
      setHiddenFor(hide ? scope : null);
    },
  );
  const attach = (node: HTMLElement | null) => {
    if (!node || scope === null) return;
    return watchScroll(node, change);
  };
  const attachHeader = (node: HTMLElement | null) => attach(node?.parentElement ?? null);
  return { hidden: hiddenFor !== null && hiddenFor === scope, reveal, attach, attachHeader };
}
