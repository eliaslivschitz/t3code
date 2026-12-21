import { useFocusEffect } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useCallback, useRef, useState } from "react";
import { Alert, AppState, View } from "react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import {
  isEmbeddedTailscaleAvailable,
  updateTailnet,
  type TailnetAction,
  type TailnetStatus,
} from "../../lib/native/android-control";
import { SettingsSection } from "../settings/components/SettingsSection";

export function TailscaleSection() {
  return isEmbeddedTailscaleAvailable() ? <EmbeddedTailscale /> : null;
}

function EmbeddedTailscale() {
  const gt = useGT();
  const [status, setStatus] = useState<TailnetStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const update = useCallback(async (action: TailnetAction) => {
    const current = ++revision.current;
    if (action !== "status") setBusy(true);
    try {
      const next = await updateTailnet(action);
      if (current === revision.current) setStatus(next);
    } catch {
      if (current === revision.current) setStatus("unavailable");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void update("status");
      let recheck: ReturnType<typeof setTimeout> | undefined;
      const subscription = AppState.addEventListener("change", (state) => {
        clearTimeout(recheck);
        if (state === "active") {
          void update("status");
          // Android can resume before tsnet receives the browser's approval.
          recheck = setTimeout(() => void update("status"), 2000);
        }
      });
      return () => {
        revision.current++;
        clearTimeout(recheck);
        subscription.remove();
      };
    }, [update]),
  );

  if (status === null) return null;
  const signedOut = status === "off" || status === "paused";
  const connected = status === "connected";
  const refresh = status === "approval" || status === "dns" || status === "connecting";
  const description = connected
    ? gt`Open a linked T3 Host below and choose Connect directly.`
    : status === "approval"
      ? gt`Approve this device in Tailscale, then refresh.`
      : status === "dns"
        ? gt`Enable MagicDNS for this network.`
        : status === "unavailable"
          ? gt`Could not connect to Tailscale. Try again.`
          : status === "login"
            ? gt`Finish signing in with the account that owns your T3 Hosts.`
            : gt`Only connections to your T3 Hosts use this network.`;
  const label = connected
    ? gt`Disconnect`
    : refresh
      ? gt`Refresh`
      : status === "paused" || status === "unavailable"
        ? gt`Connect`
        : gt`Sign in to ${{ product: "Tailscale" }}`;
  const detail = connected
    ? gt`Connected`
    : signedOut
      ? gt`Off`
      : status === "connecting"
        ? gt`Connecting…`
        : gt`Not connected`;
  return (
    <View className="mt-5">
      <SettingsSection title="Tailscale">
        <ListActionRow
          icon="link"
          label={label}
          description={description}
          accessibilityLabel={gt`Tailscale · ${{ detail }} · ${{ label }}`}
          detail={detail}
          loading={busy}
          onPress={() => void update(connected ? "disconnect" : refresh ? "status" : "connect")}
        />
        {!connected && !signedOut ? (
          <ListActionRow
            label={gt`Disconnect`}
            disabled={busy}
            onPress={() => void update("disconnect")}
          />
        ) : null}
        {status === "paused" ? (
          <ListActionRow
            tone="danger"
            label={gt`Forget this network`}
            disabled={busy}
            onPress={() =>
              Alert.alert(
                gt`Forget this network?`,
                gt`You will need to sign in to Tailscale again on this device.`,
                [
                  { text: gt`Cancel`, style: "cancel" },
                  { text: gt`Forget`, style: "destructive", onPress: () => void update("forget") },
                ],
              )
            }
          />
        ) : null}
      </SettingsSection>
    </View>
  );
}
