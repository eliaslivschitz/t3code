import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, View } from "react-native";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { CAMERA_COLORS, CameraPill } from "./CameraControls";
import { AI_ZOOM, type CameraAiShots } from "./useCameraAiShot";

const TABULAR = { fontVariant: ["tabular-nums"] } as const;

/**
 * Lies where the viewfinder is and shows what a model made; holding it shows the still it was made
 * from. While a painting has nothing to show yet, the live picture stays in view.
 */
export function CameraAiShotView(props: {
  readonly shots: CameraAiShots;
  /** Where the picture is, from the edges of the window. */
  readonly picture: { readonly left: number; readonly right: number; readonly bottom: number };
  /** Where the buttons go, clear of the shutter and the keyboard. */
  readonly buttons: { readonly left: number; readonly right: number; readonly bottom: number };
}) {
  const gt = useGT();
  const [comparing, setComparing] = useState(false);
  const { shot, close, save } = props.shots;
  const back = useEffectEvent(() => close());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back closes the result before it leaves the camera
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => subscription.remove();
  }, []);
  if (!shot) return null;
  const { result, still } = shot;
  const percent = Math.round(shot.progress * 100);
  return (
    <>
      {still || result ? (
        <Pressable
          accessibilityRole="image"
          accessibilityLabel={
            still && result
              ? gt`The result. Hold to see the camera's own picture`
              : result
                ? gt`The result`
                : gt`Still`
          }
          disabled={!still || !result}
          onPressIn={() => setComparing(true)}
          onPressOut={() => setComparing(false)}
          className="absolute top-0 bg-black"
          style={props.picture}
        >
          {still ? (
            <Image source={{ uri: still }} contentFit="contain" style={StyleSheet.absoluteFill} />
          ) : null}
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
                : shot.kind === "zoom"
                  ? gt`Redrawing the middle ×${{ zoom: AI_ZOOM }}… ${{ percent }}%`
                  : gt`Painting… ${{ percent }}%`}
            </AppText>
            {result && still ? (
              <AppText className="text-xs text-white/60">
                {comparing
                  ? gt`This is the camera's own picture`
                  : gt`Hold the picture to compare it with the camera's own`}
              </AppText>
            ) : null}
          </View>
        </View>
        <View pointerEvents="box-none" className="flex-row gap-2">
          {result ? (
            <CameraPill
              label={shot.saved ? gt`Saved to the gallery` : gt`Save to the gallery`}
              disabled={shot.saved}
              onPress={save}
            >
              <AppSymbol
                name={shot.saved ? "checkmark" : "tray.and.arrow.down"}
                size={15}
                tintColor="white"
              />
              <AppText className="font-semibold text-white">
                {shot.saved ? gt`Saved` : gt`Save`}
              </AppText>
            </CameraPill>
          ) : null}
          <CameraPill label={gt`Back to the live picture`} onPress={close}>
            <AppSymbol name="xmark" size={14} tintColor="white" />
            <AppText className="font-semibold text-white">
              {result ? gt`Live picture` : gt`Cancel`}
            </AppText>
          </CameraPill>
        </View>
      </View>
    </>
  );
}
