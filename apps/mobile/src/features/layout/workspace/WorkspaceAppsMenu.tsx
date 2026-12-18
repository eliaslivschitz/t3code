import { useGT } from "gt-react-native";
import { use, useRef, useState } from "react";
import { I18nManager, Pressable, View, type ViewInstance } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { GlassSurface } from "../../../components/ui/GlassSurface";
import { OverlayPortal } from "../../../components/ui/OverlayPortal";
import { deriveMenuVerticalPlacement } from "../../../lib/menu-placement";
import { WindowHingeContext } from "../../../native/window-hinge-context";
import { useProjectsPaneBesideList } from "../adaptive-workspace-context";
import {
  buildWorkspaceAppEntries,
  deriveWorkspaceAppsMenuHorizontalPlacement,
  type WorkspaceAppId,
  type WorkspaceAppsMenuAnchor,
} from "./workspace-apps-menu";
import type { WorkspaceTab } from "./workspace-tabs-state";

const SCREEN_MARGIN = 12;
const ANCHOR_GAP = 8;
const MENU_WIDTH = 216;
const MIN_MENU_HEIGHT = 144;

export interface WorkspaceAppsMenuProps {
  readonly anchor: WorkspaceAppsMenuAnchor | null;
  readonly selectedTab: WorkspaceTab;
  readonly settingsOpen: boolean;
  readonly onSelect: (app: WorkspaceAppId) => void;
  readonly onClose: () => void;
}

interface OverlayFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function WorkspaceAppsMenuPortal(
  props: Omit<WorkspaceAppsMenuProps, "anchor"> & { readonly anchor: WorkspaceAppsMenuAnchor },
) {
  const gt = useGT();
  const windowHinge = use(WindowHingeContext);
  const projectsBesideList = useProjectsPaneBesideList();
  const overlayRef = useRef<ViewInstance>(null);
  const [overlay, setOverlay] = useState<OverlayFrame | null>(null);

  const measureOverlay = () => {
    overlayRef.current?.measureInWindow((x, y, width, height) => {
      setOverlay({ x, y, width, height });
    });
  };

  const entries = buildWorkspaceAppEntries({
    labels: {
      projects: projectsBesideList ? undefined : gt`Projects`,
      beads: gt`Beads`,
      usage: gt`Usage limits`,
    },
    selectedTab: props.selectedTab,
    settingsOpen: props.settingsOpen,
  });

  const local =
    overlay === null
      ? null
      : {
          x: props.anchor.rect.x - overlay.x,
          y: props.anchor.rect.y - overlay.y,
          width: props.anchor.rect.width,
          height: props.anchor.rect.height,
        };
  const horizontal =
    local === null || overlay === null
      ? null
      : deriveWorkspaceAppsMenuHorizontalPlacement({
          anchorX: local.x,
          anchorWidth: local.width,
          mode: props.anchor.mode,
          overlayWidth: overlay.width,
          desiredWidth: MENU_WIDTH,
          margin: SCREEN_MARGIN,
          isRTL: I18nManager.isRTL,
          hinge: windowHinge && { x: windowHinge.x - overlay.x, width: windowHinge.width },
        });
  const vertical =
    local === null || overlay === null
      ? null
      : deriveMenuVerticalPlacement({
          anchorY: local.y,
          anchorHeight: local.height,
          overlayHeight: overlay.height,
          keyboardInset: 0,
          gap: ANCHOR_GAP,
          margin: SCREEN_MARGIN,
          minHeight: MIN_MENU_HEIGHT,
        });

  return (
    <OverlayPortal>
      <View
        ref={overlayRef}
        collapsable={false}
        className="absolute inset-0"
        onLayout={measureOverlay}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close`}
          className="absolute inset-0"
          onPress={props.onClose}
        />
        {horizontal === null || vertical === null ? null : (
          <GlassSurface
            accessibilityViewIsModal
            className="p-1.5"
            style={{
              position: "absolute",
              left: horizontal.left,
              width: horizontal.width,
              ...vertical,
            }}
          >
            {entries.map((entry) => (
              <Pressable
                key={entry.id}
                accessibilityRole="button"
                accessibilityState={{ selected: entry.selected }}
                className="min-h-11 flex-row items-center gap-3 rounded-xl px-3 active:bg-secondary"
                onPress={() => {
                  props.onClose();
                  props.onSelect(entry.id);
                }}
              >
                <SymbolView
                  name={entry.icon}
                  size={18}
                  tintColorClassName="accent-foreground"
                  type="monochrome"
                />
                <AppText className="flex-1 text-base text-foreground" numberOfLines={1}>
                  {entry.title}
                </AppText>
                {entry.selected ? (
                  <SymbolView
                    name="checkmark"
                    size={16}
                    tintColorClassName="accent-foreground"
                    type="monochrome"
                  />
                ) : null}
              </Pressable>
            ))}
          </GlassSurface>
        )}
      </View>
    </OverlayPortal>
  );
}

export function WorkspaceAppsMenu(props: WorkspaceAppsMenuProps) {
  if (props.anchor === null) return null;
  return <WorkspaceAppsMenuPortal {...props} anchor={props.anchor} />;
}
