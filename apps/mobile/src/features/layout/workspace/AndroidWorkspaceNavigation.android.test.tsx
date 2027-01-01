import { StudioSidebarProvider, usePublishStudioSidebar } from "./studio-sidebar";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import { act, createContext, forwardRef, useImperativeHandle, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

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
  windowDimensions: { width: 412, height: 915 },
  navFrame: { x: 8, y: 780, width: 196, height: 72 },
  overlayFrame: { x: 0, y: 0, width: 412, height: 915 },
  dispatchTab: vi.fn(),
  dispatchNavigation: vi.fn(),
  navigate: vi.fn(),
  openSettings: vi.fn(),
  androidControlAvailable: false,
  openAndroidControlScreen: vi.fn(),
  onSelect: vi.fn(),
  onNewThread: vi.fn(),
  dictate: vi.fn(),
  backHandler: null as null | (() => boolean),
  lastNativeNavProps: null as null | {
    readonly tabs: readonly string[];
    readonly selectedTab: string;
    readonly style?: { readonly width?: number; readonly height?: number };
    readonly onTabSelected: (event: { readonly nativeEvent: { readonly tab: string } }) => void;
    readonly onAssistantLongPress?: () => void;
    readonly onNewThreadLongPress?: () => void;
  },
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
  requireNativeView: () =>
    function MockNativeNavigation(props: {
      readonly tabs: readonly string[];
      readonly selectedTab: string;
      readonly style?: { readonly width?: number; readonly height?: number };
      readonly onTabSelected: (event: { readonly nativeEvent: { readonly tab: string } }) => void;
    }) {
      mocks.lastNativeNavProps = props;
      return <div data-native-nav-selected={props.selectedTab} />;
    },
}));

vi.mock("react-native", () => ({
  I18nManager: { isRTL: false },
  Keyboard: { dismiss: vi.fn() },
  StyleSheet: { hairlineWidth: 1 },
  processColor: () => 0xff000000,
  useWindowDimensions: () => mocks.windowDimensions,
  View: forwardRef(function MockView(
    props: {
      readonly children?: ReactNode;
      readonly onLayout?: () => void;
      readonly accessibilityViewIsModal?: boolean;
      readonly style?: Record<string, unknown>;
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
        data-apps-menu-popover={props.accessibilityViewIsModal ? "true" : undefined}
        data-popover-style={
          props.accessibilityViewIsModal ? JSON.stringify(props.style ?? {}) : undefined
        }
        onClick={props.onLayout ? () => props.onLayout?.() : undefined}
      >
        {props.children}
      </div>
    );
  }),
  ScrollView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  Pressable: (props: {
    readonly onPress?: () => void;
    readonly accessibilityLabel?: string;
    readonly accessibilityState?: { readonly selected?: boolean };
    readonly children?: ReactNode;
  }) => (
    <button
      type="button"
      data-backdrop={props.accessibilityLabel === "Close" ? "true" : undefined}
      data-selected={props.accessibilityState?.selected ? "true" : undefined}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));

vi.mock("react-native-svg", () => ({
  default: (props: { readonly children?: ReactNode }) => (
    <svg data-pointer="true">{props.children}</svg>
  ),
  Path: () => <path />,
}));

vi.mock("react-native-reanimated", () => ({}));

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

vi.mock("../../notifications/useQuickDictationFeed", () => ({
  useQuickDictationUnreadCount: () => 0,
}));

vi.mock("../../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({
    scale: 1,
    iconSize: 24,
    mediumIconSize: 18,
    fabSize: 56,
    menuItemHeight: 48,
  }),
}));
vi.mock("../../../components/ui/useToolbarLayout", () => ({
  useToolbarLayout: () => ({ paddingTop: 24, height: 56 }),
}));
vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { readonly name: string }) => <span data-symbol={props.name} />,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../../lib/backHandler", () => ({
  useHardwareBack: (enabled: boolean, handler: () => boolean) => {
    mocks.backHandler = enabled ? handler : null;
  },
}));
vi.mock("../../../lib/native/android-control", () => ({
  isAndroidControlAvailable: () => mocks.androidControlAvailable,
  openAndroidControlScreen: mocks.openAndroidControlScreen,
}));
vi.mock("../../../lib/rootNavigation", async () => ({
  WindowNavigationContext: (await import("react")).createContext({
    getRootState: () => ({ key: "root-key", index: 0, routes: [{ name: "Home", key: "home-1" }] }),
  }),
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
      "--color-primary-text": "#d7f77a",
      "--color-card": "#111",
      "--color-card-alt": "#1a1a1a",
      "--color-border": "#333",
      "--color-separator": "#2a2a2a",
      "--color-row-hover": "#252525",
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
vi.mock("../../settings/settings-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../settings/settings-navigation")>();
  return {
    ...actual,
    openSettings: mocks.openSettings,
  };
});
vi.mock("../../voice-input/useQuickDictation", () => ({
  useStartQuickDictation: () => mocks.dictate,
}));
vi.mock("../../studio/openStudio", () => ({ openStudio: vi.fn() }));
vi.mock("../../keyboard/useSoftKeyboardShowing", () => ({
  useSoftKeyboardShowing: () => false,
}));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    layout: { usesSplitView: false },
    dictateNewThread: () => mocks.dictate({ kind: "new-thread" }),
  }),
  useProjectsPaneBesideList: () => false,
}));
vi.mock("./AndroidWorkspaceTabsProvider", () => ({
  useAndroidWorkspaceRoot: () => ({ key: "root-key", settingsOpen: mocks.settingsOpen }),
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
vi.mock("./WorkspaceAppsMenu", async () => await import("./WorkspaceAppsMenu.android"));

import { AndroidWorkspaceNavigation } from "./AndroidWorkspaceNavigation.android";

const roots: Root[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.selectedTab = "threads";
  mocks.settingsOpen = false;
  mocks.backHandler = null;
  mocks.dispatchTab.mockReset();
  mocks.dispatchNavigation.mockReset();
  mocks.navigate.mockReset();
  mocks.openSettings.mockReset();
  mocks.androidControlAvailable = false;
  mocks.openAndroidControlScreen.mockReset();
  mocks.onSelect.mockReset();
  mocks.onNewThread.mockReset();
  mocks.dictate.mockReset();
  mocks.lastNativeNavProps = null;
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function mountFloatingDock(paneWidth?: number) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(
      <AndroidWorkspaceNavigation
        floating
        paneWidth={paneWidth}
        onNewThread={mocks.onNewThread}
        onSelect={mocks.onSelect}
      />,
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

function findMenuItem(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === label,
  );
}

describe("AndroidWorkspaceNavigation Apps floating menu", () => {
  it("returns to the current chat from Studio and releases the dock after leaving", () => {
    const { root } = mountFloatingDock();
    const showChat = vi.fn();
    const controls = { choose: vi.fn() } as unknown as ThreadStudioControls;
    function Canvas() {
      usePublishStudioSidebar(controls, showChat);
      return null;
    }
    const render = (active: boolean) =>
      act(() => {
        root.render(
          <StudioSidebarProvider>
            {active ? <Canvas /> : null}
            <AndroidWorkspaceNavigation
              floating
              onNewThread={mocks.onNewThread}
              onSelect={mocks.onSelect}
            />
          </StudioSidebarProvider>,
        );
      });
    const chats = () =>
      act(() => mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "threads" } }));
    render(true);
    chats();
    expect(showChat).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchNavigation).not.toHaveBeenCalled();
    expect(mocks.onSelect).toHaveBeenCalledTimes(1);
    render(false);
    chats();
    expect(showChat).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "threads" });
  });

  it("shows Chats, Notifications and Apps in the dock and keeps full control height in narrow split panes", () => {
    mountFloatingDock(280);
    expect(mocks.lastNativeNavProps?.tabs).toEqual(["threads", "notifications", "apps"]);
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("threads");
    // 56dp height + 2 * 8dp shadow inset = 72dp, matching compact portrait without shrinking.
    expect(mocks.lastNativeNavProps?.style?.height).toBe(72);
  });

  it("dictates to a new thread or the assistant when their button is held", () => {
    mountFloatingDock();
    act(() => mocks.lastNativeNavProps!.onNewThreadLongPress!());
    act(() => mocks.lastNativeNavProps!.onAssistantLongPress!());
    expect(mocks.dictate.mock.calls.map(([intent]) => intent.kind)).toEqual([
      "new-thread",
      "assistant",
    ]);
    expect(mocks.onNewThread).not.toHaveBeenCalled();
  });

  it("opens an anchored floating popover with pointer directly above the Apps button", () => {
    const { container } = mountFloatingDock();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("threads");

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });

    expect(mocks.dispatchTab).not.toHaveBeenCalled();
    expect(mocks.dispatchNavigation).not.toHaveBeenCalled();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("apps");

    triggerOverlayLayout(container);

    const popover = container.querySelector<HTMLElement>("[data-apps-menu-popover='true']");
    expect(popover).not.toBeNull();
    expect(container.querySelector("svg[data-pointer='true']")).not.toBeNull();
    // Anchor top is 780 + 8 = 788, overlay height is 915, gap is 13 -> bottom = 915 - 788 + 13 = 140.
    expect(JSON.parse(popover!.dataset.popoverStyle!)).toMatchObject({
      bottom: 140,
      width: 220,
    });
    expect(findMenuItem(container, "WhatsApp")).toBeDefined();
    expect(findMenuItem(container, "Beads")).toBeDefined();
    expect(findMenuItem(container, "Usage limits")).toBeDefined();
    expect(findMenuItem(container, "Settings")).toBeDefined();

    // Hardware Back dismisses the popover and restores the active tab highlight.
    expect(mocks.backHandler).not.toBeNull();
    act(() => {
      expect(mocks.backHandler!()).toBe(true);
    });
    expect(container.querySelector("[data-apps-menu-popover='true']")).toBeNull();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("threads");
  });

  it("selects WhatsApp, Beads, Usage, and Settings from the floating menu", () => {
    const { container } = mountFloatingDock();

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    act(() => {
      findMenuItem(container, "WhatsApp")!.click();
    });
    expect(container.querySelector("[data-apps-menu-popover='true']")).toBeNull();
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "whatsapp" });

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    act(() => {
      findMenuItem(container, "Beads")!.click();
    });
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "beads" });

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    act(() => {
      findMenuItem(container, "Usage limits")!.click();
    });
    expect(mocks.dispatchTab).toHaveBeenCalledWith({ type: "select", tab: "usage" });

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);

    act(() => {
      findMenuItem(container, "Settings")!.click();
    });
    expect(mocks.dispatchNavigation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "RESET",
        target: "root-key",
        payload: expect.objectContaining({
          routes: expect.arrayContaining([
            expect.objectContaining({ name: "Home" }),
            expect.objectContaining({ name: "Settings" }),
          ]),
        }),
      }),
    );
  });

  it("highlights Apps in the dock when Settings or an Apps destination is open", () => {
    mocks.settingsOpen = true;
    const { container } = mountFloatingDock();
    expect(mocks.lastNativeNavProps?.selectedTab).toBe("apps");

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);
    expect(findMenuItem(container, "Settings")?.dataset.selected).toBe("true");
  });

  it("toggles closed when tapping Apps while the menu is already open", () => {
    const { container } = mountFloatingDock();

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(container);
    expect(container.querySelector("[data-apps-menu-popover='true']")).not.toBeNull();

    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    expect(container.querySelector("[data-apps-menu-popover='true']")).toBeNull();
    expect(mocks.dispatchTab).not.toHaveBeenCalled();
  });

  it("shows and opens Web apps when the Android control module is available", () => {
    const unavailable = mountFloatingDock();
    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(unavailable.container);
    expect(findMenuItem(unavailable.container, "Web apps")).toBeUndefined();

    mocks.androidControlAvailable = true;
    const available = mountFloatingDock();
    act(() => {
      mocks.lastNativeNavProps!.onTabSelected({ nativeEvent: { tab: "apps" } });
    });
    triggerOverlayLayout(available.container);

    const webAppsButton = findMenuItem(available.container, "Web apps");
    expect(webAppsButton).toBeDefined();
    act(() => {
      webAppsButton!.click();
    });
    expect(available.container.querySelector("[data-apps-menu-popover='true']")).toBeNull();
    expect(mocks.openAndroidControlScreen).toHaveBeenCalledWith("webapps");
    expect(mocks.dispatchTab).not.toHaveBeenCalled();
    expect(mocks.dispatchNavigation).not.toHaveBeenCalled();
  });
});
