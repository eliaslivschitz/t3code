import { useState } from "react";
import { useWindowDimensions } from "react-native";

import type {
  WorkspaceAppAnchorMode,
  WorkspaceAppsAnchorRect,
  WorkspaceAppsMenuAnchor,
} from "./workspace-apps-menu";

export function useWorkspaceAppsMenuAnchor(layoutKey?: string | number) {
  const window = useWindowDimensions();
  const [anchor, setAnchor] = useState<
    (WorkspaceAppsMenuAnchor & { readonly layoutKey?: string | number }) | null
  >(null);
  const resized =
    anchor !== null &&
    (anchor.windowWidth !== window.width ||
      anchor.windowHeight !== window.height ||
      anchor.layoutKey !== layoutKey);
  if (resized) {
    setAnchor(null);
  }
  return {
    anchor: resized ? null : anchor,
    open: (rect: WorkspaceAppsAnchorRect, mode: WorkspaceAppAnchorMode) =>
      setAnchor({
        rect,
        mode,
        windowWidth: window.width,
        windowHeight: window.height,
        layoutKey,
      }),
    close: () => setAnchor(null),
  };
}
