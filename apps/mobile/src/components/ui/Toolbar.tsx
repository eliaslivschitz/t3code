import { GlassContainer } from "expo-glass-effect";
import { NativeHeaderToolbar } from "../../native/NativeHeaderToolbar";
import type { ToolbarProps } from "./Toolbar.types";
import { useChromeHidden } from "../../features/layout/ScrollChrome";

function ToolbarRoot(props: ToolbarProps) {
  if (useChromeHidden() && props.placement === "bottom") return null;
  if (props.placement) return <NativeHeaderToolbar {...props} />;
  return (
    <GlassContainer style={{ flexDirection: "row", alignItems: "center" }}>
      {props.children}
    </GlassContainer>
  );
}

export const Toolbar = Object.assign(ToolbarRoot, {
  Button: NativeHeaderToolbar.Button,
  Custom: NativeHeaderToolbar.Custom,
  Label: NativeHeaderToolbar.Label,
  Menu: NativeHeaderToolbar.Menu,
  MenuAction: NativeHeaderToolbar.MenuAction,
  SearchBarSlot: NativeHeaderToolbar.SearchBarSlot,
  Spacer: NativeHeaderToolbar.Spacer,
});
