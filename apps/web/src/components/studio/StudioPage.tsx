import {
  openStudioSession,
  type PublishStudioControls,
  type StudioSession,
} from "@t3tools/client-runtime/studio/session";
import type { StudioPlace } from "@t3tools/client-runtime/studio/protocol";
import { studioThemeStyle } from "@t3tools/client-runtime/studio/theme";
import { useMatch, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import studioHtml from "../../../../../packages/shared/assets/sound-studio.html?raw";
import { isElectron } from "../../env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { createStudioHost } from "./studioHost";
import { paintStudioTheme, readStudioTheme, watchStudioTheme } from "./studioTheme";

const setEmbedded = (frame: HTMLIFrameElement, embedded: boolean) => {
  const root = frame.contentDocument?.documentElement;
  if (!root) return;
  if (root.classList.contains("thread") !== embedded) root.classList.toggle("thread", embedded);
  if (root.hasAttribute("data-toolbar") !== embedded)
    root.toggleAttribute("data-toolbar", embedded);
};

export function StudioPage({
  place,
  visible,
  embedded,
  publish,
}: {
  place?: StudioPlace | undefined;
  visible: boolean;
  embedded: boolean;
  publish?: PublishStudioControls | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  // The page starts in the theme on screen and is painted later on, because a new srcDoc would end a
  // recording.
  const [page] = useState(() =>
    studioHtml.replace(
      "<html",
      `<html class="${embedded ? "thread" : ""}" style="${studioThemeStyle(readStudioTheme())}"`,
    ),
  );
  const [element, setElement] = useState<HTMLIFrameElement | null>(null);
  const session = useRef<StudioSession>(null);
  const metElement = useRef<HTMLIFrameElement | null>(null);
  const link = useMatch({
    from: "/_chat/studio/{-$feature}",
    shouldThrow: false,
    select: ({ params, search }) => ({ ...search, feature: params.feature }),
    structuralSharing: true,
  });

  const syncSession = useEffectEvent((opened: StudioSession, frame: Window, origin: string) => {
    // A fresh session starts with active=true so setActive(true) is a no-op; re-sync the kept
    // iframe in case it was paused during the standalone <-> embedded route transition.
    if (visible) frame.postMessage({ t: "active", active: true }, origin);
    else opened.setActive(false);
    if (place) opened.show(place);
    else if (visible) opened.show({ feature: "" });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The page in the frame asks its host window for everything it shows and saves.
  useLayoutEffect(() => {
    const frame = element?.contentWindow;
    if (!frame) return;
    const { origin } = window;
    const opened = openStudioSession(
      createStudioHost(router),
      (message) => {
        if (message.t === "ready") metElement.current = element;
        frame.postMessage(message, origin);
      },
      undefined,
      publish,
    );
    const receive = (event: MessageEvent) => {
      if (event.source === frame && event.origin === origin) opened.receive(event.data);
    };
    window.addEventListener("message", receive);
    session.current = opened;
    // Switching between standalone /studio and embedded Thread Studio keeps the iframe alive,
    // so re-greet an already-loaded page to sync its toolbar ownership and watches.
    if (metElement.current === element) {
      opened.receive({ t: "hello", v: 1, page: "kept" });
      syncSession(opened, frame, origin);
    }
    return () => {
      window.removeEventListener("message", receive);
      session.current = null;
      opened.close();
    };
  }, [element, router, publish]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The frame stays alive behind other pages, and there it stops following the computers.
  useLayoutEffect(() => {
    if (element) session.current?.setActive(visible);
  }, [element, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The document in the frame is outside React.
  useLayoutEffect(() => {
    if (element) setEmbedded(element, embedded);
  }, [element, embedded]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The document in the frame does not inherit the theme of its window.
  useLayoutEffect(() => {
    if (!element) return;
    return watchStudioTheme((theme) => {
      if (element.contentDocument) paintStudioTheme(element.contentDocument, theme);
    });
  }, [element]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The chat can request another pipeline without replacing its iframe.
  useLayoutEffect(() => {
    if (!element) return;
    if (place) session.current?.show(place);
    // The frame may still show the settings of one chat.
    else if (visible) session.current?.show({ feature: "" });
  }, [element, place, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A link sends the page in the frame to one feature.
  useLayoutEffect(() => {
    if (!element || !link?.feature) return;
    session.current?.show({ ...link, feature: link.feature });
    // The page moves on by itself from here, and the same link has to work a second time.
    void router.navigate({
      to: "/studio/{-$feature}",
      params: { feature: undefined },
      search: {},
      replace: true,
    });
  }, [element, link, router]);

  return (
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {embedded ? null : (
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <AudioLinesIcon className="size-4" />
          <h1 className="text-sm font-semibold">
            <T>Studio</T>
          </h1>
        </WorkspacePageHeader>
      )}
      {/* oxlint-disable-next-line react/iframe-missing-sandbox -- our own bundled page needs its saved recordings and the microphone. */}
      <iframe
        ref={setElement}
        inert={!visible}
        title={gt`Studio`}
        allow="microphone; screen-wake-lock"
        srcDoc={page}
        onLoad={({ currentTarget: frame }) => {
          setEmbedded(frame, embedded);
          // The theme may have changed since the page was made.
          if (frame.contentDocument) paintStudioTheme(frame.contentDocument, readStudioTheme());
        }}
        className="min-h-0 w-full flex-1 border-0"
      />
    </main>
  );
}
