import { useFocusEffect } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useCallback, useRef, useState } from "react";
import { AppState, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import {
  isEmbeddedTailscaleAvailable,
  updateTailnet,
  type TailnetAction,
  type TailnetStatus,
} from "../../lib/native/tailnet";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";

export function TailscaleSection({ title = "Tailscale" }: { readonly title?: string }) {
  return isEmbeddedTailscaleAvailable() ? <EmbeddedTailscale title={title} /> : null;
}

function EmbeddedTailscale({ title }: { readonly title: string }) {
  const gt = useGT();
  const [status, setStatus] = useState<TailnetStatus | null>(null);
  const revision = useRef(0);
  const update = useCallback(async (action: TailnetAction) => {
    const current = ++revision.current;
    const show = async (step: TailnetAction) => {
      const next = await updateTailnet(step).catch(() => "unavailable" as const);
      if (current !== revision.current) return false;
      setStatus(next);
      return next === "connecting";
    };
    let connecting = await show(action);
    while (connecting && AppState.currentState === "active") connecting = await show("settle");
  }, []);

  useFocusEffect(
    useCallback(() => {
      void update("status");
      let recheck: ReturnType<typeof setTimeout> | undefined;
      const subscription = AppState.addEventListener("change", (state) => {
        clearTimeout(recheck);
        if (state !== "active") return;
        void update("status");
        // The app can come back from the sign-in page before Tailscale hears of the sign-in.
        recheck = setTimeout(() => void update("status"), 2000);
      });
      return () => {
        revision.current++;
        clearTimeout(recheck);
        subscription.remove();
      };
    }, [update]),
  );

  if (status === null) return null;
  const connect = () => {
    setStatus("connecting");
    void update("connect");
  };
  const turnOff = () => {
    setStatus("off");
    void update("disconnect");
  };
  const state =
    status === "connected"
      ? gt`Connected`
      : status === "expiring"
        ? gt`Your device key expires within 14 days. You may need to sign in again.`
        : status === "connecting"
          ? gt`Connecting…`
          : status === "login"
            ? gt`Sign in once with the account that has your computers.`
            : status === "approval"
              ? gt`Approve this device in Tailscale.`
              : status === "unavailable"
                ? gt`Could not connect to Tailscale.`
                : gt`Off. The app uses your local network and T3 Connect.`;
  const forget = () =>
    Dialog.confirm({
      title: gt`Forget this network?`,
      message: gt`You will need to sign in to Tailscale again on this device.`,
      confirmText: gt`Forget`,
      destructive: true,
      onConfirm: () => void update("forget"),
    });
  return (
    <View className="mt-5">
      <SettingsSection title={title}>
        <SettingsSwitchRow
          icon="link"
          label={gt`Use Tailscale`}
          subtitle={state}
          value={status !== "off" && status !== "paused"}
          onValueChange={(on) => (on ? connect() : turnOff())}
        />
        {status === "login" ? (
          <ListActionRow label={gt`Sign in to ${{ product: "Tailscale" }}`} onPress={connect} />
        ) : status === "approval" ? (
          <ListActionRow label={gt`Refresh`} onPress={() => void update("status")} />
        ) : status === "unavailable" ? (
          <ListActionRow label={gt`Try again`} onPress={connect} />
        ) : status === "paused" ? (
          <ListActionRow label={gt`Forget this network`} tone="danger" onPress={forget} />
        ) : null}
      </SettingsSection>
    </View>
  );
}
