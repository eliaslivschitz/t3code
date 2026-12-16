import { act, createContext, use, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { WhatsAppScreen } from "./WhatsAppScreen";

const updateMocks = vi.hoisted(() => ({
  appliedDocumentId: null as string | null,
  isUpdatePending: false,
  downloadedUpdate: undefined as
    | {
        readonly type: "new";
        readonly updateId: string;
        readonly createdAt: Date;
        readonly manifest: Record<string, unknown>;
      }
    | undefined,
  flushComposerDrafts: vi.fn(async () => {}),
  flushThreadOutbox: vi.fn(async () => {}),
  reloadAsync: vi.fn(async () => {}),
}));

vi.mock("expo-updates", () => ({
  UpdateInfoType: { NEW: "new", ROLLBACK: "rollback" },
  isEnabled: true,
  channel: "plus",
  useUpdates: () => ({
    currentlyRunning: {
      updateId: "running-0",
      isEmbeddedLaunch: true,
      isEmergencyLaunch: false,
      emergencyLaunchReason: null,
    },
    isStartupProcedureRunning: false,
    isUpdateAvailable: updateMocks.isUpdatePending,
    isUpdatePending: updateMocks.isUpdatePending,
    isChecking: false,
    isDownloading: false,
    isRestarting: false,
    restartCount: 0,
    downloadedUpdate: updateMocks.downloadedUpdate,
  }),
  reloadAsync: () => updateMocks.reloadAsync(),
}));
vi.mock("./whatsapp-document-update", () => ({
  applyWhatsAppDocument: async () => false,
  useAppliedWhatsAppDocumentId: () => updateMocks.appliedDocumentId,
}));
vi.mock("../../state/use-composer-drafts", () => ({
  flushComposerDrafts: () => updateMocks.flushComposerDrafts(),
}));
vi.mock("../../state/thread-outbox", () => ({
  flushThreadOutbox: () => updateMocks.flushThreadOutbox(),
}));
vi.mock("./useCheckpointBinding", () => ({ useCheckpointBinding: () => {} }));

const binding = {
  environmentId: "environment-a",
  sessionId: "session-a",
  phone: "+12025550101",
  allowed: true,
};
const BindingContext = createContext(binding);
type Children = { children?: ReactNode };
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Platform: { OS: "android" },
  View: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    loading,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button type="button" disabled={Boolean(disabled || loading)} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => {
    const state = use(BindingContext);
    return state.allowed
      ? { status: "ready", environmentId: state.environmentId, account: state }
      : { status: "forbidden" };
  },
}));
vi.mock("../../connection/catalog", () => ({ environmentCatalog: {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/presentation", () => ({ environmentPresentations: {} }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ environmentSession: {}, sessionHasScope: () => true }));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => ({ bottomClearance: 0 }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../settings/settings-navigation", () => ({ openSettings: vi.fn() }));
vi.mock("./WhatsAppInbox", () => ({ WhatsAppInbox: () => <input aria-label="conversation" /> }));

it("retains the visited inbox and discards it when its permission or binding changes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  updateMocks.appliedDocumentId = null;
  updateMocks.isUpdatePending = false;
  updateMocks.downloadedUpdate = undefined;
  const mount = document.createElement("div");
  const root = createRoot(mount);
  const show = (active: boolean, next = binding) =>
    act(async () =>
      root.render(
        <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
          <BindingContext value={next}>
            <WhatsAppScreen />
          </BindingContext>
        </NativeWorkspaceTabActivityContext>,
      ),
    );
  const input = () => mount.querySelector("input");
  try {
    await show(true);
    const first = input()!;
    first.value = "selected conversation";
    await show(false);
    await show(true);
    expect(input()).toBe(first);
    expect(input()?.value).toBe("selected conversation");
    await show(false, { ...binding, allowed: false });
    expect(input()).toBeNull();
    await show(true);
    expect(input()?.value).toBe("");
    for (const change of [
      { sessionId: "session-b" },
      { phone: "+12025550102" },
      { environmentId: "environment-b" },
    ]) {
      const previous = input();
      await show(true, { ...binding, ...change });
      expect(input()).not.toBe(previous);
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows the WhatsApp pending update banner only when active for whatsapp manifests without remounting the inbox", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  updateMocks.appliedDocumentId = null;
  updateMocks.isUpdatePending = false;
  updateMocks.downloadedUpdate = undefined;
  updateMocks.flushComposerDrafts.mockReset().mockResolvedValue(undefined);
  updateMocks.flushThreadOutbox.mockReset().mockResolvedValue(undefined);
  updateMocks.reloadAsync.mockReset().mockResolvedValue(undefined);

  const mount = document.createElement("div");
  const root = createRoot(mount);
  const renderScreen = (active: boolean) =>
    act(async () =>
      root.render(
        <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
          <BindingContext value={binding}>
            <WhatsAppScreen />
          </BindingContext>
        </NativeWorkspaceTabActivityContext>,
      ),
    );

  try {
    await renderScreen(true);
    const inbox = mount.querySelector("input")!;
    inbox.value = "active thread";
    expect(mount.querySelector("button")).toBeNull();

    // Non-WhatsApp plugin and non-plugin whole-app updates never appear on WhatsAppScreen.
    updateMocks.isUpdatePending = true;
    updateMocks.downloadedUpdate = {
      type: "new",
      updateId: "other-plugin-1",
      createdAt: new Date("2026-12-04T09:00:00.000Z"),
      manifest: { id: "other-plugin-1", extra: { t3Plugin: "calendar" } },
    };
    await renderScreen(true);
    expect(mount.querySelector("button")).toBeNull();

    updateMocks.downloadedUpdate = {
      type: "new",
      updateId: "whole-app-1",
      createdAt: new Date("2026-12-04T09:00:00.000Z"),
      manifest: { id: "whole-app-1", extra: { expoClient: { name: "T3Code+" } } },
    };
    await renderScreen(true);
    expect(mount.querySelector("button")).toBeNull();

    // Pending WhatsApp plugin update appears while active and keeps the inbox mounted.
    updateMocks.downloadedUpdate = {
      type: "new",
      updateId: "wa-update-1",
      createdAt: new Date("2026-12-04T09:00:00.000Z"),
      manifest: { id: "wa-update-1", extra: { t3Plugin: "whatsapp" } },
    };
    await renderScreen(true);
    expect(mount.querySelector("input")).toBe(inbox);
    expect(mount.querySelector("input")?.value).toBe("active thread");
    expect(mount.textContent).toContain("WhatsApp update ready");
    expect(mount.querySelector("button")?.textContent).toBe("Reload");

    // Inactive tab hides the banner.
    await renderScreen(false);
    expect(mount.querySelector("button")).toBeNull();

    // Hot-applied document update with matching ID suppresses the reload banner.
    updateMocks.appliedDocumentId = "wa-update-1";
    await renderScreen(true);
    expect(mount.querySelector("button")).toBeNull();

    // A newer full plugin update re-enables the banner; explicit press flushes then reloads.
    updateMocks.appliedDocumentId = null;
    updateMocks.downloadedUpdate = {
      type: "new",
      updateId: "wa-update-2",
      createdAt: new Date("2026-12-04T09:05:00.000Z"),
      manifest: { id: "wa-update-2", extra: { t3Plugin: "whatsapp" } },
    };
    await renderScreen(true);
    await act(async () => {
      mount.querySelector("button")!.click();
    });
    expect(updateMocks.flushComposerDrafts).toHaveBeenCalledOnce();
    expect(updateMocks.flushThreadOutbox).toHaveBeenCalledOnce();
    expect(updateMocks.reloadAsync).toHaveBeenCalledOnce();
    expect(updateMocks.flushComposerDrafts.mock.invocationCallOrder[0]!).toBeLessThan(
      updateMocks.reloadAsync.mock.invocationCallOrder[0]!,
    );
  } finally {
    await act(async () => root.unmount());
  }
});
