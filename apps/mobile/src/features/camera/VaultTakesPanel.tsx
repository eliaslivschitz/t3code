import { LegendList } from "@legendapp/list/react-native";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CameraTakeVaultItem } from "@t3tools/contracts/cameraTakes";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Option from "effect/Option";
import { useVideoPlayer, VideoView } from "expo-video";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, BackHandler, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { connectionAtomRuntime } from "../../connection/runtime";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { formatBytes, formatTakeDuration } from "./cameraFormat";

const listVaultCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:camera-takes:list-vault",
  tag: WS_METHODS.cameraTakesListVault,
});

interface VaultRow extends CameraTakeVaultItem {
  readonly environmentId: EnvironmentId;
  readonly streamUrl: string;
}

interface VaultListing {
  readonly rows: ReadonlyArray<VaultRow>;
  /** Computers that did not answer, so their videos are missing from `rows`. */
  readonly unread: ReadonlyArray<string>;
}

async function fetchVault(): Promise<VaultListing> {
  const collected: VaultRow[] = [];
  const unread: string[] = [];
  for (const [environmentId, { entry, connection: route }] of appAtomRegistry.get(
    environmentPresentations.presentationsAtom,
  )) {
    if (!entry.enabled) continue;
    const connection = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(environmentId),
    );
    if (route.phase !== "connected" || Option.isNone(connection)) {
      unread.push(entry.target.label);
      continue;
    }
    const result = await runAtomCommand(
      appAtomRegistry,
      listVaultCommand,
      { environmentId, input: { limit: 200 } },
      { reportFailure: false, reportDefect: false },
    );
    if (result._tag !== "Success") {
      unread.push(entry.target.label);
      continue;
    }
    for (const item of result.value) {
      const streamUrl = resolveAssetUrl(connection.value.httpBaseUrl, item.streamRelativeUrl);
      if (!streamUrl) continue;
      collected.push({ ...item, environmentId, streamUrl });
    }
  }
  collected.sort((a, b) => b.capturedAt - a.capturedAt);
  return { rows: collected, unread };
}

export function VaultTakesPanel() {
  const [reloadSeq, setReloadSeq] = useState(0);
  return <VaultTakesContent key={reloadSeq} onRetry={() => setReloadSeq((seq) => seq + 1)} />;
}

function VaultTakesContent({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  const [{ rows, unread }, setListing] = useState<VaultListing>({ rows: [], unread: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<VaultRow | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads private VPS vault listing from connected servers on mount
  useEffect(() => {
    let active = true;
    void fetchVault().then(
      (next) => {
        if (!active) return;
        setListing(next);
        setLoading(false);
      },
      (cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const retry = onRetry;

  if (playing) {
    return <VaultVideoPlayer item={playing} onClose={() => setPlaying(null)} />;
  }

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center gap-3 p-8">
        <ActivityIndicator color="white" />
        <AppText className="text-white/60">{gt`Loading private vault…`}</AppText>
      </View>
    );
  }

  if (error) {
    return (
      <View className="flex-1 items-center justify-center gap-3 p-8">
        <AppText className="text-center text-red-400">{error}</AppText>
        <Pressable
          onPress={retry}
          className="rounded-full bg-white/10 px-5 py-2.5 active:opacity-70"
        >
          <AppText className="font-semibold text-white">{gt`Retry`}</AppText>
        </Pressable>
      </View>
    );
  }

  const unreadNotice =
    unread.length === 0 ? null : (
      <View className="items-center gap-3 px-6 py-3">
        <AppText className="text-center text-white/70">
          {gt`Couldn't read the vault on ${{ servers: unread.join(", ") }}. Check the connection and this phone's access, then try again.`}
        </AppText>
        <Pressable
          accessibilityRole="button"
          onPress={retry}
          className="rounded-full bg-white/10 px-5 py-2.5 active:opacity-70"
        >
          <AppText className="font-semibold text-white">{gt`Retry`}</AppText>
        </Pressable>
      </View>
    );

  if (rows.length === 0 && unreadNotice) {
    return <View className="flex-1 items-center justify-center">{unreadNotice}</View>;
  }

  if (rows.length === 0) {
    return (
      <View className="flex-1 items-center justify-center gap-2 p-8">
        <AppSymbol name="lock" size={32} tintColor="rgba(255,255,255,0.4)" />
        <AppText className="text-lg font-semibold text-white">{gt`Vault is empty`}</AppText>
        <AppText className="text-center text-white/55">
          {gt`Private videos uploaded to your server appear here.`}
        </AppText>
      </View>
    );
  }

  return (
    <LegendList
      renderScrollComponent={NativeScrollView}
      className="flex-1"
      data={[...rows]}
      ListHeaderComponent={unreadNotice}
      estimatedItemSize={72}
      keyExtractor={(item) => `${item.environmentId}:${item.takeId}`}
      contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 8 }}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => setPlaying(item)}
          className="flex-row items-center gap-3 rounded-2xl bg-white/10 px-3.5 py-3 active:bg-white/20"
        >
          <View className="h-11 w-11 items-center justify-center rounded-xl bg-white/10">
            <AppSymbol name="play.fill" size={18} tintColor="white" />
          </View>
          <View className="min-w-0 flex-1">
            <AppText numberOfLines={1} className="font-medium text-white">
              {item.fileName}
            </AppText>
            <AppText className="text-xs text-white/60">
              {`${formatBytes(item.sizeBytes)}${item.durationMs > 0 ? ` · ${formatTakeDuration(item.durationMs)}` : ""} · ${item.folder}`}
            </AppText>
          </View>
          <AppSymbol name="checkmark.shield" size={18} tintColor="#22c55e" />
        </Pressable>
      )}
    />
  );
}

function VaultVideoPlayer({
  item,
  onClose,
}: {
  readonly item: VaultRow;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const player = useVideoPlayer(item.streamUrl, (instance) => {
    instance.play();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back closes the vault player before leaving the gallery
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);

  return (
    <View className="flex-1 bg-black">
      <View
        className="flex-row items-center gap-2 px-3 pb-2"
        style={{ paddingTop: insets.top + 8 }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back`}
          onPress={onClose}
          className="h-10 w-10 items-center justify-center rounded-full active:bg-white/10"
        >
          <AppSymbol name="chevron.left" size={20} tintColor="white" />
        </Pressable>
        <AppText numberOfLines={1} className="flex-1 font-semibold text-white">
          {item.fileName}
        </AppText>
      </View>
      <VideoView player={player} style={{ flex: 1 }} contentFit="contain" nativeControls />
    </View>
  );
}
