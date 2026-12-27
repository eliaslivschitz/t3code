import {
  openStudioSession,
  type PublishStudioControls,
  type StudioSession,
} from "@t3tools/client-runtime/studio/session";
import type { StudioPlace } from "@t3tools/client-runtime/studio/protocol";
import { useMatch, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import studioHtml from "../../../../../packages/shared/assets/sound-studio.html?raw";
import { isElectron } from "../../env";
import { useTheme } from "../../hooks/useTheme";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { createStudioHost } from "./studioHost";

const paint = (frame: HTMLIFrameElement, theme: string, embedded: boolean) => {
  const root = frame.contentDocument?.documentElement;
  if (!root) return;
  root.style.colorScheme = theme;
  if (root.classList.contains("thread") !== embedded) root.classList.toggle("thread", embedded);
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
  publish: PublishStudioControls;
}) {
  const gt = useGT();
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  // A frame only sees whether the computer is dark, and the app can be set to something else.
  const [page] = useState(() =>
    studioHtml.replace(
      "<html",
      `<html class="${embedded ? "thread" : ""}" style="color-scheme:${resolvedTheme}"`,
    ),
  );
  const [element, setElement] = useState<HTMLIFrameElement | null>(null);
  const session = useRef<StudioSession>(null);
  const link = useMatch({
    from: "/_chat/studio/{-$feature}",
    shouldThrow: false,
    select: ({ params, search }) => ({ ...search, feature: params.feature }),
    structuralSharing: true,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The page in the frame asks its host window for everything it shows and saves.
  useLayoutEffect(() => {
    const frame = element?.contentWindow;
    if (!frame) return;
    const { origin } = window;
    const opened = openStudioSession(
      createStudioHost(router),
      (message) => frame.postMessage(message, origin),
      undefined,
      publish,
    );
    const receive = (event: MessageEvent) => {
      if (event.source === frame && event.origin === origin) opened.receive(event.data);
    };
    window.addEventListener("message", receive);
    session.current = opened;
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
    if (element) paint(element, resolvedTheme, embedded);
  }, [element, resolvedTheme, embedded]);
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
        onLoad={(event) => paint(event.currentTarget, resolvedTheme, embedded)}
        className="min-h-0 w-full flex-1 border-0"
      />
    </main>
  );
}
