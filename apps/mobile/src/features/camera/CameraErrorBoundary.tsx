import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import {
  RenderErrorBoundary,
  RenderFailureView,
  type RenderFailureProps,
} from "../../components/RenderErrorBoundary";
import { captureCameraError } from "./cameraErrorCapture";
import { CameraSheet, type CameraDock } from "./CameraSheet";

/**
 * Reports a crash to the camera's agent. With `dock`, only that panel is replaced and the
 * viewfinder and a running take go on.
 */
export function CameraErrorBoundary(props: {
  readonly dock?: CameraDock;
  readonly onExit: () => void;
  readonly children: ReactNode;
}) {
  return (
    <RenderErrorBoundary
      onError={(error) => captureCameraError("render", error)}
      renderFallback={(failure) => (
        <CameraFailure {...failure} dock={props.dock} onExit={props.onExit} />
      )}
    >
      {props.children}
    </RenderErrorBoundary>
  );
}

function CameraFailure(
  props: RenderFailureProps & {
    readonly dock: CameraDock | undefined;
    readonly onExit: () => void;
  },
) {
  const gt = useGT();
  if (!props.dock) {
    return (
      <View className="absolute inset-0">
        <RenderFailureView {...props} exit={{ label: gt`Close`, onPress: props.onExit }} />
      </View>
    );
  }
  return (
    <CameraSheet
      title={gt`This panel stopped working`}
      closeLabel={gt`Close`}
      dock={props.dock}
      onClose={props.onExit}
    >
      <AppText selectable className="text-sm text-white/70" numberOfLines={4}>
        {props.details}
      </AppText>
      <Pressable
        accessibilityRole="button"
        onPress={props.retry}
        className="mt-3 h-11 items-center justify-center rounded-xl bg-white active:opacity-80"
      >
        <AppText className="font-semibold text-black">{gt`Try again`}</AppText>
      </Pressable>
    </CameraSheet>
  );
}
