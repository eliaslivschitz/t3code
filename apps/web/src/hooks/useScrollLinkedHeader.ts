import {
  conversationRestsOut,
  readerHeading,
  readerTravel,
  readsHistory,
  rideConversation,
  type ScrollPosition,
} from "@t3tools/client-runtime/scroll-chrome";
import { useLayoutEffect, useState, type RefObject } from "react";

import type { TimelineViewport } from "../components/chat/timelineViewport";
import { observeResize } from "../lib/observeResize";

const SETTLE = { duration: 180, easing: "cubic-bezier(0.33, 1, 0.68, 1)" };
/** Bridges the pause between two wheel ticks. */
const IDLE_MS = 150;
/** A focused control or an open menu holds its bar. */
const IN_USE = ":focus-visible, [data-popup-open]";

/**
 * Slides the header off the top as the reader scrolls up to older messages and back on the way down,
 * pixel for pixel, and with it the fade under it and the sidebar button over it. Nothing but their
 * transform changes, so the timeline never lays out again.
 */
function linkHeader(
  header: HTMLElement,
  fade: HTMLElement | null,
  viewport: TimelineViewport,
  onReadingChange: (reading: boolean) => void,
) {
  const { scrollNode } = viewport;
  const page = scrollNode.ownerDocument;
  const view = page.defaultView ?? window;
  const sidebarControl = page.querySelector<HTMLElement>("[data-sidebar-control]");
  const bars = [header, fade, sidebarControl].filter((bar) => bar !== null);
  let out = 0;
  let settling: { readonly from: number; readonly animations: readonly Animation[] } | null = null;
  // Set while the reader moves the timeline. It also scrolls by itself, following new text.
  let last: (ScrollPosition & { readonly travel: number; readonly heading: number }) | null = null;
  let idle: number | undefined;
  let reading = false;

  const readPosition = (): ScrollPosition => {
    const end = Math.max(0, scrollNode.scrollHeight - scrollNode.clientHeight);
    return { offset: Math.max(0, Math.min(end, scrollNode.scrollTop)), end };
  };
  let seen = readPosition();
  const updateReading = (barsOut: number, heading: number, position: ScrollPosition) => {
    const next = readsHistory(reading, barsOut, header.offsetHeight, heading, position);
    if (next === reading) return;
    reading = next;
    onReadingChange(next);
  };
  const markAway = (away: boolean) => {
    header.toggleAttribute("data-away", away);
    scrollNode.toggleAttribute("data-header-away", away);
  };
  const place = () => {
    markAway(out > 0 && out >= header.offsetHeight);
    for (const bar of bars) bar.style.translate = out > 0 ? `0 ${-out}px` : "";
  };
  const interruptSettle = () => {
    if (!settling) return;
    const { from, animations } = settling;
    const progress = animations[0]?.effect?.getComputedTiming().progress ?? 1;
    settling = null;
    for (const animation of animations) animation.cancel();
    out = from + (out - from) * progress;
    place();
  };
  const settle = (target: number) => {
    interruptSettle();
    if (out === target) return;
    const from = out;
    out = target;
    if (view.matchMedia("(prefers-reduced-motion: reduce)").matches) return place();
    markAway(false);
    const animations = bars.map((bar) => {
      bar.style.translate = `0 ${-target}px`;
      return bar.animate([{ translate: `0 ${-from}px` }, { translate: `0 ${-target}px` }], SETTLE);
    });
    settling = { from, animations };
    animations[0]!.onfinish = () => {
      settling = null;
      place();
    };
  };
  const isInUse = () => bars.some((bar) => bar.querySelector(IN_USE) !== null);
  const waitForIdle = () => {
    view.clearTimeout(idle);
    idle = view.setTimeout(() => {
      const heading = last?.heading ?? 0;
      last = null;
      const size = header.offsetHeight;
      const position = readPosition();
      const leaves = !isInUse() && conversationRestsOut(out, size, heading, position);
      settle(leaves ? size : 0);
      updateReading(out, heading, position);
    }, IDLE_MS);
  };
  const handleScroll = () => {
    const position = readPosition();
    const travel = last ? readerTravel(last, position, last.travel) : 0;
    const ridden = isInUse() ? 0 : travel;
    seen = position;
    if (last) {
      last = { ...position, travel, heading: readerHeading(last.heading, ridden) };
      waitForIdle();
    }
    if (travel !== 0) interruptSettle();
    const next = rideConversation(out, header.offsetHeight, ridden, position);
    updateReading(next, last?.heading ?? 0, position);
    if (next === out) return;
    interruptSettle();
    out = next;
    place();
  };
  const unsubscribe = viewport.subscribe((navigation) => {
    if (navigation.source === "command") {
      last = null;
      return;
    }
    if (navigation.source === "pointer" && !navigation.onScrollbar) return;
    // The browser can scroll before it reports the wheel that did it.
    last ??= { ...seen, travel: 0, heading: 0 };
    waitForIdle();
  });
  // A scroll still waiting to settle must not send the header away again.
  const bringBack = () => {
    view.clearTimeout(idle);
    last = null;
    settle(0);
  };
  // A header that is away takes no focus, so Tab brings it back first.
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") bringBack();
  };
  scrollNode.addEventListener("scroll", handleScroll, { passive: true });
  page.addEventListener("keydown", handleKeyDown, true);
  // Closing the sidebar widens the chat and puts the sidebar's button back over it.
  const stopWatchingWidth = observeResize(header, () => bringBack());
  return () => {
    unsubscribe();
    view.clearTimeout(idle);
    scrollNode.removeEventListener("scroll", handleScroll);
    page.removeEventListener("keydown", handleKeyDown, true);
    stopWatchingWidth();
    interruptSettle();
    out = 0;
    place();
    if (reading) onReadingChange(false);
  };
}

/**
 * Links the chat header to its timeline. A new `scope` brings it back; null keeps it in place.
 * Returns whether the reader is in the history of that scope.
 */
export function useScrollLinkedHeader(
  headerRef: RefObject<HTMLElement | null>,
  fadeRef: RefObject<HTMLElement | null>,
  viewport: TimelineViewport | null,
  scope: string | null,
) {
  const [readingScope, setReadingScope] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the header to the timeline's scroll, outside React so a frame renders nothing
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header || !viewport || scope === null) return;
    return linkHeader(header, fadeRef.current, viewport, (reading) =>
      setReadingScope(reading ? scope : null),
    );
  }, [headerRef, fadeRef, viewport, scope]);
  return scope !== null && readingScope === scope;
}
