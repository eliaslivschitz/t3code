import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View, type ViewInstance } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useHardwareBack } from "../../lib/backHandler";
import {
  deriveMenuHorizontalPlacement,
  deriveMenuVerticalPlacement,
} from "../../lib/menu-placement";
import type { ModelOption } from "../../lib/modelOptions";
import type { ModelRowAnchor } from "./ThreadSettingsRows.shared";

const MARGIN = 12;
const ANCHOR_GAP = 4;
const POPOVER_WIDTH = 288;
const MIN_POPOVER_HEIGHT = 96;

/**
 * Drawn inside the picker rather than through `OverlayPortal`: the picker is a native sheet on
 * iOS, and the portal host sits in the window beneath it.
 */
export function ModelInfoPopover(props: {
  readonly option: ModelOption;
  readonly anchor: ModelRowAnchor;
  readonly note: string | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const overlayRef = useRef<ViewInstance>(null);
  const [overlay, setOverlay] = useState<ModelRowAnchor | null>(null);
  useHardwareBack(true, () => {
    props.onClose();
    return true;
  });

  const placement =
    overlay === null
      ? null
      : {
          horizontal: deriveMenuHorizontalPlacement({
            anchorX: props.anchor.x - overlay.x,
            anchorWidth: props.anchor.width,
            overlayWidth: overlay.width,
            desiredWidth: POPOVER_WIDTH,
            margin: MARGIN,
            hinge: null,
          }),
          vertical: deriveMenuVerticalPlacement({
            anchorY: props.anchor.y - overlay.y,
            anchorHeight: props.anchor.height,
            overlayHeight: overlay.height,
            keyboardInset: 0,
            gap: ANCHOR_GAP,
            margin: MARGIN,
            minHeight: MIN_POPOVER_HEIGHT,
          }),
        };

  return (
    <View
      ref={overlayRef}
      collapsable={false}
      className="absolute inset-0"
      onLayout={() =>
        overlayRef.current?.measureInWindow((x, y, width, height) =>
          setOverlay({ x, y, width, height }),
        )
      }
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Close`}
        className="absolute inset-0"
        onPress={props.onClose}
      />
      {placement === null ? null : (
        <GlassSurface
          accessibilityViewIsModal
          onAccessibilityEscape={props.onClose}
          style={{
            position: "absolute",
            left: placement.horizontal.left,
            width: placement.horizontal.width,
            ...("top" in placement.vertical
              ? { top: placement.vertical.top }
              : { bottom: placement.vertical.bottom }),
          }}
        >
          <ScrollView
            bounces={false}
            contentContainerClassName="gap-1.5 px-4 py-3"
            showsVerticalScrollIndicator={false}
            style={{ maxHeight: placement.vertical.maxHeight }}
          >
            <View className="flex-row items-center gap-1.5">
              <SymbolView
                name="wand.and.stars"
                size={13}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
              <Text className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-muted">
                {gt`Magic Composer`}
              </Text>
            </View>
            <Text className="text-sm font-t3-medium text-foreground" numberOfLines={2}>
              {props.option.label}
            </Text>
            <Text className="text-sm leading-5 text-foreground-secondary">
              {props.note ??
                gt`Magic Composer has no recommendation for this model. Add one in Settings > Magic Composer.`}
            </Text>
          </ScrollView>
        </GlassSurface>
      )}
    </View>
  );
}
