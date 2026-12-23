import { useGT } from "gt-react-native";
import { Fragment, use, useRef, useState } from "react";
import {
  I18nManager,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ViewInstance,
} from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { GlassSurface } from "../../../components/ui/GlassSurface";
import { OverlayPortal } from "../../../components/ui/OverlayPortal";
import { MOBILE_SHAPE } from "../../../lib/designTokens";
import { WindowHingeContext } from "../../../native/window-hinge-context";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { useProjectsPaneBesideList } from "../adaptive-workspace-context";
import {
  buildWorkspaceAppEntries,
  deriveWorkspaceAppsMenuPlacement,
  type WorkspaceAppId,
  type WorkspaceAppsMenuAnchor,
} from "./workspace-apps-menu";
import { WorkspaceAppsMenuPointerView } from "./WorkspaceAppsMenuPointer";
import type { WorkspaceTab } from "./workspace-tabs-state";

const SCREEN_MARGIN = 12;
const MENU_WIDTH = 220;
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
  const { themeVariables: colors } = useAppearancePreferences();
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
      sound: gt`Studio`,
      beads: gt`Beads`,
      usage: gt`Usage limits`,
      settings: gt`Settings`,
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
      : deriveWorkspaceAppsMenuPlacement({
          anchor: local,
          mode: props.anchor.mode,
          overlayWidth: overlay.width,
          overlayHeight: overlay.height,
          desiredWidth: MENU_WIDTH,
          margin: SCREEN_MARGIN,
          cornerRadius: MOBILE_SHAPE.glass,
          minHeight: MIN_MENU_HEIGHT,
          isRTL: I18nManager.isRTL,
          hinge: windowHinge && { x: windowHinge.x - overlay.x, width: windowHinge.width },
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
        {placement === null ? null : (
          <View
            accessibilityViewIsModal
            onAccessibilityEscape={props.onClose}
            style={{
              position: "absolute",
              left: placement.left,
              width: placement.width,
              ...("bottom" in placement.vertical
                ? { bottom: placement.vertical.bottom }
                : { top: placement.vertical.top }),
            }}
          >
            <GlassSurface className="p-1.5">
              <ScrollView
                bounces={false}
                showsVerticalScrollIndicator={false}
                style={{ maxHeight: placement.vertical.maxHeight }}
              >
                {entries.map((entry, index) => (
                  <Fragment key={entry.id}>
                    {entry.id === "settings" && index > 0 ? (
                      <View
                        style={{
                          height: StyleSheet.hairlineWidth,
                          backgroundColor: colors["--color-separator"],
                          marginVertical: 4,
                          marginHorizontal: 10,
                        }}
                      />
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: entry.selected }}
                      className="min-h-11 flex-row items-center gap-3 rounded-xl px-3 active:bg-secondary"
                      style={
                        entry.selected
                          ? { backgroundColor: colors["--color-secondary"] }
                          : undefined
                      }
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
                  </Fragment>
                ))}
              </ScrollView>
            </GlassSurface>
            <WorkspaceAppsMenuPointerView
              pointer={placement.pointer}
              fillColor={colors["--color-glass-fallback"]}
              borderColor={colors["--color-border"]}
            />
          </View>
        )}
      </View>
    </OverlayPortal>
  );
}

export function WorkspaceAppsMenu(props: WorkspaceAppsMenuProps) {
  if (props.anchor === null) return null;
  return <WorkspaceAppsMenuPortal {...props} anchor={props.anchor} />;
}
