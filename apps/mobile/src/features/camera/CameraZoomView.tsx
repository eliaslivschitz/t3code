import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useHardwareBack } from "../../lib/backHandler";
import { CAMERA_COLORS, CameraPill } from "./CameraControls";
import { AI_ZOOM, type useCameraZoom } from "./useCameraZoom";

const TABULAR = { fontVariant: ["tabular-nums"] } as const;

/** Lies where the viewfinder is. Holding the result shows the camera's own picture. */
export function CameraZoomView(props: {
  readonly zoom: ReturnType<typeof useCameraZoom>;
  /** Where the picture is, from the edges of the window. */
  readonly picture: { readonly left: number; readonly right: number; readonly bottom: number };
  /** Where the buttons go, clear of the shutter and the keyboard; null while a panel needs the room. */
  readonly buttons: {
    readonly left: number;
    readonly right: number;
    readonly bottom: number;
  } | null;
}) {
  const gt = useGT();
  const [comparing, setComparing] = useState(false);
  const { shot, close, save } = props.zoom;
  useHardwareBack(true, () => {
    close();
    return true;
  });
  if (!shot) return null;
  const { result, still } = shot;
  return (
    <>
      {still ? (
        <Pressable
          accessibilityRole="image"
          accessibilityLabel={
            result ? gt`The result. Hold to see the camera's own picture` : gt`Still`
          }
          disabled={!result}
          onPressIn={() => setComparing(true)}
          onPressOut={() => setComparing(false)}
          className="absolute top-0 bg-black"
          style={props.picture}
        >
          <Image source={{ uri: still }} contentFit="contain" style={StyleSheet.absoluteFill} />
          {result ? (
            <View
              className="absolute inset-0 bg-black"
              style={{ opacity: comparing ? 0 : 1 }}
              pointerEvents="none"
            >
              <Image
                source={{ uri: result.uri }}
                contentFit="contain"
                style={StyleSheet.absoluteFill}
              />
            </View>
          ) : null}
        </Pressable>
      ) : null}
      {props.buttons ? (
        <View
          pointerEvents="box-none"
          className="absolute items-center gap-2 px-5"
          style={props.buttons}
        >
          <View
            pointerEvents="none"
            className="max-w-[460px] flex-row items-center gap-2.5 rounded-2xl px-3.5 py-2"
            style={{ backgroundColor: "rgba(12,14,18,0.82)" }}
          >
            {result ? null : <ActivityIndicator size={14} color={CAMERA_COLORS.active} />}
            <View className="shrink">
              <AppText className="text-xs text-white" numberOfLines={2} style={TABULAR}>
                {result
                  ? result.note
                  : gt`Redrawing the middle ×${{ zoom: AI_ZOOM }}… ${{ percent: Math.round(shot.progress * 100) }}%`}
              </AppText>
              {result ? (
                <AppText className="text-xs text-white/60">
                  {comparing
                    ? gt`This is the camera's own picture`
                    : gt`Hold the picture to compare it with the camera's own`}
                </AppText>
              ) : null}
            </View>
          </View>
          <View pointerEvents="box-none" className="flex-row flex-wrap justify-center gap-2">
            {result ? (
              <CameraPill
                label={shot.saved === "yes" ? gt`Saved to the gallery` : gt`Save to the gallery`}
                disabled={shot.saved !== "no"}
                onPress={save}
              >
                <AppSymbol
                  name={shot.saved === "yes" ? "checkmark" : "tray.and.arrow.down"}
                  size={15}
                  tintColor="white"
                />
                <AppText className="font-semibold text-white">
                  {shot.saved === "yes" ? gt`Saved` : gt`Save`}
                </AppText>
              </CameraPill>
            ) : null}
            <CameraPill
              label={result ? gt`Back to the live picture` : gt`Cancel the AI zoom`}
              onPress={close}
            >
              <AppSymbol name="xmark" size={14} tintColor="white" />
              <AppText className="font-semibold text-white">
                {result ? gt`Live picture` : gt`Cancel`}
              </AppText>
            </CameraPill>
          </View>
        </View>
      ) : null}
    </>
  );
}
