import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { supportsComposerMedia } from "../../native/composerMedia";
import { useComposerCamera } from "./ComposerCamera";
import { ComposerMediaSheet } from "./ComposerMediaSheet";
import { useLiveItemControls } from "../voice-input/useLiveItemControls";

const MEDIA_MENU_ACTIONS = [
  { id: "camera", title: msg("Take Photo"), image: "camera" },
  { id: "photos", title: msg("Photo Library"), image: "photo" },
] as const;
const FILES_MENU_ACTION = { id: "files", title: msg("Choose Files"), image: "folder" } as const;
const SECRET_MENU_ACTION = { id: "secret", title: msg("Add Secret"), image: "lock" } as const;
const PROMPTS_MENU_ACTION = {
  id: "prompts",
  title: msg("Prompts"),
  image: "text.alignleft",
} as const;

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly liveComposer?: boolean;
  readonly pill?: boolean;
  readonly existingCount: number;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  /** Present when the environment can keep a key out of chat. */
  readonly onAddSecret?: () => void;
  /** Present when the message can take a saved prompt. */
  readonly onOpenPrompts?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const { camera, captureMedia } = useComposerCamera();
  const [browsing, setBrowsing] = useState(false);
  const openSheet = () => {
    void KeyboardController.dismiss();
    setBrowsing(true);
  };
  const press = supportsComposerMedia && !props.disabled ? { onPress: openSheet } : {};
  const label = props.pill ? gt`Add image` : gt`Add attachment`;
  const button = props.pill ? (
    <ControlPill disabled={props.disabled} accessibilityLabel={label} icon="plus" {...press} />
  ) : (
    <Pressable
      {...press}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  const actions = [
    ...MEDIA_MENU_ACTIONS,
    ...(props.supportsFiles && props.onPickFiles ? [FILES_MENU_ACTION] : []),
    ...(props.onAddSecret ? [SECRET_MENU_ACTION] : []),
    ...(props.onOpenPrompts ? [PROMPTS_MENU_ACTION] : []),
  ].map((action) => ({
    ...action,
    title: m(
      action.id === "camera" && props.supportsFiles ? msg("Take Photo or Video") : action.title,
    ),
  }));

  const choose = (id: string) => {
    if (id === "camera") void props.onPickMedia({ captureMedia });
    else if (id === "photos") void props.onPickMedia("library");
    else if (id === "files") void props.onPickFiles?.();
    else if (id === "secret") props.onAddSecret?.();
    else if (id === "prompts") props.onOpenPrompts?.();
  };
  useLiveItemControls(() =>
    props.disabled || browsing || !props.liveComposer
      ? []
      : actions.flatMap(({ id }) =>
          id
            ? [
                {
                  action: "open_" + id + "_picker",
                  target: "composer",
                  label,
                  press: () =>
                    id === "photos" && supportsComposerMedia ? openSheet() : choose(id),
                },
              ]
            : [],
        ),
  );
  return (
    <>
      {camera}
      {browsing && !props.disabled ? (
        <ComposerMediaSheet
          actions={actions}
          includeVideos={props.supportsFiles === true}
          existingCount={props.existingCount}
          onClose={() => setBrowsing(false)}
          onAction={choose}
          onAttach={(assets) => void props.onPickMedia({ assets })}
        />
      ) : null}
      {props.disabled || supportsComposerMedia ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions}
          onPressAction={({ nativeEvent }) => choose(nativeEvent.event)}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
