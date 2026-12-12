import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Updates from "expo-updates";
import { useGT } from "gt-react-native";
import { use, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { type AppUpdateCheckState, applyPendingAppUpdate } from "./app-updates";

export interface PendingPluginUpdate {
  readonly plugin: string;
  readonly updateId: string | null;
}

export type PendingPluginUpdateSource = {
  readonly isUpdatePending: boolean;
  readonly downloadedUpdate?: Updates.UpdateInfo;
  readonly currentlyRunning?: Pick<Updates.CurrentlyRunningInfo, "updateId">;
};

export function resolvePendingPluginUpdate(
  updates: PendingPluginUpdateSource,
  plugin: string,
  appliedUpdateId?: string | null,
): PendingPluginUpdate | null {
  if (!plugin || !updates.isUpdatePending) return null;
  const downloaded = updates.downloadedUpdate;
  if (!downloaded || downloaded.type !== Updates.UpdateInfoType.NEW) return null;
  const manifest = downloaded.manifest;
  if (typeof manifest !== "object" || manifest === null || !("extra" in manifest)) return null;
  const extra = (manifest as { readonly extra?: unknown }).extra;
  if (typeof extra !== "object" || extra === null) return null;
  const manifestPlugin = (extra as { readonly t3Plugin?: unknown }).t3Plugin;
  if (typeof manifestPlugin !== "string" || manifestPlugin !== plugin) return null;
  const rawId =
    downloaded.updateId ||
    ("id" in manifest && typeof (manifest as { readonly id?: unknown }).id === "string"
      ? (manifest as { readonly id: string }).id
      : "");
  const updateId = rawId.length > 0 ? rawId : null;
  if (updateId !== null && updates.currentlyRunning?.updateId === updateId) return null;
  if (updateId !== null && appliedUpdateId && appliedUpdateId === updateId) return null;
  return { plugin: manifestPlugin, updateId };
}

export interface PluginPendingUpdateBannerProps {
  /** Exact `manifest.extra.t3Plugin` key this surface owns (e.g. `"whatsapp"`). */
  readonly plugin: string;
  /** Human-readable plugin name interpolated into accessible copy. */
  readonly pluginLabel?: string;
  readonly applyDocument?: (manifest: unknown) => Promise<boolean>;
  /** Override screen activity; defaults to `NativeWorkspaceTabActivityContext`. */
  readonly active?: boolean;
  /** Optional update ID already applied without reload, suppressing the banner for that ID. */
  readonly appliedUpdateId?: string | null;
  /** Optional top safe-area inset when the screen renders directly below the status bar. */
  readonly topInset?: number;
  /** Optional installer override for tests; defaults to `applyPendingAppUpdate`. */
  readonly onInstall?: (options: {
    readonly onFailure: (message: string) => void;
    readonly onStateChange: (state: AppUpdateCheckState) => void;
  }) => Promise<boolean>;
}

export function PluginPendingUpdateBanner(props: PluginPendingUpdateBannerProps) {
  const gt = useGT();
  const updates = Updates.useUpdates();
  const tabActivity = use(NativeWorkspaceTabActivityContext);
  const isScreenActive =
    props.active ?? (tabActivity ? tabActivity.active && !tabActivity.headerOnly : true);
  const pendingUpdate = resolvePendingPluginUpdate(updates, props.plugin, props.appliedUpdateId);
  const installInFlight = useRef(false);
  const announcedUpdateKey = useRef<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [failure, setFailure] = useState<{
    readonly updateId: string | null;
    readonly message: string;
  } | null>(null);

  const pendingKey = pendingUpdate
    ? `${pendingUpdate.plugin}:${pendingUpdate.updateId ?? ""}`
    : null;
  const title = props.pluginLabel
    ? gt`${{ name: props.pluginLabel }} update ready`
    : gt`Update ready`;
  const subtitle = gt`Reload to apply the update.`;
  const busy = restarting || updates.isRestarting;
  const reloadLabel = busy
    ? gt`Restarting…`
    : gt({ context: "button, reloads the app to apply a downloaded update" })`Reload`;
  const reloadAccessibilityLabel = props.pluginLabel
    ? gt`Reload to apply ${{ name: props.pluginLabel }} update`
    : gt`Reload to apply update`;
  const reloadAccessibilityHint = gt`Saves drafts and restarts the app`;
  const reloadFallbackError = gt`Downloaded, but could not restart the app.`;
  const errorMessage =
    pendingUpdate && failure && failure.updateId === pendingUpdate.updateId
      ? failure.message
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces the pending update to VoiceOver only when this plugin screen is active
  useEffect(() => {
    if (Platform.OS !== "ios" || !isScreenActive || pendingKey === null) return;
    if (announcedUpdateKey.current === pendingKey) return;
    announcedUpdateKey.current = pendingKey;
    AccessibilityInfo.announceForAccessibility(`${title} ${subtitle}`);
  }, [isScreenActive, pendingKey, subtitle, title]);

  if (!isScreenActive || !pendingUpdate) return null;

  async function handleReloadPress() {
    // Ref blocks same-frame double taps before React commits the disabled button state.
    if (installInFlight.current || !pendingUpdate) return;
    installInFlight.current = true;
    setFailure(null);
    setRestarting(true);
    const install = props.onInstall ?? applyPendingAppUpdate;
    let failedMessage: string | null = null;
    const result = await settlePromise(async () => {
      const downloaded = updates.downloadedUpdate;
      if (
        downloaded?.type === Updates.UpdateInfoType.NEW &&
        (await props.applyDocument?.(downloaded.manifest))
      ) {
        setRestarting(false);
        return true;
      }
      return install({
        onFailure: (message) => {
          failedMessage = message;
        },
        onStateChange: (state) => {
          if (state === "restarting") setRestarting(true);
          else if (state === "idle") setRestarting(false);
        },
      });
    });
    installInFlight.current = false;
    if (result._tag === "Failure" || !result.value) {
      setRestarting(false);
      const message = failedMessage ?? reloadFallbackError;
      setFailure({ updateId: pendingUpdate.updateId, message });
      if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message);
    }
  }

  const topInset = props.topInset ?? 0;

  return (
    <View
      style={topInset > 0 ? { paddingTop: topInset } : undefined}
      className="border-b border-border bg-card"
    >
      <View className="flex-row flex-wrap items-center gap-3 px-4 py-2.5">
        <SymbolView name="arrow.down.circle" size={18} tintColorClassName="accent-primary-text" />
        <View className="min-w-0 flex-1 gap-0.5">
          <AppText
            textRole="footnote"
            accessibilityLiveRegion="polite"
            className="font-t3-semibold text-foreground"
          >
            {title}
          </AppText>
          <AppText
            textRole="caption"
            accessibilityLiveRegion="polite"
            className={errorMessage ? "text-danger-foreground" : "text-foreground-muted"}
          >
            {errorMessage ?? subtitle}
          </AppText>
        </View>
        <Button
          size="compact"
          tone="primary"
          label={reloadLabel}
          accessibilityLabel={reloadAccessibilityLabel}
          accessibilityHint={reloadAccessibilityHint}
          loading={busy}
          disabled={busy}
          onPress={() => {
            void handleReloadPress();
          }}
        />
      </View>
    </View>
  );
}
