import { View, type ViewStyle } from "react-native";
import Svg, { Path } from "react-native-svg";

import { WORKSPACE_APPS_MENU_POINTER, type WorkspaceAppsMenuPointer } from "./workspace-apps-menu";

const { width: POINTER_SPAN, height: POINTER_DEPTH } = WORKSPACE_APPS_MENU_POINTER;
// Protrude by depth-1 so the 2px overlap covers the card's 1px border (centered at 1.5px).
const PROTRUDE = POINTER_DEPTH - 1;

const POINTER_SHAPES = {
  bottom: {
    width: POINTER_SPAN,
    height: POINTER_DEPTH + 1,
    fill: "M 0 0 L 18 0 L 18 2 L 10.6 8.8 Q 9 9.8 7.4 8.8 L 0 2 Z",
    stroke: "M 0 1.5 L 7.4 8.8 Q 9 9.8 10.6 8.8 L 18 1.5",
  },
  top: {
    width: POINTER_SPAN,
    height: POINTER_DEPTH + 1,
    fill: "M 0 10 L 18 10 L 18 8 L 10.6 1.2 Q 9 0.2 7.4 1.2 L 0 8 Z",
    stroke: "M 0 8.5 L 7.4 1.2 Q 9 0.2 10.6 1.2 L 18 8.5",
  },
  left: {
    width: POINTER_DEPTH + 1,
    height: POINTER_SPAN,
    fill: "M 10 0 L 10 18 L 8 18 L 1.2 10.6 Q 0.2 9 1.2 7.4 L 8 0 Z",
    stroke: "M 8.5 0 L 1.2 7.4 Q 0.2 9 1.2 10.6 L 8.5 18",
  },
  right: {
    width: POINTER_DEPTH + 1,
    height: POINTER_SPAN,
    fill: "M 0 0 L 0 18 L 2 18 L 8.8 10.6 Q 9.8 9 8.8 7.4 L 2 0 Z",
    stroke: "M 1.5 0 L 8.8 7.4 Q 9.8 9 8.8 10.6 L 1.5 18",
  },
} as const;

export function WorkspaceAppsMenuPointerView(props: {
  readonly pointer: WorkspaceAppsMenuPointer;
  readonly fillColor: string;
  readonly borderColor: string;
  readonly elevation?: number;
}) {
  const { pointer } = props;
  const shape = POINTER_SHAPES[pointer.side];
  const positionStyle: ViewStyle =
    pointer.side === "bottom"
      ? { bottom: -PROTRUDE, left: pointer.offset - POINTER_SPAN / 2 }
      : pointer.side === "top"
        ? { top: -PROTRUDE, left: pointer.offset - POINTER_SPAN / 2 }
        : pointer.side === "left"
          ? { left: -PROTRUDE, bottom: pointer.offset - POINTER_SPAN / 2 }
          : { right: -PROTRUDE, bottom: pointer.offset - POINTER_SPAN / 2 };

  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          position: "absolute",
          width: shape.width,
          height: shape.height,
          backgroundColor: "transparent",
          zIndex: 1,
          elevation: props.elevation ?? 0,
        },
        positionStyle,
      ]}
    >
      <Svg width={shape.width} height={shape.height} viewBox={`0 0 ${shape.width} ${shape.height}`}>
        <Path d={shape.fill} fill={props.fillColor} />
        <Path
          d={shape.stroke}
          fill="none"
          stroke={props.borderColor}
          strokeWidth={1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    </View>
  );
}
