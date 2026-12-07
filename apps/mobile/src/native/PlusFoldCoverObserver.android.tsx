import { requireNativeView } from "expo";
import type { NativeSyntheticEvent, ViewProps } from "react-native";
import { isPlusFold } from "../features/layout/plus-fold";

const Observer = isPlusFold
  ? requireNativeView<
      ViewProps & {
        onCoverChange: (event: NativeSyntheticEvent<{ cover: boolean }>) => void;
      }
    >("T3FoldCover")
  : null;

export function PlusFoldCoverObserver({ onChange }: { onChange: (cover: boolean) => void }) {
  return (
    Observer && (
      <Observer
        pointerEvents="none"
        style={{ position: "absolute" }}
        onCoverChange={({ nativeEvent }) => onChange(nativeEvent.cover)}
      />
    )
  );
}
