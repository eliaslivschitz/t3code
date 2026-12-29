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
import { OverlayPortal } from "../../../components/ui/OverlayPortal";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { useHardwareBack } from "../../../lib/backHandler";
import { isAndroidControlAvailable } from "../../../lib/native/android-control";
import { WindowHingeContext } from "../../../native/window-hinge-context";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import {
  buildWorkspaceAppEntries,
  deriveWorkspaceAppsMenuPlacement,
  type WorkspaceAppId,
  type WorkspaceAppsMenuAnchor,
} from "./workspace-apps-menu";
import { WorkspaceAppsMenuPointerView } from "./WorkspaceAppsMenuPointer";
import type { WorkspaceTab } from "./workspace-tabs-state";
import { nativeCamera } from "../../camera/nativeCamera";

const SCREEN_MARGIN = 12;
const MENU_WIDTH = 220;
const MENU_CORNER_RADIUS = 20;
const MENU_ELEVATION = 10;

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
  const { scale, iconSize, mediumIconSize, menuItemHeight } = useAndroidControlSizing();
  const { themeAppearance, themeVariables: colors } = useAppearancePreferences();
  const windowHinge = use(WindowHingeContext);
  const overlayRef = useRef<ViewInstance>(null);
  const [overlay, setOverlay] = useState<OverlayFrame | null>(null);

  useHardwareBack(true, () => {
    props.onClose();
    return true;
  });

  const measureOverlay = () => {
    overlayRef.current?.measureInWindow((x, y, width, height) => {
      setOverlay({ x, y, width, height });
    });
  };

  const entries = buildWorkspaceAppEntries({
    labels: {
      beads: gt`Beads`,
      camera: nativeCamera ? gt`Camera` : undefined,
      cameraTakes: nativeCamera ? gt`Video Gallery` : undefined,
      sound: gt`Studio`,
      webapps: isAndroidControlAvailable() ? gt`Web apps` : undefined,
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
          desiredWidth: Math.round(MENU_WIDTH * scale),
          margin: SCREEN_MARGIN,
          cornerRadius: MENU_CORNER_RADIUS,
          minHeight: Math.round(menuItemHeight * 2 + 12),
          isRTL: I18nManager.isRTL,
          hinge: windowHinge && { x: windowHinge.x - overlay.x, width: windowHinge.width },
        });

  const surfaceColor = colors["--color-card-alt"];
  const borderColor = colors["--color-border"];
  const rowPaddingX = Math.round(12 * scale);
  const rowPaddingY = Math.round(8 * scale);
  const rowGap = Math.round(12 * scale);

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
            <View
              style={{
                backgroundColor: surfaceColor,
                borderRadius: MENU_CORNER_RADIUS,
                borderWidth: 1,
                borderColor,
                elevation: MENU_ELEVATION,
                shadowColor: "#000000",
                shadowOpacity: themeAppearance === "dark" ? 0.36 : 0.14,
                shadowRadius: 18,
                shadowOffset: { width: 0, height: 8 },
              }}
            >
              <ScrollView
                bounces={false}
                showsVerticalScrollIndicator={false}
                style={{ maxHeight: placement.vertical.maxHeight }}
                contentContainerStyle={{ padding: 6 }}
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
                      android_ripple={{ color: colors["--color-row-hover"] }}
                      onPress={() => {
                        props.onClose();
                        props.onSelect(entry.id);
                      }}
                      style={({ pressed }) => ({
                        minHeight: menuItemHeight,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: rowGap,
                        paddingHorizontal: rowPaddingX,
                        paddingVertical: rowPaddingY,
                        borderRadius: 14,
                        overflow: "hidden",
                        backgroundColor: pressed
                          ? colors["--color-row-hover"]
                          : entry.selected
                            ? colors["--color-secondary"]
                            : "transparent",
                      })}
                    >
                      <SymbolView
                        name={entry.icon}
                        size={iconSize}
                        tintColor={
                          entry.selected
                            ? colors["--color-secondary-foreground"]
                            : colors["--color-foreground"]
                        }
                        type="monochrome"
                      />
                      <AppText
                        textRole="body"
                        numberOfLines={1}
                        style={{
                          flex: 1,
                          color: entry.selected
                            ? colors["--color-secondary-foreground"]
                            : colors["--color-foreground"],
                          fontWeight: entry.selected ? "600" : "400",
                        }}
                      >
                        {entry.title}
                      </AppText>
                      {entry.selected ? (
                        <SymbolView
                          name="checkmark"
                          size={mediumIconSize}
                          tintColor={colors["--color-primary-text"]}
                          type="monochrome"
                        />
                      ) : null}
                    </Pressable>
                  </Fragment>
                ))}
              </ScrollView>
            </View>
            <WorkspaceAppsMenuPointerView
              pointer={placement.pointer}
              fillColor={surfaceColor}
              borderColor={borderColor}
              elevation={MENU_ELEVATION}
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
