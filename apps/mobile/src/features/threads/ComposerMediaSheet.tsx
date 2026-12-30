import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ActivityIndicator, AppState, Linking, Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import {
  composerMediaAccess,
  type ComposerMediaItem,
  type MediaAccess,
} from "../../native/composerMedia";
import { ComposerMediaGrid } from "./ComposerMediaGrid";

export function ComposerMediaSheet(props: {
  readonly actions: readonly { id: string; title: string; image: AppSymbolName }[];
  readonly includeVideos: boolean;
  readonly existingCount: number;
  readonly onClose: () => void;
  readonly onAction: (id: string) => void;
  readonly onAttach: (assets: readonly ComposerMediaItem[]) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const nextAction = useRef<string | null>(null);
  const [selected, setSelected] = useState<ComposerMediaItem[]>([]);
  const [access, setAccess] = useState<MediaAccess | null>(null);
  const { includeVideos } = props;
  const limit = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - props.existingCount;
  const checking = useRef(false);
  const checkAccess = async (request: boolean) => {
    if (checking.current) return;
    checking.current = true;
    const result = await composerMediaAccess(includeVideos, request).catch(
      () => "blocked" as const,
    );
    checking.current = false;
    setAccess(result);
    if (result !== "full") setSelected([]);
  };
  const refreshAccess = useEffectEvent(() => void checkAccess(false));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android can revoke or change access while the app is backgrounded.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refreshAccess();
      else if (state === "background") setAccess(null);
    });
    return () => subscription.remove();
  }, []);

  const toggle = (item: ComposerMediaItem) => {
    setSelected((items) => {
      if (items.some(({ id }) => id === item.id)) return items.filter(({ id }) => id !== item.id);
      return items.length < limit ? [...items, item] : items;
    });
  };
  const finish = (id: string) => {
    if (nextAction.current !== null) return;
    nextAction.current = id;
    setOpen(false);
  };
  const count = selected.length;
  return (
    <Sheet
      title={gt`Add attachment`}
      onShown={() => void checkAccess(false)}
      fullHeight
      open={open}
      onClose={() => {
        const id = nextAction.current;
        nextAction.current = null;
        props.onClose();
        if (id === "attach") props.onAttach(selected);
        else if (id !== null) props.onAction(id);
      }}
      confirm={{
        label: count ? gt`Attach (${{ count }})` : gt`Attach`,
        disabled: count === 0 || count > limit || access === null,
        onPress: () => finish("attach"),
      }}
    >
      <View className="flex-row items-start justify-evenly gap-1 px-2 py-2">
        {props.actions.map(({ id, image, title }) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={title}
            disabled={count > 0}
            className="flex-1 items-center gap-1 active:opacity-60 disabled:opacity-40"
            onPress={() => finish(id)}
          >
            <View className="size-11 items-center justify-center rounded-full bg-subtle">
              <SymbolView name={image} size={21} tintColorClassName="accent-icon" />
            </View>
            <AppText textRole="caption" className="text-center text-foreground">
              {title}
            </AppText>
          </Pressable>
        ))}
      </View>
      {limit <= 0 ? (
        <AppText className="p-6 text-center text-foreground-muted">
          {gt`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`}
        </AppText>
      ) : access === null ? (
        <ActivityIndicator className="flex-1" />
      ) : access === "full" || access === "limited" ? (
        <>
          {access === "limited" ? (
            <Button
              label={gt`Manage media access`}
              tone="text"
              onPress={() => {
                setAccess(null);
                void checkAccess(true);
              }}
            />
          ) : null}
          <ComposerMediaGrid
            includeVideos={includeVideos}
            selected={selected}
            limit={limit}
            onToggle={toggle}
          />
        </>
      ) : (
        <View className="flex-1 items-center justify-center gap-4 px-8">
          <SymbolView name="photo" size={38} tintColorClassName="accent-icon-muted" />
          <AppText
            textRole="headline"
            className="text-center text-foreground"
          >{gt`See recent photos here`}</AppText>
          <AppText className="text-center text-foreground-muted">
            {gt`Allow access to browse screenshots and other media here. Only items you attach go into your draft.`}
          </AppText>
          <Button
            label={access === "blocked" ? gt`Open Settings` : gt`Allow access`}
            tone="primary"
            onPress={() =>
              access === "blocked" ? void Linking.openSettings() : void checkAccess(true)
            }
          />
          <Button label={gt`Use system picker`} tone="text" onPress={() => finish("photos")} />
        </View>
      )}
    </Sheet>
  );
}
