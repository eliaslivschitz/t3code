export function AndroidWorkspaceNavigation(_props: {
  readonly onAssistant?: () => void;
  readonly onNewThread: () => void;
  readonly rail?: boolean;
  readonly floating?: boolean;
  readonly short?: boolean;
  readonly linked?: boolean;
  readonly fillWidth?: boolean;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
  readonly onOverlayChange?: (overlay: boolean) => void;
}) {
  return null;
}

export const ANDROID_WORKSPACE_RAIL_WIDTH = 72;

export function workspaceTabsHeight(_scale: number, _short?: boolean) {
  return 0;
}

export function FloatingWorkspaceTabs(_props: {
  readonly fillWidth?: boolean;
  readonly linked?: boolean;
  readonly onNewThread: () => void;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
}) {
  return null;
}
