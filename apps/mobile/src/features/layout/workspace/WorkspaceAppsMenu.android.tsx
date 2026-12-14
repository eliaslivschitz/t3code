import { useGT } from "gt-react-native";
import { use, useRef, useState } from "react";
import { I18nManager, Pressable, View, type ViewInstance } from "react-native";

import { MenuPopup } from "../../../components/ui/MenuPopup";
import { OverlayPortal } from "../../../components/ui/OverlayPortal";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { WindowHingeContext } from "../../../native/window-hinge-context";
import { useProjectsPaneBesideList } from "../adaptive-workspace-context";
import {
  buildWorkspaceAppMenuActions,
  deriveWorkspaceAppsMenuHorizontalPlacement,
  isWorkspaceAppId,
  type WorkspaceAppId,
  type WorkspaceAppsMenuAnchor,
} from "./workspace-apps-menu";
import type { WorkspaceTab } from "./workspace-tabs-state";
import { nativeCamera } from "../../camera/nativeCamera";

const SCREEN_MARGIN = 12;
const ANCHOR_GAP = 6;
const MENU_WIDTH = 216;
const MENU_CORNER_RADIUS = 16;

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
  const { scale } = useAndroidControlSizing();
  const windowHinge = use(WindowHingeContext);
  const projectsBesideList = useProjectsPaneBesideList();
  const overlayRef = useRef<ViewInstance>(null);
  const [overlay, setOverlay] = useState<OverlayFrame | null>(null);

  const measureOverlay = () => {
    overlayRef.current?.measureInWindow((x, y, width, height) => {
      setOverlay({ x, y, width, height });
    });
  };

  const actions = buildWorkspaceAppMenuActions({
    labels: {
      projects: projectsBesideList ? undefined : gt`Projects`,
      beads: gt`Beads`,
      usage: gt`Usage limits`,
      camera: nativeCamera ? gt`Camera` : undefined,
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
  const placement =
    local === null || overlay === null
      ? null
      : deriveWorkspaceAppsMenuHorizontalPlacement({
          anchorX: local.x,
          anchorWidth: local.width,
          mode: props.anchor.mode,
          overlayWidth: overlay.width,
          desiredWidth: Math.round(MENU_WIDTH * scale),
          margin: SCREEN_MARGIN,
          isRTL: I18nManager.isRTL,
          hinge: windowHinge && { x: windowHinge.x - overlay.x, width: windowHinge.width },
        });
  const popupAnchor =
    local === null || placement === null
      ? null
      : props.anchor.mode === "rail"
        ? { x: placement.left, y: local.y, width: placement.width, height: 1 }
        : {
            x: placement.left,
            y: Math.max(0, local.y - ANCHOR_GAP),
            width: placement.width,
            height: local.height + ANCHOR_GAP,
          };

  return (
    <OverlayPortal>
      <View
        ref={overlayRef}
        collapsable={false}
        className="absolute inset-0"
        onLayout={measureOverlay}
      >
        <Pressable accessible={false} className="absolute inset-0" onPress={props.onClose} />
        {popupAnchor === null || placement === null ? null : (
          <MenuPopup
            anchor={popupAnchor}
            menuWidth={placement.width}
            actions={actions}
            parent={null}
            cornerRadius={MENU_CORNER_RADIUS}
            onPress={(action) => {
              props.onClose();
              if (action.id !== undefined && isWorkspaceAppId(action.id)) {
                props.onSelect(action.id);
              }
            }}
            onBack={() => {}}
            onClose={props.onClose}
          />
        )}
      </View>
    </OverlayPortal>
  );
}

export function WorkspaceAppsMenu(props: WorkspaceAppsMenuProps) {
  if (props.anchor === null) return null;
  return <WorkspaceAppsMenuPortal {...props} anchor={props.anchor} />;
}
