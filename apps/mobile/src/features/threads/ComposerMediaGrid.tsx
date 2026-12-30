import { LegendList } from "@legendapp/list/react-native";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import {
  listComposerMedia,
  type ComposerMediaFilter,
  type ComposerMediaItem,
} from "../../native/composerMedia";

const PAGE_SIZE = 60;
const MIN_COLUMNS = 3;
const TARGET_TILE_WIDTH = 120;

type GridProps = {
  readonly includeVideos: boolean;
  readonly selected: readonly ComposerMediaItem[];
  readonly limit: number;
  readonly onToggle: (item: ComposerMediaItem) => void;
};

/** The device's recent media, to pick attachments. Mount only once media access is granted. */
export function ComposerMediaGrid(props: GridProps) {
  const gt = useGT();
  const [chosenFilter, setFilter] = useState<ComposerMediaFilter>("all");
  const filter = chosenFilter === "videos" && !props.includeVideos ? "all" : chosenFilter;
  const filters: { readonly value: ComposerMediaFilter; readonly label: string }[] = [
    { value: "all", label: gt({ context: "filter, the newest photos and videos" })`Recents` },
    { value: "screenshots", label: gt`Screenshots` },
    { value: "camera", label: gt({ context: "filter, pictures taken with the camera" })`Camera` },
    { value: "whatsapp", label: "WhatsApp" },
    ...(props.includeVideos ? [{ value: "videos" as const, label: gt`Videos` }] : []),
  ];

  return (
    <View className="flex-1">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="grow-0"
        contentContainerClassName="gap-2 px-3 py-2"
      >
        {filters.map(({ value, label }) => (
          <Chip
            key={value}
            label={label}
            selected={filter === value}
            onPress={() => setFilter(value)}
          />
        ))}
      </ScrollView>
      {/* A fresh list per query, so a late page of the old one has nowhere to land. */}
      <MediaList key={`${filter}:${props.includeVideos}`} {...props} filter={filter} />
    </View>
  );
}

function MediaList(props: GridProps & { readonly filter: ComposerMediaFilter }) {
  const gt = useGT();
  const { filter, includeVideos } = props;
  const [items, setItems] = useState<readonly ComposerMediaItem[]>([]);
  const [status, setStatus] = useState<"loading" | "idle" | "failed" | "done">("loading");
  const [width, setWidth] = useState(0);
  const cursor = useRef<string | null>(null);
  const busy = useRef(false);
  const finished = useRef(false);

  const load = useCallback(async () => {
    if (busy.current || finished.current) return;
    busy.current = true;
    setStatus("loading");
    const page = await listComposerMedia(filter, includeVideos, cursor.current).catch(() => null);
    busy.current = false;
    if (page === null) {
      setStatus("failed");
      return;
    }
    // MediaStore returns unique IDs strictly below the previous page's last ID.
    cursor.current = page.at(-1)?.id ?? null;
    finished.current = page.length < PAGE_SIZE;
    setItems((current) => [...current, ...page]);
    setStatus(finished.current ? "done" : "idle");
  }, [filter, includeVideos]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the device media store, a native module
  useEffect(() => {
    void load();
  }, [load]);

  const columns = Math.max(MIN_COLUMNS, Math.floor(width / TARGET_TILE_WIDTH));
  const full = props.selected.length >= props.limit;
  const retry = () => void load();

  return (
    <View className="flex-1" onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      {width === 0 ? null : (
        <LegendList
          renderScrollComponent={NativeScrollView}
          // The list cannot change its column count in place.
          key={columns}
          data={items}
          numColumns={columns}
          extraData={`${columns}:${width}:${full}:${props.selected.map(({ id }) => id).join()}`}
          keyExtractor={(item) => item.id}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          recycleItems
          estimatedItemSize={width / columns}
          onEndReachedThreshold={1}
          onEndReached={() => {
            // After a failure only the retry button asks again.
            if (status !== "failed") void load();
          }}
          renderItem={({ item, index }) => {
            const order = props.selected.findIndex(({ id }) => id === item.id);
            return (
              <MediaTile
                item={item}
                position={index + 1}
                size={width / columns}
                order={order === -1 ? null : order + 1}
                disabled={order === -1 && full}
                onToggle={props.onToggle}
              />
            );
          }}
          ListEmptyComponent={
            status === "done" || status === "idle" ? (
              <EmptyState
                variant="plain"
                title={gt`Nothing here`}
                detail={gt`No accessible media matches this filter.`}
              />
            ) : undefined
          }
          ListFooterComponent={
            status === "loading" ? (
              <View className="items-center py-6">
                <ActivityIndicator accessibilityLabel={gt`Loading media`} />
              </View>
            ) : status === "failed" ? (
              <View className="items-center gap-3 px-8 py-6">
                <AppText textRole="footnote" className="text-center text-foreground-muted">
                  {gt`Media could not be loaded.`}
                </AppText>
                <Button label={gt({ context: "verb, loads again" })`Retry`} onPress={retry} />
              </View>
            ) : undefined
          }
        />
      )}
    </View>
  );
}

function MediaTile(props: {
  readonly item: ComposerMediaItem;
  readonly position: number;
  readonly size: number;
  readonly order: number | null;
  readonly disabled: boolean;
  readonly onToggle: (item: ComposerMediaItem) => void;
}) {
  const gt = useGT();
  const { item, order } = props;
  const video = item.type === "video";
  const seconds = Math.round((item.duration ?? 0) / 1000);
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const name = item.fileName ?? String(props.position);

  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={video ? gt`Video ${{ name }}, ${{ duration }}` : gt`Photo ${{ name }}`}
      accessibilityState={{ checked: order !== null, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={() => props.onToggle(item)}
      className={props.disabled ? "p-px opacity-45" : "p-px active:opacity-70"}
      style={{ width: props.size, height: props.size }}
    >
      <View className="flex-1 overflow-hidden bg-subtle">
        {/* Decodes at the tile's size, not the original's. */}
        <Image
          source={{ uri: item.uri }}
          recyclingKey={item.id}
          contentFit="cover"
          cachePolicy="memory"
          style={{ width: "100%", height: "100%" }}
        />
        {video ? (
          <View className="absolute bottom-1 left-1 flex-row items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5">
            <SymbolView name="play.fill" size={9} tintColorClassName="accent-white" />
            <AppText textRole="caption" className="text-white">
              {duration}
            </AppText>
          </View>
        ) : null}
        {order === null ? null : (
          <View className="absolute inset-0 border-2 border-primary bg-black/20" />
        )}
        <View
          className={
            order === null
              ? "absolute right-1.5 top-1.5 size-6 rounded-full border-2 border-white bg-black/30"
              : "absolute right-1.5 top-1.5 h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1"
          }
        >
          {order === null ? null : (
            <AppText textRole="caption" className="font-t3-bold text-primary-foreground">
              {order}
            </AppText>
          )}
        </View>
      </View>
    </Pressable>
  );
}
