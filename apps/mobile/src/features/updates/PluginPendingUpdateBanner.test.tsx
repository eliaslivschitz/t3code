import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const nativeState = vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  const listeners = new Set<(event: unknown) => void>();
  const initialContext = {
    isStartupProcedureRunning: false,
    isUpdateAvailable: false,
    isUpdatePending: false,
    isChecking: false,
    isDownloading: false,
    isRestarting: false,
    restartCount: 0,
    sequenceNumber: 0,
    downloadProgress: 0,
  };
  const state = {
    platform: "android" as "android" | "ios",
    sequenceNumber: 0,
    listeners,
    initialContext,
    announceForAccessibility: vi.fn<(message: string) => void>(),
    flushComposerDrafts: vi.fn<() => Promise<void>>(async () => {}),
    flushThreadOutbox: vi.fn<() => Promise<void>>(async () => {}),
    reload: vi.fn<(options: unknown) => Promise<void>>(async () => {}),
    expoUpdatesModule: {
      isEnabled: true,
      channel: "plus",
      updateId: "running-update-0",
      runtimeVersion: "fingerprint-1",
      checkAutomatically: "NEVER",
      isEmbeddedLaunch: true,
      isEmergencyLaunch: false,
      emergencyLaunchReason: null,
      manifest: {},
      initialContext,
      addListener: vi.fn((eventName: string, listener: (event: unknown) => void) => {
        if (eventName === "Expo.nativeUpdatesStateChangeEvent") {
          listeners.add(listener);
        }
        return { remove: () => listeners.delete(listener) };
      }),
      reload: (options: unknown) => state.reload(options),
    },
  };
  (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo = {
    modules: { ExpoUpdates: state.expoUpdatesModule },
  };
  return state;
});

vi.mock("react-native", () => ({
  AccessibilityInfo: {
    announceForAccessibility: (message: string) => nativeState.announceForAccessibility(message),
  },
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Image: {
    resolveAssetSource: vi.fn(() => null),
  },
  NativeModules: {},
  Platform: {
    get OS() {
      return nativeState.platform;
    },
  },
  TurboModuleRegistry: {
    get: () => null,
  },
  View: ({ children, style }: { children?: ReactNode; style?: Record<string, unknown> }) => (
    <div data-top-inset={style?.paddingTop ?? undefined}>{children}</div>
  ),
}));

vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityLiveRegion,
  }: {
    children?: ReactNode;
    accessibilityLiveRegion?: string;
  }) => <span data-live-region={accessibilityLiveRegion}>{children}</span>,
}));

vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    accessibilityLabel,
    accessibilityHint,
    disabled,
    loading,
    onPress,
  }: {
    label: string;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel ?? label}
      aria-description={accessibilityHint}
      aria-busy={loading ? "true" : undefined}
      disabled={Boolean(disabled || loading)}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));

vi.mock("../../state/use-composer-drafts", () => ({
  flushComposerDrafts: () => nativeState.flushComposerDrafts(),
}));

vi.mock("../../state/thread-outbox", () => ({
  flushThreadOutbox: () => nativeState.flushThreadOutbox(),
}));

import * as Updates from "expo-updates";

import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { PluginPendingUpdateBanner, resolvePendingPluginUpdate } from "./PluginPendingUpdateBanner";

function emitLegacyNativeImportEvent(
  manifest: Record<string, unknown> | null,
  overrides: Record<string, unknown> = {},
) {
  nativeState.sequenceNumber += 1;
  const manifestString = manifest ? JSON.stringify(manifest) : undefined;
  const event = {
    context: {
      isStartupProcedureRunning: false,
      isUpdateAvailable: manifest !== null,
      isUpdatePending: manifest !== null,
      isChecking: false,
      isDownloading: false,
      isRestarting: false,
      restartCount: 0,
      downloadProgress: manifest !== null ? 1 : 0,
      sequenceNumber: nativeState.sequenceNumber,
      ...(manifestString
        ? {
            downloadedManifestString: manifestString,
            latestManifestString: manifestString,
          }
        : {}),
      ...overrides,
    },
  };
  for (const listener of nativeState.listeners) {
    listener(event);
  }
}

function makeManifest(id: string, extra: Record<string, unknown>) {
  return {
    id,
    createdAt: "2026-12-04T09:00:00.000Z",
    runtimeVersion: "fingerprint-1",
    launchAsset: {
      key: "launch",
      hash: "abc",
      fileExtension: ".bundle",
      contentType: "application/octet-stream",
      url: "https://updates.t3plus.invalid/assets/launch",
    },
    assets: [],
    metadata: {},
    extra,
  };
}

const originalDev = (globalThis as { __DEV__?: boolean }).__DEV__;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  nativeState.platform = "android";
  nativeState.sequenceNumber = 0;
  nativeState.announceForAccessibility.mockReset();
  nativeState.flushComposerDrafts.mockReset().mockResolvedValue(undefined);
  nativeState.flushThreadOutbox.mockReset().mockResolvedValue(undefined);
  nativeState.reload.mockReset().mockResolvedValue(undefined);
  Updates.resetLatestContext();
});

afterEach(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = originalDev;
});

describe("resolvePendingPluginUpdate", () => {
  it("matches only pending new updates whose extra.t3Plugin equals the target plugin", () => {
    const manifest = makeManifest("wa-1", { t3Plugin: "whatsapp" });
    const downloadedUpdate = {
      type: Updates.UpdateInfoType.NEW,
      updateId: "wa-1",
      createdAt: new Date("2026-12-04T09:00:00.000Z"),
      manifest,
    } as Updates.UpdateInfoNew;

    expect(
      resolvePendingPluginUpdate({ isUpdatePending: true, downloadedUpdate }, "whatsapp"),
    ).toEqual({ plugin: "whatsapp", updateId: "wa-1" });
    expect(
      resolvePendingPluginUpdate({ isUpdatePending: false, downloadedUpdate }, "whatsapp"),
    ).toBeNull();
    expect(
      resolvePendingPluginUpdate({ isUpdatePending: true, downloadedUpdate }, "calendar"),
    ).toBeNull();
    expect(
      resolvePendingPluginUpdate(
        { isUpdatePending: true, downloadedUpdate, currentlyRunning: { updateId: "wa-1" } },
        "whatsapp",
      ),
    ).toBeNull();
    expect(
      resolvePendingPluginUpdate({ isUpdatePending: true, downloadedUpdate }, "whatsapp", "wa-1"),
    ).toBeNull();
    expect(
      resolvePendingPluginUpdate(
        {
          isUpdatePending: true,
          downloadedUpdate: {
            type: Updates.UpdateInfoType.ROLLBACK,
            updateId: undefined,
            createdAt: new Date(0),
            manifest: undefined,
          },
        },
        "whatsapp",
      ),
    ).toBeNull();
  });
});

describe("PluginPendingUpdateBanner", () => {
  it("reacts to Expo's native install event for legacy native import only on the matching active plugin screen", async () => {
    const mount = document.createElement("div");
    const root = createRoot(mount);

    const renderView = (active: boolean) =>
      act(async () => {
        root.render(
          <>
            <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
              <div data-testid="whatsapp-screen">
                <PluginPendingUpdateBanner plugin="whatsapp" pluginLabel="WhatsApp" topInset={24} />
              </div>
            </NativeWorkspaceTabActivityContext>
            <NativeWorkspaceTabActivityContext value={{ active: true, isActive: () => true }}>
              <div data-testid="calendar-screen">
                <PluginPendingUpdateBanner plugin="calendar" pluginLabel="Calendar" />
              </div>
            </NativeWorkspaceTabActivityContext>
          </>,
        );
      });

    try {
      await renderView(true);
      expect(mount.querySelector('[data-testid="whatsapp-screen"] button')).toBeNull();
      expect(mount.querySelector('[data-testid="calendar-screen"] button')).toBeNull();

      // Legacy native UpdateArchiveImporter triggers Expo's DownloadCompleteWithUpdate native event.
      await act(async () => {
        emitLegacyNativeImportEvent(makeManifest("wa-ota-1", { t3Plugin: "whatsapp" }));
      });

      const waContainer = mount.querySelector('[data-testid="whatsapp-screen"]')!;
      const calContainer = mount.querySelector('[data-testid="calendar-screen"]')!;
      expect(waContainer.textContent).toContain("WhatsApp update ready");
      expect(waContainer.textContent).toContain("Reload to apply the update.");
      const reloadButton = waContainer.querySelector("button")!;
      expect(reloadButton.textContent).toBe("Reload");
      expect(reloadButton.getAttribute("aria-label")).toBe("Reload to apply WhatsApp update");
      expect(reloadButton.getAttribute("aria-description")).toBe(
        "Saves drafts and restarts the app",
      );
      expect(waContainer.querySelector("[data-top-inset]")?.getAttribute("data-top-inset")).toBe(
        "24",
      );
      // Unrelated plugin screen stays completely untouched.
      expect(calContainer.querySelector("button")).toBeNull();
      expect(calContainer.textContent).toBe("");
      // Never auto-reloads without an explicit button press.
      expect(nativeState.flushComposerDrafts).not.toHaveBeenCalled();
      expect(nativeState.flushThreadOutbox).not.toHaveBeenCalled();
      expect(nativeState.reload).not.toHaveBeenCalled();

      // Switching away hides the banner even while the tab stays mounted.
      await renderView(false);
      expect(mount.querySelector('[data-testid="whatsapp-screen"] button')).toBeNull();

      // A non-plugin whole-app update never renders on plugin screens.
      await renderView(true);
      await act(async () => {
        emitLegacyNativeImportEvent(makeManifest("app-ota-2", { expoClient: { name: "T3Code+" } }));
      });
      expect(mount.querySelector('[data-testid="whatsapp-screen"] button')).toBeNull();
      expect(mount.querySelector('[data-testid="calendar-screen"] button')).toBeNull();

      // Reusable for future plugin keys (e.g. "calendar").
      await act(async () => {
        emitLegacyNativeImportEvent(makeManifest("cal-ota-3", { t3Plugin: "calendar" }));
      });
      expect(mount.querySelector('[data-testid="whatsapp-screen"] button')).toBeNull();
      expect(mount.querySelector('[data-testid="calendar-screen"]')?.textContent).toContain(
        "Calendar update ready",
      );
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("flushes drafts and outbox before reloading on explicit press and recovers from reload failure", async () => {
    const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
    const mount = document.createElement("div");
    const root = createRoot(mount);

    let rejectFirstReload!: (error: Error) => void;
    nativeState.reload.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirstReload = reject;
        }),
    );

    try {
      await act(async () => {
        emitLegacyNativeImportEvent(makeManifest("wa-ota-reload", { t3Plugin: "whatsapp" }));
      });

      await act(async () => {
        root.render(
          <NativeWorkspaceTabActivityContext value={{ active: true, isActive: () => true }}>
            <PluginPendingUpdateBanner plugin="whatsapp" pluginLabel="WhatsApp" />
          </NativeWorkspaceTabActivityContext>,
        );
      });

      const button = () => mount.querySelector("button")!;
      expect(button().textContent).toBe("Reload");

      // Explicit press starts flushing + reload; duplicate same-frame press is ignored.
      await act(async () => {
        button().click();
        button().click();
      });

      expect(button().disabled).toBe(true);
      expect(button().getAttribute("aria-busy")).toBe("true");
      expect(button().textContent).toBe("Restarting…");
      expect(nativeState.flushComposerDrafts).toHaveBeenCalledOnce();
      expect(nativeState.flushThreadOutbox).toHaveBeenCalledOnce();
      expect(nativeState.reload).toHaveBeenCalledOnce();

      const draftsOrder = nativeState.flushComposerDrafts.mock.invocationCallOrder[0]!;
      const outboxOrder = nativeState.flushThreadOutbox.mock.invocationCallOrder[0]!;
      const reloadOrder = nativeState.reload.mock.invocationCallOrder[0]!;
      expect(draftsOrder).toBeLessThan(reloadOrder);
      expect(outboxOrder).toBeLessThan(reloadOrder);

      // Simulate reload failure: banner unlocks and surfaces the failure for retry.
      await act(async () => {
        rejectFirstReload(new Error("Restart failed"));
      });
      expect(button().disabled).toBe(false);
      expect(button().textContent).toBe("Reload");
      expect(mount.textContent).toContain("Restart failed");

      // Retry succeeds.
      await act(async () => {
        button().click();
      });
      expect(nativeState.reload).toHaveBeenCalledTimes(2);
    } finally {
      reportError.mockRestore();
      await act(async () => root.unmount());
    }
  });

  it("announces to iOS VoiceOver only when active and supports generic copy without pluginLabel", async () => {
    nativeState.platform = "ios";
    const mount = document.createElement("div");
    const root = createRoot(mount);

    const renderWith = (active: boolean, headerOnly = false) =>
      act(async () => {
        root.render(
          <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active, headerOnly }}>
            <PluginPendingUpdateBanner plugin="notes" />
          </NativeWorkspaceTabActivityContext>,
        );
      });

    try {
      await act(async () => {
        emitLegacyNativeImportEvent(makeManifest("notes-ota-1", { t3Plugin: "notes" }));
      });

      // Hidden or prewarmed iOS tab must neither render nor announce.
      await renderWith(false, true);
      expect(mount.querySelector("button")).toBeNull();
      expect(nativeState.announceForAccessibility).not.toHaveBeenCalled();

      await renderWith(true, false);
      expect(mount.textContent).toContain("Update ready");
      expect(mount.querySelector("button")?.getAttribute("aria-label")).toBe(
        "Reload to apply update",
      );
      expect(nativeState.announceForAccessibility).toHaveBeenCalledOnce();
      expect(nativeState.announceForAccessibility).toHaveBeenCalledWith(
        "Update ready Reload to apply the update.",
      );
    } finally {
      await act(async () => root.unmount());
    }
  });
});
