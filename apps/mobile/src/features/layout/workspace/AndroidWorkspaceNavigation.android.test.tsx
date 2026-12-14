import { act, createContext, forwardRef, useImperativeHandle, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { MenuPopupProps } from "../../../components/ui/MenuPopup";

const mocks = vi.hoisted(() => ({
  selectedTab: "threads" as
    | "threads"
    | "pullRequests"
    | "issues"
    | "usage"
    | "apps"
    | "whatsapp"
    | "beads",
  settingsOpen: false,
  tabOrder: ["threads", "pullRequests", "apps", "usage", "whatsapp", "issues"] as const,
  hiddenTabs: ["issues"] as const,
  windowDimensions: { width: 412, height: 915 },
  navFrame: { x: 8, y: 780, width: 296, height: 72 },
  overlayFrame: { x: 0, y: 0, width: 412, height: 915 },
  dispatchTab: vi.fn(),
  dispatchNavigation: vi.fn(),
  navigate: vi.fn(),
  openSettings: vi.fn(),
  onSelect: vi.fn(),
  lastNativeNavProps: null as null | {
    readonly selectedTab: string;
    readonly onTabSelected: (event: { readonly nativeEvent: { readonly tab: string } }) => void;
  },
  lastMenuPopupProps: null as null | MenuPopupProps,
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
  requireNativeView: () =>
    function MockNativeNavigation(props: {
      readonly selectedTab: string;
      readonly onTabSelected: (event: { readonly nativeEvent: { readonly tab: string } }) => void;
    }) {
      mocks.lastNativeNavProps = props;
      return <div data-native-nav-selected={props.selectedTab} />;
    },
}));

vi.mock("react-native", () => ({
  I18nManager: { isRTL: false },
  Keyboard: { dismiss: vi.fn() },
  processColor: () => 0xff000000,
  useWindowDimensions: () => mocks.windowDimensions,
  View: forwardRef(function MockView(
    props: {
      readonly children?: ReactNode;
      readonly onLayout?: () => void;
    },
    ref,
  ) {
    useImperativeHandle(ref, () => ({
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => {
        const frame = props.onLayout ? mocks.overlayFrame : mocks.navFrame;
        cb(frame.x, frame.y, frame.width, frame.height);
      },
    }));
    return (
      <div
        data-has-onlayout={props.onLayout ? "true" : undefined}
        onClick={props.onLayout ? () => props.onLayout?.() : undefined}
      >
        {props.children}
      </div>
    );
  }),
  Pressable: (props: { readonly onPress?: () => void; readonly children?: ReactNode }) => (
    <button type="button" data-backdrop="true" onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 20, left: 0 }),
}));

vi.mock("@react-navigation/native", () => ({
  CommonActions: {
    navigate: (name: string) => ({ type: "NAVIGATE", payload: { name } }),
    reset: (state: unknown) => ({ type: "RESET", payload: state }),
  },
  useNavigation: () => ({
    dispatch: mocks.dispatchNavigation,
    navigate: mocks.navigate,
  }),
}));

vi.mock("../../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1, fabSize: 56 }),
}));
vi.mock("../../../components/ui/useToolbarLayout", () => ({
  useToolbarLayout: () => ({ paddingTop: 24, height: 56 }),
}));
vi.mock("../../../lib/rootNavigation", () => ({
  rootNavigationRef: {
    getRootState: () => ({ key: "root-key", index: 0, routes: [{ name: "Home", key: "home-1" }] }),
  },
}));
vi.mock("../../../state/workspace", () => ({
  useWorkspaceConnectionState: () => ({ hasConnections: true }),
}));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeAppearance: "dark",
    themeVariables: {
      "--color-primary": "#fff",
      "--color-primary-foreground": "#000",
      "--color-card": "#111",
      "--color-card-alt": "#1a1a1a",
      "--color-foreground": "#fff",
      "--color-foreground-muted": "#999",
      "--color-header": "#111",
      "--color-header-foreground": "#fff",
      "--color-screen": "#000",
      "--color-grouped-card": "#181818",
      "--color-secondary": "#222",
      "--color-secondary-foreground": "#fff",
      "--color-subtle": "#222",
      "--color-subtle-strong": "#333",
      "--color-icon": "#fff",
      "--color-icon-muted": "#999",
    },
  }),
}));
vi.mock("../../settings/settings-navigation", () => ({
  openSettings: mocks.openSettings,
}));
vi.mock("../../keyboard/useSoftKeyboardShowing", () => ({
  useSoftKeyboardShowing: () => false,
}));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
  useProjectsPaneBesideList: () => false,
}));
vi.mock("./AndroidWorkspaceTabsProvider", () => ({
  useAndroidWorkspaceRoot: () => ({ key: "root-key", settingsOpen: mocks.settingsOpen }),
}));
vi.mock("./navigation-tabs", () => ({
  useNavigationTabOrder: () => mocks.tabOrder,
  useHiddenNavigationTabs: () => mocks.hiddenTabs,
}));
vi.mock("./WorkspaceTabsContext", () => ({
  useWorkspaceTabs: () => ({
    state: { selectedTab: mocks.selectedTab },
    dispatch: mocks.dispatchTab,
  }),
}));
vi.mock("../../../native/window-hinge-context", () => ({
  WindowHingeContext: createContext(null),
}));
vi.mock("../../../components/ui/OverlayPortal", () => ({
  OverlayPortal: (props: { readonly children?: ReactNode }) => <>{props.children}</>,
}));
vi.mock("../../../components/ui/MenuPopup", () => ({
  MenuPopup: (props: MenuPopupProps) => {
    mocks.lastMenuPopupProps = props;
    return <div data-apps-menu-popup="true" />;
  },
}));
vi.mock("./WorkspaceAppsMenu", async () => await import("./WorkspaceAppsMenu.android"));

import { AndroidWorkspaceNavigation } from "./AndroidWorkspaceNavigation.android";

const roots: Root[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.selectedTab = "threads";
  mocks.settingsOpen = false;
  mocks.dispatchTab.mockReset();
  mocks.dispatchNavigation.mockReset();
  mocks.navigate.mockReset();
  mocks.openSettings.mockReset();
  mocks.onSelect.mockReset();
  mocks.lastNativeNavProps = null;
  mocks.lastMenuPopupProps = null;
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function mountFloatingDock() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(
      <AndroidWorkspaceNavigation floating onNewThread={() => {}} onSelect={mocks.onSelect} />,
    );
  });
  return { container, root };
}

function triggerOverlayLayout(container: HTMLElement) {
  const overlay = container.querySelector<HTMLElement>("[data-has-onlayout='true']");
  expect(overlay).not.toBeNull();
  act(() => {
    overlay!.click();
  });
}

describe("AndroidWorkspaceNavigation Apps floating menu", () => {
  it("opens a small floating menu instead of navigating to a full Apps screen", () => {
    const { container } = mountFloatingDock();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("threads");

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });

    expect(mocks.dispatchTab).not.toHaveBeenCalled();
    expect(mocks.dispatchNavigation).not.toHaveBeenCalled();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("apps");

    triggerOverlayLayout(container);

    expect(container.querySelector("[data-apps-menu-popup='true']")).not.toBeNull();
    expect(mocks.lastMenuPopupProps?.actions.map((action) => action.id)).toEqual([
      "whatsapp",
      "projects",
      "beads",
      "usage",
    ]);
    expect(mocks.lastMenuPopupProps?.cornerRadius).toBe(16);

    // Dismissing returns the selection highlight to the active tab without switching screens.
    act(() => {
      mocks.lastMenuPopupProps!.onClose();
    });
    expect(container.querySelector("[data-apps-menu-popup='true']")).toBeNull();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("threads");
  });

  it("selects WhatsApp, opens Projects on the root stack, and selects Beads and Usage from the floating menu", () => {
    const { container } = mountFloatingDock();

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    const whatsappAction = mocks.lastMenuPopupProps!.actions.find((a) => a.id === "whatsapp")!;
    act(() => {
      mocks.lastMenuPopupProps!.onPress(whatsappAction);
    });
    expect(container.querySelector("[data-apps-menu-popup='true']")).toBeNull();
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "whatsapp" });

    // Reopen and pick Projects.
    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    const projectsAction = mocks.lastMenuPopupProps!.actions.find((a) => a.id === "projects")!;
    act(() => {
      mocks.lastMenuPopupProps!.onPress(projectsAction);
    });
    expect(mocks.dispatchNavigation).toHaveBeenCalledWith({
      type: "NAVIGATE",
      payload: { name: "ProjectDirectory" },
      target: "root-key",
    });

    // Reopen and pick Beads, which selects its tab rather than opening Settings.
    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    const beadsAction = mocks.lastMenuPopupProps!.actions.find((a) => a.id === "beads")!;
    act(() => {
      mocks.lastMenuPopupProps!.onPress(beadsAction);
    });
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "beads" });
    expect(mocks.openSettings).not.toHaveBeenCalled();

    // Reopen and pick Usage limits.
    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    const usageAction = mocks.lastMenuPopupProps!.actions.find((a) => a.id === "usage")!;
    act(() => {
      mocks.lastMenuPopupProps!.onPress(usageAction);
    });
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "usage" });
  });

  it("toggles closed when tapping Apps while the menu is already open", () => {
    const { container } = mountFloatingDock();

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);
    expect(container.querySelector("[data-apps-menu-popup='true']")).not.toBeNull();

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    expect(container.querySelector("[data-apps-menu-popup='true']")).toBeNull();
    expect(mocks.dispatchTab).not.toHaveBeenCalled();
  });
});
